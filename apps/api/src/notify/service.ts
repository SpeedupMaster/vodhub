import { randomBytes } from 'node:crypto';
import type {
  NotificationItem,
  NotificationList,
  NotifyPrefs,
  PushChannelInfo,
  PushChannelKind,
  PushSetup,
  SmtpInfo,
  SmtpSecurity,
} from '@vodhub/shared';
import { serverTimeZone } from '@vodhub/shared';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { notifications, notifyPrefs, pushChannels, subscriptions, videos } from '../db/schema.ts';
import { assertSafeUrl, type FetchLike } from '../net/safe-fetch.ts';
import { EmailCodes } from '../services/codes.ts';
import type { SettingsService } from '../services/settings.ts';
import { posterUrl } from '../services/video-cards.ts';
import {
  CHANNEL_LABEL,
  type ChannelConfig,
  ChannelError,
  channelSummary,
  isHttpUrl,
  type PushMessage,
  type SendContext,
  sendToChannel,
  type TelegramConfig,
  telegramApi,
  type WebPushConfig,
} from './channels.ts';
import { EmailChannelService } from './email-service.ts';
import {
  DEFAULT_PREFS,
  inQuietHours,
  latestDigestDue,
  mergeMessages,
  type NotifyDeps,
  NotifyError,
  type NotifyInput,
  type UserDirectory,
} from './policy.ts';
import { fingerprint, Sealer } from './secrets.ts';

export {
  DEFAULT_PREFS,
  inQuietHours,
  latestDigestDue,
  mergeMessages,
  type NotifyDeps,
  NotifyError,
  type NotifyInput,
  type UserDirectory,
};

const BIND_CODE_TTL_MS = 15 * 60_000;
const DAY = 24 * 3600_000;
const MAX_CONSUMED_UPDATES = 500;

type NotificationRow = typeof notifications.$inferSelect;

/**
 * 站内信与外部推送：写站内信 → 按用户的推送规则（免打扰 / 每日汇总）择时合并推送到各渠道。
 */
export class NotifyService {
  private readonly sealer: Sealer;
  private readonly fetchImpl?: FetchLike;
  private readonly nowFn: () => number;
  private readonly publicUrl: string | null;
  /** flush 串行执行，避免同一条消息被推两次 */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly bindCodes = new Map<string, { userKey: string; expires: number }>();
  private readonly consumedUpdates = new Set<number>();
  /** 邮件验证码（验证邮箱、找回密码） */
  readonly codes: EmailCodes;
  private readonly emailSvc: EmailChannelService;

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly deps: NotifyDeps,
  ) {
    this.sealer = new Sealer(deps.secretKey, deps.oldSecretKey, 'notify');
    this.fetchImpl = deps.fetch;
    this.nowFn = deps.now ?? Date.now;
    this.publicUrl = deps.publicUrl ?? null;
    this.codes = new EmailCodes(db, deps.secretKey, this.nowFn);
    this.emailSvc = new EmailChannelService({
      db,
      settings,
      sealer: this.sealer,
      codes: this.codes,
      now: this.nowFn,
      absolute: (path) => this.absolute(path),
      saveChannel: (userKey, kind, name, config, fp, verified) =>
        this.saveChannel(userKey, kind, name, config, fp, verified),
      toChannel: (row) => this.toChannel(row),
      allowPrivateUrls: deps.allowPrivateUrls,
      lookup: deps.lookup,
      mailTransport: deps.mailTransport,
    });
  }

  now() {
    return this.nowFn();
  }

  /** 密钥轮换或 purpose 升级后，用当前主密钥重加密 SMTP、Telegram、VAPID 及推送渠道配置 */
  async reseal(): Promise<number> {
    let count = await this.emailSvc.resealSmtp();
    const tg = await this.settings.telegram();
    if (tg.tokenEnc && this.sealer.needsReseal(tg.tokenEnc)) {
      const plain = this.sealer.open<string>(tg.tokenEnc);
      if (plain !== null) {
        await this.settings.setTelegram({ ...tg, tokenEnc: this.sealer.seal(plain) });
        count++;
      }
    }
    const vapid = await this.settings.vapid();
    if (vapid.privateKeyEnc && this.sealer.needsReseal(vapid.privateKeyEnc)) {
      const plain = this.sealer.open<string>(vapid.privateKeyEnc);
      if (plain !== null) {
        await this.settings.setVapid({ ...vapid, privateKeyEnc: this.sealer.seal(plain) });
        this.vapidCache = null;
        count++;
      }
    }
    const channels = await this.db
      .select({ id: pushChannels.id, configEnc: pushChannels.configEnc })
      .from(pushChannels);
    for (const c of channels) {
      if (!this.sealer.needsReseal(c.configEnc)) continue;
      const plain = this.sealer.open<ChannelConfig>(c.configEnc);
      if (plain === null) continue;
      await this.db
        .update(pushChannels)
        .set({ configEnc: this.sealer.seal(plain) })
        .where(eq(pushChannels.id, c.id));
      count++;
    }
    return count;
  }

  // ---------------------------------------------------------------- 推送规则

  async prefs(userKey: string): Promise<NotifyPrefs> {
    const [row] = await this.db.select().from(notifyPrefs).where(eq(notifyPrefs.userKey, userKey));
    return { ...DEFAULT_PREFS, ...(row?.prefs ?? {}) };
  }

  async savePrefs(userKey: string, patch: Partial<NotifyPrefs>): Promise<NotifyPrefs> {
    const prefs = { ...(await this.prefs(userKey)), ...patch };
    await this.db
      .insert(notifyPrefs)
      .values({ userKey, prefs })
      .onConflictDoUpdate({ target: notifyPrefs.userKey, set: { prefs, updatedAt: new Date(this.now()) } });
    // 关掉免打扰 / 改成实时后，积压的消息立即推出去
    await this.flush(userKey);
    return prefs;
  }

  /**
   * 打开了某个开关的管理员（熔断提醒、系统告警用）。
   * 没有账号信息时：默认开启的开关也包括没改过设置、但追剧或绑定过推送的用户。
   */
  async usersWith(flag: 'lineAlert' | 'systemAlert'): Promise<string[]> {
    if (this.deps.users) {
      const admins = await this.deps.users.adminKeys();
      if (!admins.length) return [];
      const rows = await this.db.select().from(notifyPrefs).where(inArray(notifyPrefs.userKey, admins));
      const saved = new Map(rows.map((r) => [r.userKey, { ...DEFAULT_PREFS, ...r.prefs }]));
      return admins.filter((k) => (saved.get(k) ?? DEFAULT_PREFS)[flag]);
    }
    const rows = await this.db.select().from(notifyPrefs);
    const out = new Set(rows.filter((r) => ({ ...DEFAULT_PREFS, ...r.prefs })[flag]).map((r) => r.userKey));
    if (DEFAULT_PREFS[flag]) {
      const known = new Set(rows.map((r) => r.userKey));
      const [a, b] = await Promise.all([
        this.db.selectDistinct({ u: pushChannels.userKey }).from(pushChannels),
        this.db.selectDistinct({ u: subscriptions.userKey }).from(subscriptions),
      ]);
      for (const r of [...a, ...b]) if (!known.has(r.u)) out.add(r.u);
    }
    return [...out];
  }

  // ---------------------------------------------------------------- 站内信

  async list(userKey: string, limit = 50): Promise<NotificationList> {
    const rows = await this.db
      .select({ n: notifications, poster: posterUrl })
      .from(notifications)
      .leftJoin(videos, eq(videos.id, notifications.videoId))
      .where(eq(notifications.userKey, userKey))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit);
    return { items: rows.map((r) => this.toItem(r.n, r.poster)), unread: await this.unread(userKey) };
  }

  async unread(userKey: string): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(notifications)
      .where(and(eq(notifications.userKey, userKey), isNull(notifications.readAt)));
    return row?.n ?? 0;
  }

  async markRead(userKey: string, ids: number[]) {
    if (ids.length === 0) return;
    await this.db
      .update(notifications)
      .set({ readAt: new Date(this.now()) })
      .where(and(eq(notifications.userKey, userKey), inArray(notifications.id, ids), isNull(notifications.readAt)));
  }

  async readAll(userKey: string) {
    await this.db
      .update(notifications)
      .set({ readAt: new Date(this.now()) })
      .where(and(eq(notifications.userKey, userKey), isNull(notifications.readAt)));
  }

  /** 已读且超过 60 天的站内信 */
  async cleanup() {
    const rows = await this.db
      .delete(notifications)
      .where(
        and(lt(notifications.createdAt, new Date(this.now() - 60 * DAY)), sql`${notifications.readAt} is not null`),
      )
      .returning({ id: notifications.id });
    return rows.length;
  }

  private toItem(n: NotificationRow, poster: string | null): NotificationItem {
    return {
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      href: n.href,
      videoId: n.videoId,
      poster,
      createdAt: n.createdAt.toISOString(),
      readAt: n.readAt?.toISOString() ?? null,
      push: n.push,
      deliveredVia: n.deliveredVia,
    };
  }

  /** 写一条站内信，并尝试推送（免打扰 / 每日汇总时暂存，由 push 任务稍后推送） */
  async notify(input: NotifyInput): Promise<number> {
    const [row] = await this.db
      .insert(notifications)
      .values({
        userKey: input.userKey,
        kind: input.kind,
        title: input.title,
        body: input.body ?? '',
        href: input.href ?? null,
        videoId: input.videoId ?? null,
        createdAt: new Date(this.now()),
      })
      .returning({ id: notifications.id });
    await this.flush(input.userKey);
    return row!.id;
  }

  // ---------------------------------------------------------------- 推送

  /** 把到时间的待推送消息推出去；返回推送了几条 */
  flush(userKey?: string): Promise<number> {
    const run = this.chain.then(() => this.doFlush(userKey));
    this.chain = run.catch(() => {});
    return run;
  }

  private async doFlush(only?: string): Promise<number> {
    const rows = await this.db
      .select()
      .from(notifications)
      .where(
        only
          ? and(eq(notifications.push, 'pending'), eq(notifications.userKey, only))
          : eq(notifications.push, 'pending'),
      )
      .orderBy(asc(notifications.createdAt), asc(notifications.id));
    const byUser = new Map<string, NotificationRow[]>();
    for (const r of rows) byUser.set(r.userKey, [...(byUser.get(r.userKey) ?? []), r]);

    let pushed = 0;
    for (const [userKey, list] of byUser) {
      const prefs = await this.prefs(userKey);
      const tz = await this.timezone(userKey);
      const now = this.now();
      if (inQuietHours(prefs, now, tz)) continue;
      // 每日汇总：追剧消息等到汇总时间点一起推；线路告警和测试消息不等
      const due = prefs.mode === 'digest' ? latestDigestDue(prefs.digestTime, now, tz) : Infinity;
      const immediate = (r: NotificationRow) => r.kind === 'line' || r.kind === 'system' || r.kind === 'test';
      const release = list.filter((r) => immediate(r) || r.createdAt.getTime() <= due);
      if (release.length === 0) continue;
      const digest = prefs.mode === 'digest' && release.some((r) => !immediate(r));

      let msg: PushMessage;
      if (release.length === 1) {
        const r = release[0]!;
        msg = {
          title: r.title,
          body: r.body,
          path: r.href,
          url: this.absolute(r.href),
          tag: r.videoId ? `v${r.videoId}` : r.kind,
        };
      } else {
        const m = mergeMessages(release, digest);
        msg = { ...m, url: this.absolute(m.path), tag: 'merged' };
      }
      const via = await this.deliver(userKey, msg);
      await this.db
        .update(notifications)
        .set({ push: via.length > 0 ? 'sent' : 'skipped', deliveredVia: via })
        .where(
          inArray(
            notifications.id,
            release.map((r) => r.id),
          ),
        );
      if (digest)
        await this.db
          .update(notifyPrefs)
          .set({ lastDigestAt: new Date(now) })
          .where(eq(notifyPrefs.userKey, userKey));
      pushed += release.length;
    }
    return pushed;
  }

  private absolute(path: string | null) {
    if (!this.publicUrl) return null;
    return `${this.publicUrl}${path ?? '/following'}`;
  }

  private timezone(userKey: string) {
    return this.deps.users ? this.deps.users.timezone(userKey) : Promise.resolve(serverTimeZone());
  }

  private async sendContext(): Promise<SendContext> {
    const tg = await this.settings.telegram();
    const smtp = await this.emailSvc.smtpConfig();
    return {
      fetch: this.fetchImpl,
      allowPrivateUrls: this.deps.allowPrivateUrls,
      lookup: this.deps.lookup,
      telegramToken: tg.tokenEnc ? this.sealer.open<string>(tg.tokenEnc) : null,
      vapid: await this.vapidKeys(),
      mail: smtp ? (to, subject, text, html) => this.emailSvc.sendMail(smtp, to, subject, text, html) : null,
    };
  }

  // ---------------------------------------------------------------- 邮件（委托给 EmailChannelService）

  smtpInfo(): Promise<SmtpInfo> {
    return this.emailSvc.smtpInfo();
  }

  /** 保存 SMTP；pass 不传表示不改，传空串表示清除 */
  saveSmtp(input: {
    host: string;
    port: number;
    security: SmtpSecurity;
    user: string;
    pass?: string;
    from: string;
  }): Promise<SmtpInfo> {
    return this.emailSvc.saveSmtp(input);
  }

  clearSmtp(): Promise<SmtpInfo> {
    return this.emailSvc.clearSmtp();
  }

  /** 后台“发送测试邮件” */
  testSmtp(to: string) {
    return this.emailSvc.testSmtp(to);
  }

  /** 用户添加邮件渠道 */
  addEmailChannel(userKey: string, address: string): Promise<PushChannelInfo> {
    return this.emailSvc.addEmailChannel(userKey, address);
  }

  /** 重新发送邮箱验证码 */
  resendVerify(userKey: string, id: number) {
    return this.emailSvc.resendVerify(userKey, id);
  }

  /** 输入邮箱验证码 */
  verifyEmail(userKey: string, id: number, code: string) {
    return this.emailSvc.verifyEmail(userKey, id, code);
  }

  /** 邮件服务是否可用（找回密码依赖它） */
  mailConfigured() {
    return this.emailSvc.mailConfigured();
  }

  /** 用户验证过的邮箱地址 */
  verifiedEmails(userKey: string): Promise<string[]> {
    return this.emailSvc.verifiedEmails(userKey);
  }

  /** 按验证过的邮箱找用户；多个账号用同一个邮箱时返回 null（要求输入用户名） */
  userByEmail(address: string): Promise<string | null> {
    return this.emailSvc.userByEmail(address);
  }

  /** 发系统邮件（验证码等），不走用户的推送规则 */
  sendSystemMail(to: string, subject: string, msg: { title: string; body: string }) {
    return this.emailSvc.sendSystemMail(to, subject, msg);
  }

  /** 推到用户所有启用的渠道，返回成功的渠道名 */
  private async deliver(userKey: string, msg: PushMessage): Promise<string[]> {
    const channels = await this.db
      .select()
      .from(pushChannels)
      .where(
        and(eq(pushChannels.userKey, userKey), eq(pushChannels.enabled, true), isNotNull(pushChannels.verifiedAt)),
      );
    if (channels.length === 0) return [];
    const ctx = await this.sendContext();
    const results = await Promise.all(channels.map((c) => this.sendOne(ctx, c, msg)));
    return [...new Set(channels.filter((_, i) => results[i]).map((c) => CHANNEL_LABEL[c.kind]))];
  }

  /** 推一条到一个渠道，记录结果；订阅失效的浏览器推送直接删掉 */
  private async sendOne(ctx: SendContext, c: typeof pushChannels.$inferSelect, msg: PushMessage): Promise<boolean> {
    const config = this.sealer.open<ChannelConfig>(c.configEnc);
    try {
      if (!config) throw new ChannelError('配置无法解密（COOKIE_SECRET 可能变了），请重新添加这个渠道');
      await sendToChannel(ctx, c.kind, config, msg);
      await this.db
        .update(pushChannels)
        .set({ lastOkAt: new Date(this.now()), lastError: null })
        .where(eq(pushChannels.id, c.id));
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ChannelError && err.gone) {
        await this.db.delete(pushChannels).where(eq(pushChannels.id, c.id));
        this.deps.log?.info({ channel: c.id }, '浏览器推送订阅已失效，已删除');
      } else {
        await this.db.update(pushChannels).set({ lastError: message }).where(eq(pushChannels.id, c.id));
        this.deps.log?.warn({ channel: c.id, kind: c.kind, err: message }, '推送失败');
      }
      return false;
    }
  }

  // ---------------------------------------------------------------- 渠道

  private toChannel(c: typeof pushChannels.$inferSelect): PushChannelInfo {
    return {
      id: c.id,
      kind: c.kind,
      name: c.name,
      enabled: c.enabled,
      summary: channelSummary(c.kind, this.sealer.open<ChannelConfig>(c.configEnc)),
      lastOkAt: c.lastOkAt?.toISOString() ?? null,
      lastError: c.lastError,
      createdAt: c.createdAt.toISOString(),
      verified: c.verifiedAt != null,
    };
  }

  async channels(userKey: string): Promise<PushChannelInfo[]> {
    const rows = await this.db
      .select()
      .from(pushChannels)
      .where(eq(pushChannels.userKey, userKey))
      .orderBy(asc(pushChannels.id));
    return rows.map((c) => this.toChannel(c));
  }

  private async saveChannel(
    userKey: string,
    kind: PushChannelKind,
    name: string,
    config: ChannelConfig,
    fp: string,
    verified = true,
  ) {
    const values = {
      userKey,
      kind,
      name: name || CHANNEL_LABEL[kind],
      configEnc: this.sealer.seal(config),
      fingerprint: fp,
      enabled: true,
      lastError: null,
      verifiedAt: verified ? new Date(this.now()) : null,
    };
    const [row] = await this.db
      .insert(pushChannels)
      .values(values)
      .onConflictDoUpdate({ target: [pushChannels.userKey, pushChannels.fingerprint], set: values })
      .returning();
    return this.toChannel(row!);
  }

  /** 添加 Bark / Webhook 渠道 */
  async addUrlChannel(userKey: string, kind: 'bark' | 'webhook', url: string, name = ''): Promise<PushChannelInfo> {
    const u = url.trim();
    const checkUrl = u.replace(/\{(title|body|url)\}/g, 'x');
    if (!isHttpUrl(checkUrl)) throw new NotifyError('请输入 http / https 开头的推送地址');
    try {
      await assertSafeUrl(checkUrl, {
        fetch: this.fetchImpl,
        allowPrivate: this.deps.allowPrivateUrls,
        lookup: this.deps.lookup,
      });
    } catch (err) {
      throw new NotifyError(err instanceof Error ? err.message : '推送地址不可用');
    }
    return this.saveChannel(userKey, kind, name.trim(), { url: u }, fingerprint(`${kind}:${u}`));
  }

  async updateChannel(userKey: string, id: number, patch: { name?: string; enabled?: boolean }) {
    const set: Partial<typeof pushChannels.$inferInsert> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    if (Object.keys(set).length === 0) {
      const [row] = await this.db
        .select()
        .from(pushChannels)
        .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.id, id)));
      if (!row) throw new NotifyError('推送渠道不存在');
      return this.toChannel(row);
    }
    const [row] = await this.db
      .update(pushChannels)
      .set(set)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.id, id)))
      .returning();
    if (!row) throw new NotifyError('推送渠道不存在');
    if (patch.enabled) await this.flush(userKey);
    return this.toChannel(row);
  }

  async deleteChannel(userKey: string, id: number) {
    await this.db.delete(pushChannels).where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.id, id)));
  }

  /** “发送测试”：直接推到这个渠道，不受免打扰影响 */
  async testChannel(userKey: string, id: number): Promise<{ ok: boolean; error: string | null }> {
    const [c] = await this.db
      .select()
      .from(pushChannels)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.id, id)));
    if (!c) throw new NotifyError('推送渠道不存在');
    if (!c.verifiedAt) throw new NotifyError('先输入邮件里的验证码，完成验证后才能发送');
    const path = '/following';
    const ok = await this.sendOne(await this.sendContext(), c, {
      title: 'VodHub 测试消息',
      body: `${CHANNEL_LABEL[c.kind]}可以收到追剧提醒了`,
      path,
      url: this.absolute(path),
      tag: 'test',
    });
    const [after] = await this.db.select().from(pushChannels).where(eq(pushChannels.id, id));
    return { ok, error: ok ? null : (after?.lastError ?? '订阅已失效，已删除') };
  }

  /** 站内信的“发送测试” */
  async testInbox(userKey: string) {
    const id = await this.notify({
      userKey,
      kind: 'test',
      title: 'VodHub 测试消息',
      body: '站内信可以收到追剧提醒了',
      href: '/following',
    });
    return id;
  }

  async setup(userKey: string): Promise<PushSetup> {
    const tg = await this.settings.telegram();
    return {
      prefs: await this.prefs(userKey),
      channels: await this.channels(userKey),
      telegram: { configured: !!tg.tokenEnc, botUsername: tg.botUsername },
      webpush: { publicKey: (await this.vapidKeys()).publicKey },
      email: { configured: await this.mailConfigured() },
      timezone: await this.timezone(userKey),
      publicUrl: this.publicUrl,
    };
  }

  // ---------------------------------------------------------------- Web Push

  private vapidCache: { publicKey: string; privateKey: string; subject: string } | null = null;
  private vapidPromise: Promise<{ publicKey: string; privateKey: string; subject: string }> | null = null;

  /** VAPID 密钥：第一次用到时生成并保存；并发调用互斥；密文解密失败时报错而非清空订阅 */
  async vapidKeys() {
    if (this.vapidCache) return this.vapidCache;
    if (!this.vapidPromise) {
      this.vapidPromise = (async () => {
        const subject =
          this.deps.vapidSubject ??
          (this.publicUrl?.startsWith('https://') ? this.publicUrl : 'mailto:vodhub@localhost.localdomain');
        const saved = await this.settings.vapid();
        if (saved.publicKey && saved.privateKeyEnc) {
          const privateKey = this.sealer.open<string>(saved.privateKeyEnc);
          if (!privateKey) {
            throw new NotifyError(
              'VAPID 密钥无法解密（SECRET_KEY / COOKIE_SECRET 可能已变更），请检查密钥配置或配置 OLD_SECRET_KEY',
              500,
            );
          }
          this.vapidCache = { publicKey: saved.publicKey, privateKey, subject };
          return this.vapidCache;
        }
        const webpush = await import('web-push');
        const keys = webpush.generateVAPIDKeys();
        await this.settings.setVapid({ publicKey: keys.publicKey, privateKeyEnc: this.sealer.seal(keys.privateKey) });
        // 首次生成或原先为空时清理残留的旧订阅
        await this.db.delete(pushChannels).where(eq(pushChannels.kind, 'webpush'));
        this.vapidCache = { ...keys, subject };
        return this.vapidCache;
      })().finally(() => {
        this.vapidPromise = null;
      });
    }
    return this.vapidPromise;
  }

  async subscribeWebPush(userKey: string, sub: WebPushConfig, name: string): Promise<PushChannelInfo> {
    if (!/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth)
      throw new NotifyError('浏览器推送订阅格式不对');
    const config: WebPushConfig = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    return this.saveChannel(
      userKey,
      'webpush',
      name.trim() || '浏览器推送',
      config,
      fingerprint(`webpush:${sub.endpoint}`),
    );
  }

  async unsubscribeWebPush(userKey: string, endpoint: string) {
    await this.db
      .delete(pushChannels)
      .where(and(eq(pushChannels.userKey, userKey), eq(pushChannels.fingerprint, fingerprint(`webpush:${endpoint}`))));
  }

  // ---------------------------------------------------------------- Telegram

  /** 站长配置 Bot Token（传空清除）；用 getMe 校验并取得 Bot 用户名 */
  async setTelegramToken(token: string | null) {
    if (!token) {
      await this.settings.setTelegram({ tokenEnc: null, botUsername: null });
      return { configured: false, botUsername: null };
    }
    const t = token.trim();
    if (!/^\d+:[\w-]{20,}$/.test(t)) throw new NotifyError('Bot Token 格式不对，应形如 123456:ABC-DEF…');
    const ctx = await this.sendContext();
    let me: { username?: string };
    try {
      me = await telegramApi<{ username?: string }>(ctx, t, 'getMe', {});
    } catch (err) {
      throw new NotifyError(err instanceof Error ? err.message : String(err));
    }
    const botUsername = me.username ?? null;
    await this.settings.setTelegram({ tokenEnc: this.sealer.seal(t), botUsername });
    return { configured: true, botUsername };
  }

  /** 生成绑定码和 t.me 链接；用户在 Telegram 里点“开始”后调用 finishTelegramBind */
  async startTelegramBind(userKey: string) {
    const tg = await this.settings.telegram();
    if (!tg.tokenEnc || !tg.botUsername) throw new NotifyError('站长还没有配置 Telegram Bot');
    const now = this.now();
    for (const [code, v] of this.bindCodes) if (v.expires < now || v.userKey === userKey) this.bindCodes.delete(code);
    const code = randomBytes(5).toString('hex');
    this.bindCodes.set(code, { userKey, expires: now + BIND_CODE_TTL_MS });
    return { code, link: `https://t.me/${tg.botUsername}?start=${code}`, expiresInSec: BIND_CODE_TTL_MS / 1000 };
  }

  async finishTelegramBind(userKey: string): Promise<PushChannelInfo> {
    const ctx = await this.sendContext();
    if (!ctx.telegramToken) throw new NotifyError('站长还没有配置 Telegram Bot');
    const mine = [...this.bindCodes]
      .filter(([, v]) => v.userKey === userKey && v.expires >= this.now())
      .map(([c]) => c);
    if (mine.length === 0) throw new NotifyError('绑定码已过期，请重新生成');

    type Update = {
      update_id: number;
      message?: {
        text?: string;
        chat: { id: number; title?: string; username?: string; first_name?: string; last_name?: string };
      };
    };
    let updates: Update[];
    try {
      updates = await telegramApi<Update[]>(ctx, ctx.telegramToken, 'getUpdates', {
        allowed_updates: ['message'],
        timeout: 0,
      });
    } catch (err) {
      throw new NotifyError(err instanceof Error ? err.message : String(err));
    }
    const hit = [...updates].reverse().find((u) => {
      if (this.consumedUpdates.has(u.update_id)) return false;
      const m = /^\/(?:start|bind)(?:@\w+)?\s+(\w+)/.exec(u.message?.text?.trim() ?? '');
      return m && mine.includes(m[1]!);
    });
    if (!hit?.message)
      throw new NotifyError('还没收到绑定消息：请在 Telegram 里点“开始”（或发送 /start 绑定码）后再试');

    this.consumedUpdates.add(hit.update_id);
    if (this.consumedUpdates.size > MAX_CONSUMED_UPDATES) {
      const oldest = this.consumedUpdates.values().next().value;
      if (oldest !== undefined) this.consumedUpdates.delete(oldest);
    }
    for (const c of mine) this.bindCodes.delete(c);
    const now = this.now();
    for (const [code, v] of this.bindCodes) if (v.expires < now) this.bindCodes.delete(code);
    // 仅在没有其他用户正在绑定时才推进全局 offset，避免吞掉别人的 /start 消息
    if (this.bindCodes.size === 0) {
      await telegramApi(ctx, ctx.telegramToken, 'getUpdates', { offset: hit.update_id + 1, timeout: 0 }).catch(
        () => {},
      );
    }
    const chat = hit.message.chat;
    const chatName =
      chat.title ??
      (chat.username
        ? `@${chat.username}`
        : [chat.first_name, chat.last_name].filter(Boolean).join(' ') || String(chat.id));
    const config: TelegramConfig = { chatId: String(chat.id), chatName };
    const info = await this.saveChannel(userKey, 'telegram', 'Telegram', config, `telegram:${chat.id}`);
    await telegramApi(ctx, ctx.telegramToken, 'sendMessage', {
      chat_id: config.chatId,
      text: '已绑定 VodHub：追的剧更新时会在这里提醒你。',
    }).catch(() => {});
    return info;
  }
}
