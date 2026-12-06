import { createHmac, randomInt } from 'node:crypto';
import { and, desc, eq, gt, gte, isNull, lt, lte, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { emailCodes } from '../db/schema.ts';

export type CodePurpose = 'verify' | 'reset';

/** 验证码有效期 */
export const CODE_TTL_MS = 15 * 60_000;
/** 同一用途两次发送至少间隔 */
export const CODE_COOLDOWN_MS = 60_000;
/** 每个验证码最多试几次 */
export const CODE_MAX_ATTEMPTS = 5;

export class CodeCooldownError extends Error {
  constructor(readonly waitSec: number) {
    super(`发送太频繁，请 ${waitSec} 秒后再试`);
  }
}

/**
 * 邮件验证码：6 位数字，只存 HMAC（密钥由 COOKIE_SECRET 派生），
 * 15 分钟有效，最多试 5 次，用掉、试满或过期后删除；同一用途重新发送会作废旧的。
 */
export class EmailCodes {
  constructor(
    private readonly db: Db,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {}

  private hash(userKey: string, purpose: CodePurpose, channelId: number | null, code: string) {
    return createHmac('sha256', `vodhub-code:${this.secret}`)
      .update(`${purpose}:${userKey}:${channelId ?? ''}:${code}`)
      .digest('base64url');
  }

  private where(userKey: string, purpose: CodePurpose, channelId: number | null): SQL {
    return and(
      eq(emailCodes.userKey, userKey),
      eq(emailCodes.purpose, purpose),
      channelId == null ? isNull(emailCodes.channelId) : eq(emailCodes.channelId, channelId),
    )!;
  }

  private async latest(userKey: string, purpose: CodePurpose, channelId: number | null) {
    const [row] = await this.db
      .select()
      .from(emailCodes)
      .where(this.where(userKey, purpose, channelId))
      .orderBy(desc(emailCodes.createdAt))
      .limit(1);
    return row ?? null;
  }

  /** 生成新验证码（作废旧的）；距上次发送不到 1 分钟时抛 CodeCooldownError */
  async issue(userKey: string, purpose: CodePurpose, channelId: number | null = null): Promise<string> {
    const now = this.now();
    const last = await this.latest(userKey, purpose, channelId);
    if (last) {
      const wait = CODE_COOLDOWN_MS - (now - last.createdAt.getTime());
      if (wait > 0) throw new CodeCooldownError(Math.ceil(wait / 1000));
    }
    await this.db.delete(emailCodes).where(this.where(userKey, purpose, channelId));
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.insert(emailCodes).values({
      userKey,
      purpose,
      channelId,
      codeHash: this.hash(userKey, purpose, channelId, code),
      expiresAt: new Date(now + CODE_TTL_MS),
      createdAt: new Date(now),
    });
    return code;
  }

  /** 原子校验验证码；匹配即删（防并发重放），失败则原子递增错误次数并清理超限/过期记录 */
  async consume(userKey: string, purpose: CodePurpose, channelId: number | null, code: string): Promise<boolean> {
    const scope = this.where(userKey, purpose, channelId);
    const now = new Date(this.now());
    const codeHash = this.hash(userKey, purpose, channelId, code.trim());

    const matched = await this.db
      .delete(emailCodes)
      .where(
        and(
          scope,
          eq(emailCodes.codeHash, codeHash),
          gt(emailCodes.expiresAt, now),
          lt(emailCodes.attempts, CODE_MAX_ATTEMPTS),
        ),
      )
      .returning({ id: emailCodes.id });
    if (matched.length > 0) {
      await this.db.delete(emailCodes).where(scope);
      return true;
    }

    await this.db
      .update(emailCodes)
      .set({ attempts: sql`${emailCodes.attempts} + 1` })
      .where(and(scope, gt(emailCodes.expiresAt, now)));
    await this.db
      .delete(emailCodes)
      .where(and(scope, or(lte(emailCodes.expiresAt, now), gte(emailCodes.attempts, CODE_MAX_ATTEMPTS))));
    return false;
  }
}
