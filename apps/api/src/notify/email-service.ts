import type { PushChannelInfo, PushChannelKind, SmtpInfo, SmtpSecurity } from '@vodhub/shared';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { pushChannels } from '../db/schema.ts';
import { TtlLruCache } from '../lib/lru.ts';
import { assertSafeHost, type LookupFn } from '../net/safe-fetch.ts';
import { CODE_COOLDOWN_MS, CodeCooldownError, type EmailCodes } from '../services/codes.ts';
import type { SettingsService } from '../services/settings.ts';
import type { ChannelConfig, EmailConfig } from './channels.ts';
import { EMAIL_RE, type MailTransportFactory, renderMail, type SmtpConfig, smtpTransport } from './mail.ts';
import { NotifyError } from './policy.ts';
import { fingerprint, type Sealer } from './secrets.ts';

/** 每个用户最多绑定几个邮箱 */
const MAX_EMAILS = 3;
/** 单个用户每小时最多发送邮箱验证邮件次数（防止增删邮箱绕过冷却轰炸） */
const VERIFY_HOURLY_CAP = 10;
const HOUR_MS = 3600_000;

export interface EmailChannelServiceDeps {
  db: Db;
  settings: SettingsService;
  sealer: Sealer;
  codes: EmailCodes;
  now: () => number;
  absolute: (path: string | null) => string | null;
  saveChannel: (
    userKey: string,
    kind: PushChannelKind,
    name: string,
    config: ChannelConfig,
    fp: string,
    verified?: boolean,
  ) => Promise<PushChannelInfo>;
  toChannel: (row: typeof pushChannels.$inferSelect) => PushChannelInfo;
  allowPrivateUrls?: boolean;
  lookup?: LookupFn;
  mailTransport?: MailTransportFactory;
}

/** SMTP 配置、系统发信、邮箱推送渠道与验证码限流 */
export class EmailChannelService {
  private readonly verifyCooldown: TtlLruCache<string, number>;
  private readonly verifyHourly: TtlLruCache<string, number[]>;

  constructor(private readonly deps: EmailChannelServiceDeps) {
    this.verifyCooldown = new TtlLruCache<string, number>({ maxSize: 2000, ttlMs: CODE_COOLDOWN_MS, now: deps.now });
    this.verifyHourly = new TtlLruCache<string, number[]>({ maxSize: 2000, ttlMs: HOUR_MS, now: deps.now });
  }

  /** 密钥轮换或 purpose 升级后重加密 SMTP 密码 */
  async resealSmtp(): Promise<number> {
    const smtp = await this.deps.settings.smtp();
    if (smtp.passEnc && this.deps.sealer.needsReseal(smtp.passEnc)) {
      const plain = this.deps.sealer.open<string>(smtp.passEnc);
      if (plain !== null) {
        await this.deps.settings.setSmtp({ passEnc: this.deps.sealer.seal(plain) });
        return 1;
      }
    }
    return 0;
  }

  /** 解密后的 SMTP 配置；没配置时为 null */
  async smtpConfig(): Promise<SmtpConfig | null> {
    const s = await this.deps.settings.smtp();
    if (!s.host || !s.from) return null;
    const pass = s.passEnc ? (this.deps.sealer.open<string>(s.passEnc) ?? '') : '';
    return { host: s.host, port: s.port, security: s.security, user: s.user, pass, from: s.from };
  }

  private async checkSmtpHost(host: string) {
    if (this.deps.mailTransport && !this.deps.lookup) return;
    await assertSafeHost(host, { allowPrivate: this.deps.allowPrivateUrls, lookup: this.deps.lookup });
  }

  async sendMail(cfg: SmtpConfig, to: string, subject: string, text: string, html: string) {
    await this.checkSmtpHost(cfg.host);
    const transport = (this.deps.mailTransport ?? smtpTransport)(cfg);
    try {
      await transport.sendMail({ from: cfg.from, to, subject, text, html });
      if ((await this.deps.settings.smtp()).lastError) await this.deps.settings.setSmtp({ lastError: null });
    } catch (err) {
      await this.deps.settings.setSmtp({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  }

  async smtpInfo(): Promise<SmtpInfo> {
    const s = await this.deps.settings.smtp();
    return {
      configured: !!(s.host && s.from),
      host: s.host,
      port: s.port,
      security: s.security,
      user: s.user,
      hasPassword: !!s.passEnc,
      from: s.from,
      lastError: s.lastError,
    };
  }

  /** 保存 SMTP；pass 不传表示不改，传空串表示清除 */
  async saveSmtp(input: {
    host: string;
    port: number;
    security: SmtpSecurity;
    user: string;
    pass?: string;
    from: string;
  }): Promise<SmtpInfo> {
    const host = input.host.trim();
    const from = input.from.trim();
    if (!/^[a-z0-9.-]+$/i.test(host)) throw new NotifyError('SMTP 服务器地址不对');
    try {
      await this.checkSmtpHost(host);
    } catch (err) {
      throw new NotifyError(err instanceof Error ? err.message : 'SMTP 服务器地址不可用');
    }
    const addr = /<([^>]+)>\s*$/.exec(from)?.[1] ?? from;
    if (!EMAIL_RE.test(addr)) throw new NotifyError('发件人应为邮箱地址，如 VodHub <bot@example.com>');
    await this.deps.settings.setSmtp({
      host,
      port: input.port,
      security: input.security,
      user: input.user.trim(),
      from,
      lastError: null,
      ...(input.pass === undefined ? {} : { passEnc: input.pass ? this.deps.sealer.seal(input.pass) : null }),
    });
    return this.smtpInfo();
  }

  async clearSmtp(): Promise<SmtpInfo> {
    await this.deps.settings.setSmtp({ host: '', user: '', passEnc: null, from: '', lastError: null });
    return this.smtpInfo();
  }

  /** 后台“发送测试邮件” */
  async testSmtp(to: string) {
    const address = to.trim();
    if (!EMAIL_RE.test(address)) throw new NotifyError('收件地址不对');
    const cfg = await this.smtpConfig();
    if (!cfg) throw new NotifyError('先保存 SMTP 设置');
    const body = renderMail({
      title: 'VodHub 测试邮件',
      body: 'SMTP 设置正确，用户可以在“推送设置”里添加邮件提醒了。',
      url: this.deps.absolute('/settings'),
    });
    try {
      await this.sendMail(cfg, address, 'VodHub 测试邮件', body.text, body.html);
    } catch (err) {
      throw new NotifyError(`发送失败：${err instanceof Error ? err.message : String(err)}`);
    }
    return { ok: true };
  }

  /** 用户添加邮件渠道 */
  async addEmailChannel(userKey: string, address: string): Promise<PushChannelInfo> {
    const a = address.trim();
    if (!EMAIL_RE.test(a)) throw new NotifyError('邮箱地址不对');
    if (!(await this.smtpConfig())) throw new NotifyError('站长还没有配置邮件服务（SMTP）');
    const fp = fingerprint(`email:${a.toLowerCase()}`);
    const mine = await this.deps.db
      .select({ fp: pushChannels.fingerprint })
      .from(pushChannels)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.kind, 'email')));
    if (mine.length >= MAX_EMAILS && !mine.some((m) => m.fp === fp))
      throw new NotifyError(`最多添加 ${MAX_EMAILS} 个邮箱`);
    // 已经验证过的同一个地址：保持验证状态
    const [same] = await this.deps.db
      .select()
      .from(pushChannels)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.fingerprint, fp)));
    if (same?.verifiedAt) return this.deps.toChannel(same);
    const config: EmailConfig = { address: a };
    const ch = await this.deps.saveChannel(userKey, 'email', '', config, fp, false);
    try {
      await this.sendVerifyCode(userKey, ch.id, a);
    } catch (err) {
      // 渠道先留着（未验证），可以稍后“重新发送”
      const msg = err instanceof Error ? err.message : String(err);
      await this.deps.db.update(pushChannels).set({ lastError: msg }).where(eq(pushChannels.id, ch.id));
      return { ...ch, lastError: msg };
    }
    return ch;
  }

  private async sendVerifyCode(userKey: string, channelId: number, address: string) {
    const cfg = await this.smtpConfig();
    if (!cfg) throw new NotifyError('站长还没有配置邮件服务（SMTP）');
    const now = this.deps.now();
    const userLimitKey = `u:${userKey}`;
    const targetLimitKey = `target:${fingerprint(address.trim().toLowerCase())}`;
    const lastUser = this.verifyCooldown.get(userLimitKey);
    const lastTarget = this.verifyCooldown.get(targetLimitKey);
    const lastSent = Math.max(lastUser ?? 0, lastTarget ?? 0);
    if (lastSent > 0) {
      const wait = CODE_COOLDOWN_MS - (now - lastSent);
      if (wait > 0) throw new NotifyError(`发送太频繁，请 ${Math.ceil(wait / 1000)} 秒后再试`);
    }
    const recent = (this.verifyHourly.get(userKey) ?? []).filter((t) => now - t < HOUR_MS);
    if (recent.length >= VERIFY_HOURLY_CAP) {
      throw new NotifyError('发送太频繁，请 1 小时后再试');
    }

    let code: string;
    try {
      code = await this.deps.codes.issue(userKey, 'verify', channelId);
    } catch (err) {
      if (err instanceof CodeCooldownError) throw new NotifyError(err.message);
      throw err;
    }
    this.verifyCooldown.set(userLimitKey, now);
    this.verifyCooldown.set(targetLimitKey, now);
    recent.push(now);
    this.verifyHourly.set(userKey, recent);

    const mail = renderMail({
      title: `邮箱验证码：${code}`,
      body: `你在 VodHub 添加了这个邮箱用于接收追剧提醒和找回密码。\n请在“推送设置”里输入验证码 ${code}，15 分钟内有效。\n如果不是你本人操作，忽略这封邮件即可。`,
      url: null,
      footer: '这封邮件由 VodHub 自动发送，请勿回复。',
    });
    try {
      await this.sendMail(cfg, address, `VodHub 邮箱验证码 ${code}`, mail.text, mail.html);
    } catch (err) {
      throw new NotifyError(`验证码邮件发送失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async emailChannel(userKey: string, id: number) {
    const [c] = await this.deps.db
      .select()
      .from(pushChannels)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.id, id), eq(pushChannels.kind, 'email')));
    if (!c) throw new NotifyError('邮件渠道不存在');
    return c;
  }

  /** 重新发送邮箱验证码 */
  async resendVerify(userKey: string, id: number) {
    const c = await this.emailChannel(userKey, id);
    if (c.verifiedAt) return this.deps.toChannel(c);
    const cfg = this.deps.sealer.open<EmailConfig>(c.configEnc);
    if (!cfg) throw new NotifyError('渠道配置无法读取，请删除后重新添加');
    await this.sendVerifyCode(userKey, id, cfg.address);
    const [row] = await this.deps.db
      .update(pushChannels)
      .set({ lastError: null })
      .where(eq(pushChannels.id, id))
      .returning();
    return this.deps.toChannel(row!);
  }

  /** 输入邮箱验证码 */
  async verifyEmail(userKey: string, id: number, code: string) {
    const c = await this.emailChannel(userKey, id);
    if (c.verifiedAt) return this.deps.toChannel(c);
    if (!(await this.deps.codes.consume(userKey, 'verify', id, code))) throw new NotifyError('验证码不对或已过期');
    const [row] = await this.deps.db
      .update(pushChannels)
      .set({ verifiedAt: new Date(this.deps.now()), lastError: null })
      .where(eq(pushChannels.id, id))
      .returning();
    return this.deps.toChannel(row!);
  }

  /** 邮件服务是否可用（找回密码依赖它） */
  async mailConfigured() {
    return (await this.smtpConfig()) !== null;
  }

  /** 用户验证过的邮箱地址 */
  async verifiedEmails(userKey: string): Promise<string[]> {
    const rows = await this.deps.db
      .select({ enc: pushChannels.configEnc })
      .from(pushChannels)
      .where(
        and(eq(pushChannels.userKey, userKey), eq(pushChannels.kind, 'email'), isNotNull(pushChannels.verifiedAt)),
      );
    return rows.map((r) => this.deps.sealer.open<EmailConfig>(r.enc)?.address).filter((a): a is string => !!a);
  }

  /** 按验证过的邮箱找用户；多个账号用同一个邮箱时返回 null（要求输入用户名） */
  async userByEmail(address: string): Promise<string | null> {
    const rows = await this.deps.db
      .selectDistinct({ userKey: pushChannels.userKey })
      .from(pushChannels)
      .where(
        and(
          eq(pushChannels.fingerprint, fingerprint(`email:${address.trim().toLowerCase()}`)),
          eq(pushChannels.kind, 'email'),
          isNotNull(pushChannels.verifiedAt),
        ),
      );
    return rows.length === 1 ? rows[0]!.userKey : null;
  }

  /** 发系统邮件（验证码等），不走用户的推送规则 */
  async sendSystemMail(to: string, subject: string, msg: { title: string; body: string }) {
    const cfg = await this.smtpConfig();
    if (!cfg) throw new NotifyError('站长还没有配置邮件服务（SMTP）');
    const mail = renderMail({ ...msg, url: null, footer: '这封邮件由 VodHub 自动发送，请勿回复。' });
    await this.sendMail(cfg, to, subject, mail.text, mail.html);
  }
}
