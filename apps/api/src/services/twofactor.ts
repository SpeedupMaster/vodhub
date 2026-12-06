import type { TwoFactorSetup, TwoFactorStatus } from '@vodhub/shared';
import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import type { Sealer } from '../notify/secrets.ts';
import { hashRecovery, newRecoveryCodes, newSecret, normRecovery, otpauthUri, verifyTotp } from './totp.ts';
import { NO_2FA, UserError, type UsersService } from './users.ts';

/**
 * 两步验证（M10）：验证器 App 的 6 位动态码，或者一次性恢复码。
 * 密钥用 COOKIE_SECRET 派生的密钥加密入库；恢复码只存哈希，生成时显示一次。
 */
export class TwoFactorService {
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly users: UsersService,
    private readonly sealer: Sealer,
    now?: () => number,
  ) {
    this.now = now ?? Date.now;
  }

  private async user(key: string) {
    const u = await this.users.byKey(key);
    if (!u) throw new UserError('账号不存在', 404);
    return u;
  }

  private async update(key: string, set: Partial<typeof users.$inferInsert>) {
    await this.db.update(users).set(set).where(eq(users.key, key));
    this.users.reload();
  }

  private async needPassword(key: string, password: string) {
    if (!(await this.users.authRequired())) throw new UserError('免密码模式下不能开启两步验证：先设置登录密码');
    if (!(await this.users.checkPassword(key, password))) throw new UserError('密码不对');
  }

  /** 密钥轮换或 purpose 升级后，用当前主密钥重加密所有用户的 2FA 密钥 */
  async reseal(): Promise<number> {
    const rows = await this.db
      .select({ key: users.key, totpSecret: users.totpSecret, totpPending: users.totpPending })
      .from(users)
      .where(or(isNotNull(users.totpSecret), isNotNull(users.totpPending)));
    let count = 0;
    for (const row of rows) {
      const patch: Partial<typeof users.$inferInsert> = {};
      if (row.totpSecret && this.sealer.needsReseal(row.totpSecret)) {
        const plain = this.sealer.open<string>(row.totpSecret);
        if (plain !== null) {
          patch.totpSecret = this.sealer.seal(plain);
          count++;
        }
      }
      if (row.totpPending && this.sealer.needsReseal(row.totpPending)) {
        const plain = this.sealer.open<string>(row.totpPending);
        if (plain !== null) {
          patch.totpPending = this.sealer.seal(plain);
          count++;
        }
      }
      if (Object.keys(patch).length > 0) {
        await this.db.update(users).set(patch).where(eq(users.key, row.key));
      }
    }
    if (count > 0) this.users.reload();
    return count;
  }

  async status(key: string): Promise<TwoFactorStatus> {
    const u = await this.user(key);
    return {
      enabled: !!u.totpEnabledAt,
      enabledAt: u.totpEnabledAt?.toISOString() ?? null,
      recoveryLeft: u.recoveryCodes.length,
    };
  }

  /** 第一步：验证密码，生成新密钥（还没生效，确认验证码后才启用） */
  async begin(key: string, password: string): Promise<TwoFactorSetup> {
    await this.needPassword(key, password);
    const u = await this.user(key);
    if (u.totpEnabledAt) throw new UserError('已经开启了两步验证；要换手机请先关闭再重新开启');
    const secret = newSecret();
    await this.update(key, { totpPending: this.sealer.seal(secret) });
    return { secret, uri: otpauthUri(secret, u.username) };
  }

  /** 第二步：输入验证器显示的数字确认，启用并返回恢复码（只显示这一次） */
  async enable(key: string, code: string): Promise<string[]> {
    const u = await this.user(key);
    if (u.totpEnabledAt) throw new UserError('已经开启了两步验证');
    const secret = u.totpPending ? this.sealer.open<string>(u.totpPending) : null;
    if (!secret) throw new UserError('请先重新开始设置');
    const step = verifyTotp(secret, code, this.now());
    if (step == null) throw new UserError('验证码不对：检查手机时间是否准确，或等下一个数字再试');
    const codes = newRecoveryCodes();
    await this.update(key, {
      totpSecret: this.sealer.seal(secret),
      totpPending: null,
      totpEnabledAt: new Date(this.now()),
      totpLastStep: step,
      recoveryCodes: codes.map(hashRecovery),
    });
    return codes;
  }

  /** 关闭：要密码和一个验证码（或恢复码） */
  async disable(key: string, password: string, code: string) {
    await this.needPassword(key, password);
    if (!(await this.check(key, code))) throw new UserError('验证码不对');
    await this.update(key, NO_2FA);
  }

  /** 重新生成恢复码，旧的全部作废 */
  async regenerate(key: string, code: string): Promise<string[]> {
    const u = await this.user(key);
    if (!u.totpEnabledAt) throw new UserError('没有开启两步验证');
    if (!(await this.check(key, code, false))) throw new UserError('验证码不对');
    const codes = newRecoveryCodes();
    await this.update(key, { recoveryCodes: codes.map(hashRecovery) });
    return codes;
  }

  /**
   * 校验登录第二步的验证码：6 位数字按 TOTP，其余按恢复码（用掉即删，原子防并发重放）。
   * 返回 'totp' / 'recovery'，不对时返回 null。
   */
  async check(key: string, code: string, allowRecovery = true): Promise<'totp' | 'recovery' | null> {
    const u = await this.user(key);
    if (!u.totpEnabledAt || !u.totpSecret) return null;
    const trimmed = code.trim();
    if (/^\d[\d\s]{5,7}$/.test(trimmed)) {
      const secret = this.sealer.open<string>(u.totpSecret);
      if (!secret)
        throw new UserError('两步验证密钥无法读取（SECRET_KEY / COOKIE_SECRET 变了？），请用恢复码登录后重新设置', 500);
      const step = verifyTotp(secret, trimmed, this.now(), u.totpLastStep);
      if (step == null) return null;
      const patch: Partial<typeof users.$inferInsert> = { totpLastStep: step };
      if (this.sealer.needsReseal(u.totpSecret)) patch.totpSecret = this.sealer.seal(secret);
      const updated = await this.db
        .update(users)
        .set(patch)
        .where(and(eq(users.key, key), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))))
        .returning({ key: users.key });
      if (updated.length === 0) return null;
      this.users.reload();
      return 'totp';
    }
    if (!allowRecovery || normRecovery(trimmed).length !== 10) return null;
    const h = hashRecovery(trimmed);
    const updated = await this.db
      .update(users)
      .set({ recoveryCodes: sql`array_remove(${users.recoveryCodes}, ${h})` })
      .where(and(eq(users.key, key), sql`${h} = ANY(${users.recoveryCodes})`))
      .returning({ key: users.key });
    if (updated.length === 0) return null;
    this.users.reload();
    return 'recovery';
  }
}
