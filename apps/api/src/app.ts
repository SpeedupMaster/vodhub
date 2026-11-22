import cookie from '@fastify/cookie';
import { createReadStream } from 'node:fs';
import { sql } from 'drizzle-orm';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyServerOptions } from 'fastify';
import { z, ZodError } from 'zod';
import { registerAuth } from './auth.ts';
import { RecoveryService } from './services/recovery.ts';
import { OffsiteError, OffsiteService } from './services/offsite.ts';
import type { FetchLike } from './collector/applecms.ts';
import { Collector, SourceBusyError } from './collector/collector.ts';
import type { Db } from './db/client.ts';
import { FollowError, FollowService } from './follow/service.ts';
import { HealthService } from './health/service.ts';
import { HlsProxy, ProxyError } from './hls/proxy.ts';
import { AdminService, PurgeError } from './services/admin.ts';
import { registerDefaultTasks, registerFollowTasks, TaskBusyError, TaskRunner } from './jobs/runner.ts';
import { DEV_SECRET_KEY } from './config.ts';
import { wireBreakerAlerts } from './notify/alerts.ts';
import { NotifyError, NotifyService } from './notify/service.ts';
import { AdsAdminService } from './services/ads-admin.ts';
import { CatalogService, FavoriteError } from './services/catalog.ts';
import { DashboardService } from './services/dashboard.ts';
import { SettingsService } from './services/settings.ts';
import { VideoAdminError, VideosAdminService } from './services/videos-admin.ts';
import { FingerprintError, FingerprintService } from './ads/fingerprints.ts';
import { registerPolishTasks, wireTaskAlerts } from './jobs/polish.ts';
import { ImageService, type LookupFn } from './meta/images.ts';
import { TmdbError, TmdbService } from './meta/tmdb.ts';
import { Sealer } from './notify/secrets.ts';
import { BackupError, BackupService, type BackupDriver } from './services/backups.ts';
import { CalendarService } from './services/calendar.ts';
import { MergeService } from './services/merges.ts';
import { StatsService } from './services/stats.ts';
import { systemInfo } from './services/system.ts';
import { UserError, UsersService } from './services/users.ts';
import { SessionsService } from './services/sessions.ts';
import { TwoFactorService } from './services/twofactor.ts';
import { RecommendService } from './services/recommend.ts';
import { LineSpeedService, speedBookSchema } from './services/linespeeds.ts';
import type { MailTransportFactory } from './notify/mail.ts';

declare module 'fastify' {
  interface FastifyInstance {
    collector: Collector;
    health: HealthService;
    tasks: TaskRunner;
    notify: NotifyService;
    follow: FollowService;
  }
}

export interface AppDeps {
  db: Db;
  /** 不传则用 app.log 创建（测试可注入带假 fetch 的 Collector） */
  collector?: Collector;
  sitePassword: string;
  cookieSecret: string;
  cookieSecure: boolean;
  webDist?: string | null;
  logger?: FastifyServerOptions['logger'];
  /** m3u8 代理用的 fetch（测试注入） */
  hlsFetch?: FetchLike;
  /** 健康检测用的 fetch（测试注入），默认同 hlsFetch */
  healthFetch?: FetchLike;
  /** 当前时间（测试快进熔断冷却） */
  now?: () => number;
  /** 定时增量采集间隔（分钟） */
  collectIntervalMin?: number;
  /** 加密推送渠道配置的密钥来源，默认开发密钥 */
  secretKey?: string;
  publicUrl?: string | null;
  vapidSubject?: string | null;
  /** 推送渠道和追剧可播放校验用的 fetch（测试注入），默认同 healthFetch */
  notifyFetch?: FetchLike;
  /** TMDB 接口用的 fetch（测试注入） */
  tmdbFetch?: FetchLike;
  /** 异地备份用的 fetch（测试注入） */
  offsiteFetch?: (url: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;
  /** TMDB 请求之间的间隔（毫秒），默认 250 */
  tmdbDelayMs?: number;
  /** 图片代理：不传时不缓存、直接跳转原图 */
  images?: { dir: string; maxMb: number; enabled: boolean; allowPrivate?: boolean; fetch?: FetchLike; lookup?: LookupFn };
  /** 每日备份：driver 来自 openDb 的句柄 */
  backup?: { driver: BackupDriver; dir: string; keep: number; hour: number };
  /** 启动时清除站长密码（RESET_OWNER_PASSWORD=true） */
  resetOwnerPassword?: boolean;
  /** 发邮件（测试注入） */
  mailTransport?: MailTransportFactory;
}

const id = z.coerce.number().int().positive();
const page = z.coerce.number().int().min(1).max(10000).default(1);

/** 采集源字段（不带默认值，PATCH 只更新传入的字段） */
const sourceFields = z.object({
  name: z.string().trim().min(1).max(40),
  apiUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), '只支持 http / https 地址'),
  format: z.enum(['json', 'xml']),
  enabled: z.boolean(),
  weight: z.number().int().min(0).max(1000),
  requestIntervalMs: z.number().int().min(0).max(60000),
  headers: z.record(z.string(), z.string()),
  adFilter: z.boolean(),
  backupUrls: z
    .array(
      z
        .string()
        .trim()
        .url()
        .refine((u) => /^https?:\/\//i.test(u), '只支持 http / https 地址'),
    )
    .max(5),
});
const sourceInput = sourceFields.extend({
  format: sourceFields.shape.format.default('json'),
  enabled: sourceFields.shape.enabled.default(true),
  weight: sourceFields.shape.weight.default(50),
  requestIntervalMs: sourceFields.shape.requestIntervalMs.default(500),
  headers: sourceFields.shape.headers.default({}),
  adFilter: sourceFields.shape.adFilter.default(true),
  backupUrls: sourceFields.shape.backupUrls.default([]),
});

const adRuleFields = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(['host', 'path', 'regex']),
  pattern: z.string().trim().min(1).max(300),
  points: z.number().int().min(0).max(1000),
  sourceId: z.number().int().positive().nullable(),
  enabled: z.boolean(),
});
const validRegex = (r: { kind?: string; pattern?: string }) => {
  if (r.kind !== 'regex' || !r.pattern) return true;
  try {
    new RegExp(r.pattern);
    return true;
  } catch {
    return false;
  }
};
const regexIssue = { message: '正则表达式无效', path: ['pattern'] };
const adRuleInput = adRuleFields
  .extend({
    points: adRuleFields.shape.points.default(100),
    sourceId: adRuleFields.shape.sourceId.default(null),
    enabled: adRuleFields.shape.enabled.default(true),
  })
  .refine(validRegex, regexIssue);
const adRulePatch = adRuleFields.partial().refine(validRegex, regexIssue);
const seconds = z.number().min(0).max(6 * 3600).nullable();

const historyInput = z.object({
  videoId: id,
  epKey: z.string().regex(/^[ns]\d+$/),
  epLabel: z.string().max(100),
  lineId: z.number().int().positive().nullable(),
  positionSec: z.number().min(0),
  durationSec: z.number().min(0),
});

export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true });
  const collector = deps.collector ?? new Collector(deps.db, app.log);
  app.decorate('collector', collector);
  const health = new HealthService(deps.db, collector, { fetch: deps.healthFetch ?? deps.hlsFetch, now: deps.now, log: app.log });
  app.decorate('health', health);
  const settings = new SettingsService(deps.db);
  const users = new UsersService(deps.db, { sitePassword: deps.sitePassword, resetOwnerPassword: deps.resetOwnerPassword, now: deps.now });
  await users.init(app.log);
  const sessions = new SessionsService(deps.db, deps.now);
  const notifyFetch = deps.notifyFetch ?? deps.healthFetch ?? deps.hlsFetch;
  const notify = new NotifyService(deps.db, settings, {
    secretKey: deps.secretKey ?? DEV_SECRET_KEY,
    publicUrl: deps.publicUrl,
    vapidSubject: deps.vapidSubject,
    fetch: notifyFetch,
    now: deps.now,
    log: app.log,
    users,
    mailTransport: deps.mailTransport,
  });
  app.decorate('notify', notify);
  const follow = new FollowService(deps.db, collector, health, notify, { fetch: notifyFetch, now: deps.now, log: app.log });
  app.decorate('follow', follow);
  wireBreakerAlerts(deps.db, health, notify);
  const videosAdmin = new VideosAdminService(deps.db);
  const merges = new MergeService(deps.db, settings, videosAdmin);
  const fingerprints = new FingerprintService(deps.db, settings, deps.now);
  const tmdb = new TmdbService(deps.db, settings, new Sealer(deps.secretKey ?? DEV_SECRET_KEY), { fetch: deps.tmdbFetch, now: deps.now, log: app.log, delayMs: deps.tmdbDelayMs });
  const imgOpts = deps.images ?? { dir: '', maxMb: 0, enabled: false };
  const images = new ImageService(deps.db, tmdb, { ...imgOpts, now: deps.now, log: app.log });
  const backups = new BackupService(deps.backup?.driver ?? null, {
    dir: deps.backup?.dir ?? '',
    keep: deps.backup?.keep ?? 7,
    hour: deps.backup?.hour ?? 4,
    now: deps.now,
    log: app.log,
  });
  const offsite = new OffsiteService(settings, backups, { secretKey: deps.secretKey ?? DEV_SECRET_KEY, fetch: deps.offsiteFetch, now: deps.now });
  const calendar = new CalendarService(deps.db, deps.now);

  const tasks = new TaskRunner(app.log);
  registerDefaultTasks(tasks, {
    db: deps.db,
    collector,
    health,
    log: app.log,
    collectIntervalMin: deps.collectIntervalMin ?? 20,
    afterCollect: async () => {
      await follow.check();
      await merges.scan();
    },
    async extraCleanup() {
      const fp = await fingerprints.cleanup();
      const img = imgOpts.enabled ? await images.cleanup() : 0;
      const ses = await sessions.cleanup();
      return `清理指纹候选 ${fp} 条${img ? `、图片缓存 ${img} 个` : ''}${ses ? `、过期登录 ${ses} 条` : ''}`;
    },
  });
  registerFollowTasks(tasks, { follow, notify });
  registerPolishTasks(tasks, { tmdb, merges, backups: deps.backup ? backups : null, offsite });
  wireTaskAlerts(tasks, notify);
  app.decorate('tasks', tasks);
  app.addHook('onClose', async () => tasks.stop());
  const proxy = new HlsProxy(deps.db, settings, deps.cookieSecret, deps.hlsFetch, fingerprints);
  const stats = new StatsService(deps.db, (k) => users.timezone(k), deps.now);
  const catalog = new CatalogService(deps.db, settings, proxy, health, follow, users, stats);
  const recommend = new RecommendService(deps.db, users, deps.now);
  const lineSpeedSync = new LineSpeedService(deps.db, deps.now);
  const admin = new AdminService(deps.db, collector, health);
  const dashboard = new DashboardService(deps.db, health, admin, tasks, { merges, backups: deps.backup ? backups : null });
  const adsAdmin = new AdsAdminService(deps.db, settings, proxy, fingerprints);

  await app.register(cookie, { secret: deps.cookieSecret });
  registerAuth(app, {
    users,
    secureCookie: deps.cookieSecure,
    recovery: new RecoveryService(users, notify, app.log),
    sessions,
    twoFactor: new TwoFactorService(deps.db, users, new Sealer(deps.secretKey ?? DEV_SECRET_KEY), deps.now),
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      // 自定义校验（如“正则表达式无效”）的提示是写给用户看的，直接返回
      const custom = err.issues.find((i) => i.code === 'custom');
      return reply.code(400).send({ error: custom?.message ?? '参数错误', issues: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    }
    if (err instanceof SourceBusyError || err instanceof TaskBusyError) return reply.code(409).send({ error: err.message });
    if (err instanceof ProxyError) return reply.code(err.status).send({ error: err.message });
    if (
      err instanceof VideoAdminError ||
      err instanceof NotifyError ||
      err instanceof FollowError ||
      err instanceof FingerprintError ||
      err instanceof BackupError ||
      err instanceof OffsiteError ||
      err instanceof FavoriteError ||
      err instanceof PurgeError
    )
      return reply.code(400).send({ error: err.message });
    if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof TmdbError) return reply.code(err.fatal ? 502 : 400).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? '服务器内部错误' : (err as Error).message });
  });

  // ---------- 前台 ----------
  app.get('/api/categories', () => catalog.categories());

  app.get('/api/home', (req) => catalog.home(req.userKey));

  app.get('/api/videos', (req) => {
    const q = z
      .object({
        category: z.string().max(20).optional(),
        year: z.coerce.number().int().min(1900).max(2100).optional(),
        area: z.string().max(20).optional(),
        status: z.enum(['ongoing', 'finished']).optional(),
        sort: z.enum(['updated', 'year', 'created']).default('updated'),
        page,
        pageSize: z.coerce.number().int().min(1).max(60).default(24),
      })
      .parse(req.query);
    return catalog.list(q);
  });

  app.get('/api/filters', (req) => {
    const q = z.object({ category: z.string().max(20).optional() }).parse(req.query);
    return catalog.filters(q.category);
  });

  app.get('/api/search', async (req) => {
    const q = z.object({ q: z.string().max(50).default(''), page, pageSize: z.coerce.number().int().min(1).max(60).default(24) }).parse(req.query);
    return catalog.search(q.q, q.page, q.pageSize, await users.hiddenCategories(req.userKey));
  });

  app.get('/api/videos/:id', async (req, reply) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const detail = await catalog.detail(videoId, req.userKey);
    return detail ?? reply.code(404).send({ error: '影片不存在' });
  });

  // 相似影片和为你推荐（M10）：单独请求，不拖慢详情页和首页
  app.get('/api/videos/:id/similar', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    return recommend.similar(videoId, req.userKey);
  });
  app.get('/api/recommend', (req) => recommend.forYou(req.userKey));

  // ---------- 线路测速记录的多设备同步（M11）：只有在设备上打开同步才会调用 ----------
  app.get('/api/account/line-speeds', (req) => lineSpeedSync.get(req.userKey));
  app.post('/api/account/line-speeds', (req) => {
    const { book } = z.object({ book: speedBookSchema }).parse(req.body);
    return lineSpeedSync.merge(req.userKey, book);
  });
  app.delete('/api/account/line-speeds', (req) => lineSpeedSync.clear(req.userKey));

  app.get('/api/play/:id', async (req, reply) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const q = z.object({ ep: z.string().regex(/^[ns]\d+$/).optional(), line: id.optional() }).parse(req.query);
    const info = await catalog.play(videoId, q.ep, q.line, req.userKey);
    return info ?? reply.code(404).send({ error: '没有可播放的线路' });
  });

  // 播放器上报（用户层检测）：成功 / 失败 / 卡顿
  app.post('/api/play/report', { logLevel: 'warn' }, async (req) => {
    const body = z
      .object({
        lineId: z.number().int().positive(),
        episodeId: z.number().int().positive().optional(),
        kind: z.enum(['ok', 'fail', 'stall']),
        reason: z.string().max(200).optional(),
      })
      .parse(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    return { ok: await health.report(req.userKey, body) };
  });

  app.put('/api/videos/:id/prefs', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const body = z.object({ introSec: seconds, outroSec: seconds }).parse(req.body);
    await catalog.savePrefs(req.userKey, videoId, body);
    return { ok: true };
  });

  // ---------- m3u8 代理（去广告） ----------
  const sendPlaylist = (reply: FastifyReply, p: { body: string; adsHeader: string | null }) => {
    reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'private, max-age=300');
    if (p.adsHeader) reply.header('x-vodhub-ads', p.adsHeader);
    return reply.send(p.body);
  };
  const noad = z.object({ noad: z.enum(['0', '1']).optional() });

  app.get('/api/hls/ep/:id/index.m3u8', async (req, reply) => {
    const { id: episodeId } = z.object({ id }).parse(req.params);
    const q = noad.parse(req.query);
    return sendPlaylist(reply, await proxy.episode(episodeId, q.noad === '1'));
  });

  app.get('/api/hls/sub.m3u8', async (req, reply) => {
    const q = noad.extend({ e: id, u: z.string().min(1).max(4000), s: z.string().min(1).max(64) }).parse(req.query);
    return sendPlaylist(reply, await proxy.nested(q.e, q.u, q.s, q.noad === '1'));
  });

  app.get('/api/history', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return catalog.history(req.userKey, q.limit);
  });

  // PUT 用于正常保存；POST 用于页面关闭时 sendBeacon
  const saveHistory = async (req: { body: unknown; userKey: string }) => {
    const body = historyInput.parse(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    await catalog.saveHistory(req.userKey, body);
    recommend.forget(req.userKey);
    return { ok: true };
  };
  app.put('/api/history', saveHistory);
  app.post('/api/history', saveHistory);
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.delete('/api/history/:id', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    await catalog.deleteHistory(req.userKey, videoId);
    return { ok: true };
  });

  // ---------- 追剧 ----------
  app.get('/api/following', (req) => follow.list(req.userKey));

  app.put('/api/follows/:id', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const body = z.object({ notify: z.boolean().optional() }).parse(req.body ?? {});
    await follow.follow(req.userKey, videoId);
    recommend.forget(req.userKey);
    if (body.notify != null) return follow.setNotify(req.userKey, videoId, body.notify);
    return follow.status(req.userKey, videoId);
  });

  app.delete('/api/follows/:id', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    await follow.unfollow(req.userKey, videoId);
    return { ok: true };
  });

  app.post('/api/following/keywords', async (req) => {
    const body = z.object({ keyword: z.string().max(40) }).parse(req.body);
    return follow.addKeyword(req.userKey, body.keyword);
  });

  app.delete('/api/following/keywords/:id', (req) => {
    const { id: kwId } = z.object({ id }).parse(req.params);
    return follow.removeKeyword(req.userKey, kwId);
  });

  // ---------- 站内信 ----------
  app.get('/api/notifications', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return notify.list(req.userKey, q.limit);
  });
  app.get('/api/notifications/unread', { logLevel: 'warn' }, async (req) => ({ unread: await notify.unread(req.userKey) }));
  app.post('/api/notifications/read', async (req) => {
    const body = z.object({ ids: z.array(z.number().int().positive()).max(500) }).parse(req.body);
    await notify.markRead(req.userKey, body.ids);
    return { unread: await notify.unread(req.userKey) };
  });
  app.post('/api/notifications/read-all', async (req) => {
    await notify.readAll(req.userKey);
    return { unread: 0 };
  });

  // ---------- 推送设置 ----------
  const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM');
  const prefsInput = z
    .object({
      mode: z.enum(['realtime', 'digest']),
      digestTime: hhmm,
      quietEnabled: z.boolean(),
      quietStart: hhmm,
      quietEnd: hhmm,
      finishedAlert: z.boolean(),
      onlineAlert: z.boolean(),
      lineAlert: z.boolean(),
      systemAlert: z.boolean(),
    })
    .partial();

  app.get('/api/push/setup', (req) => notify.setup(req.userKey));
  app.put('/api/push/prefs', (req) => notify.savePrefs(req.userKey, prefsInput.parse(req.body)));

  app.post('/api/push/channels', async (req, reply) => {
    const body = z
      .object({ kind: z.enum(['bark', 'webhook']), url: z.string().trim().min(1).max(1000), name: z.string().max(40).default('') })
      .parse(req.body);
    return reply.code(201).send(await notify.addUrlChannel(req.userKey, body.kind, body.url, body.name));
  });
  app.patch('/api/push/channels/:id', (req) => {
    const { id: channelId } = z.object({ id }).parse(req.params);
    const body = z.object({ name: z.string().trim().min(1).max(40), enabled: z.boolean() }).partial().parse(req.body);
    return notify.updateChannel(req.userKey, channelId, body);
  });
  app.delete('/api/push/channels/:id', async (req) => {
    const { id: channelId } = z.object({ id }).parse(req.params);
    await notify.deleteChannel(req.userKey, channelId);
    return { ok: true };
  });
  app.post('/api/push/channels/:id/verify', (req) => {
    const { id: channelId } = z.object({ id }).parse(req.params);
    const body = z.object({ code: z.string().max(20) }).parse(req.body);
    return notify.verifyEmail(req.userKey, channelId, body.code);
  });
  app.post('/api/push/channels/:id/resend', (req) => {
    const { id: channelId } = z.object({ id }).parse(req.params);
    return notify.resendVerify(req.userKey, channelId);
  });
  app.post('/api/push/channels/:id/test', (req) => {
    const { id: channelId } = z.object({ id }).parse(req.params);
    return notify.testChannel(req.userKey, channelId);
  });
  app.post('/api/push/inbox/test', async (req) => ({ id: await notify.testInbox(req.userKey) }));
  app.post('/api/push/email', async (req, reply) => {
    const body = z.object({ address: z.string().trim().min(3).max(200) }).parse(req.body);
    return reply.code(201).send(await notify.addEmailChannel(req.userKey, body.address));
  });

  app.post('/api/push/webpush', (req) => {
    const body = z
      .object({
        subscription: z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }),
        name: z.string().max(40).default(''),
      })
      .parse(req.body);
    return notify.subscribeWebPush(req.userKey, body.subscription, body.name);
  });
  app.delete('/api/push/webpush', async (req) => {
    const body = z.object({ endpoint: z.string().max(2000) }).parse(req.body);
    await notify.unsubscribeWebPush(req.userKey, body.endpoint);
    return { ok: true };
  });

  app.post('/api/push/telegram/bind', (req) => notify.startTelegramBind(req.userKey));
  app.post('/api/push/telegram/bind/finish', (req) => notify.finishTelegramBind(req.userKey));
  app.put('/api/admin/push/telegram', (req) => {
    const body = z.object({ token: z.string().max(200).nullable() }).parse(req.body);
    return notify.setTelegramToken(body.token);
  });

  // ---------- 邮件服务（SMTP） ----------
  app.put('/api/admin/smtp', (req) => {
    const body = z
      .object({
        host: z.string().trim().min(1).max(200),
        port: z.number().int().min(1).max(65535),
        security: z.enum(['tls', 'starttls', 'none']),
        user: z.string().max(200).default(''),
        pass: z.string().max(500).optional(),
        from: z.string().trim().min(3).max(200),
      })
      .parse(req.body);
    return notify.saveSmtp(body);
  });
  app.delete('/api/admin/smtp', () => notify.clearSmtp());
  app.post('/api/admin/smtp/test', (req) => {
    const body = z.object({ to: z.string().max(200) }).parse(req.body);
    return notify.testSmtp(body.to);
  });

  // ---------- 用户与邀请码 ----------
  const userKeyParam = z.object({ key: z.string().min(1).max(40) });
  app.get('/api/admin/users', () => users.overview());
  app.patch('/api/admin/users/:key', (req) => {
    const { key } = userKeyParam.parse(req.params);
    const body = z
      .object({ role: z.enum(['admin', 'user']), disabled: z.boolean(), displayName: z.string().max(40) })
      .partial()
      .parse(req.body);
    return users.adminUpdate(req.userKey, key, body);
  });
  app.post('/api/admin/users/:key/password', async (req) => {
    const { key } = userKeyParam.parse(req.params);
    return { password: await users.adminResetPassword(req.userKey, key) };
  });
  app.post('/api/admin/users/:key/2fa/reset', (req) => {
    const { key } = userKeyParam.parse(req.params);
    return users.adminResetTwoFactor(req.userKey, key);
  });
  app.delete('/api/admin/users/:key', async (req) => {
    const { key } = userKeyParam.parse(req.params);
    await users.adminDelete(req.userKey, key);
    return { ok: true };
  });
  app.post('/api/admin/invites', async (req, reply) => {
    const body = z
      .object({
        role: z.enum(['admin', 'user']).default('user'),
        maxUses: z.number().int().min(1).max(100).default(1),
        expiresDays: z.number().int().min(1).max(365).nullable().default(7),
        note: z.string().max(40).default(''),
      })
      .parse(req.body ?? {});
    return reply.code(201).send({ code: await users.createInvite(req.userKey, body) });
  });
  app.post('/api/admin/invites/:id/revoke', async (req) => {
    const { id: inviteId } = z.object({ id }).parse(req.params);
    await users.revokeInvite(inviteId);
    return { ok: true };
  });
  app.delete('/api/admin/invites/:id', async (req) => {
    const { id: inviteId } = z.object({ id }).parse(req.params);
    await users.deleteInvite(inviteId);
    return { ok: true };
  });

  // ---------- 后台 ----------
  app.get('/api/admin/sources', () => admin.listSources());

  app.post('/api/admin/sources', async (req, reply) => {
    const sourceId = await admin.createSource(sourceInput.parse(req.body));
    return reply.code(201).send({ id: sourceId });
  });

  app.patch('/api/admin/sources/:id', async (req, reply) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const ok = await admin.updateSource(sourceId, sourceFields.partial().parse(req.body));
    proxy.invalidate(); // 去广告开关、请求头可能变了
    return ok ? { ok } : reply.code(404).send({ error: '采集源不存在' });
  });

  app.delete('/api/admin/sources/:id', async (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    await admin.deleteSource(sourceId);
    return { ok: true };
  });

  app.post('/api/admin/sources/:id/test', (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    return admin.testSource(sourceId);
  });

  app.get('/api/admin/sources/:id/categories', (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    return admin.sourceCategories(sourceId);
  });

  app.post('/api/admin/sources/:id/categories/refresh', async (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const count = await collector.refreshCategories(sourceId);
    return { count };
  });

  app.put('/api/admin/sources/:id/categories', async (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const items = z.array(z.object({ remoteTypeId: z.number().int(), categoryId: z.number().int().positive().nullable() })).max(500).parse(req.body);
    await admin.setSourceCategories(sourceId, items);
    return { ok: true };
  });

  // 改成“不采集”后，把这些分类下已经采到的条目一并移除
  app.post('/api/admin/sources/:id/categories/purge', async (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const { remoteTypeIds } = z.object({ remoteTypeIds: z.array(z.number().int()).min(1).max(500) }).parse(req.body);
    return admin.purgeCategories(sourceId, remoteTypeIds);
  });

  app.post('/api/admin/sources/:id/collect', async (req, reply) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const body = z
      .object({ mode: z.enum(['full', 'incremental']).default('incremental'), hours: z.number().int().min(1).max(24 * 30).default(24) })
      .parse(req.body ?? {});
    const runId = await collector.start(sourceId, body.mode, { hours: body.hours });
    return reply.code(202).send({ runId });
  });

  // 健康检测 / 熔断
  app.get('/api/admin/sources/:id/health', (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    return health.detail(sourceId);
  });
  app.post('/api/admin/sources/:id/probe', async (req, reply) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    const body = z.object({ play: z.boolean().default(true) }).parse(req.body ?? {});
    try {
      const api = await health.checkApi(sourceId);
      const play = body.play && api.ok ? await health.checkPlay(sourceId) : [];
      return { api, play, health: await health.get(sourceId) };
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.post('/api/admin/sources/:id/reset', async (req) => {
    const { id: sourceId } = z.object({ id }).parse(req.params);
    await health.reset(sourceId);
    return health.get(sourceId);
  });

  app.get('/api/admin/dashboard', () => dashboard.get());
  app.get('/api/admin/tasks', () => tasks.list());
  app.post('/api/admin/tasks/:name/run', async (req, reply) => {
    const { name } = z.object({ name: z.string().max(40) }).parse(req.params);
    const { wait } = z.object({ wait: z.boolean().default(false) }).parse(req.body ?? {});
    if (!tasks.has(name)) return reply.code(404).send({ error: '任务不存在' });
    const done = tasks.runNow(name);
    if (wait) await done;
    return reply.code(wait ? 200 : 202).send(tasks.get(name));
  });

  // 去广告规则
  app.get('/api/admin/ads', () => adsAdmin.overview());
  app.put('/api/admin/ads/settings', (req) => {
    const body = z
      .object({
        enabled: z.boolean(),
        threshold: z.number().int().min(10).max(200),
        maxRemoveRatio: z.number().min(0.01).max(0.5),
        fingerprint: z.boolean(),
        fingerprintMinVideos: z.number().int().min(2).max(50),
      })
      .partial()
      .parse(req.body);
    return adsAdmin.updateSettings(body);
  });
  app.post('/api/admin/ads/rules', async (req, reply) => {
    const ruleId = await adsAdmin.createRule(adRuleInput.parse(req.body));
    return reply.code(201).send({ id: ruleId });
  });
  app.patch('/api/admin/ads/rules/:id', async (req, reply) => {
    const { id: ruleId } = z.object({ id }).parse(req.params);
    const ok = await adsAdmin.updateRule(ruleId, adRulePatch.parse(req.body));
    return ok ? { ok } : reply.code(404).send({ error: '规则不存在' });
  });
  app.delete('/api/admin/ads/rules/:id', async (req) => {
    const { id: ruleId } = z.object({ id }).parse(req.params);
    await adsAdmin.deleteRule(ruleId);
    return { ok: true };
  });
  app.post('/api/admin/ads/debug', (req) => {
    const body = z
      .object({
        url: z.string().trim().url().optional(),
        episodeId: z.number().int().positive().optional(),
        sourceId: z.number().int().positive().nullable().optional(),
        threshold: z.number().int().min(10).max(200).optional(),
      })
      .refine((b) => b.url || b.episodeId, '请提供 m3u8 地址或剧集 ID')
      .parse(req.body);
    return proxy.debug(body);
  });

  // 广告指纹库（R6）
  const fpKey = z.object({ key: z.string().min(3).max(500) });
  app.get('/api/admin/ads/fingerprints', (req) => {
    const q = z
      .object({
        status: z.enum(['active', 'candidate', 'auto', 'manual', 'ignored']).optional(),
        q: z.string().max(100).optional(),
        page,
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      })
      .parse(req.query);
    return fingerprints.list(q);
  });
  app.post('/api/admin/ads/fingerprints', async (req, reply) => {
    const { urls } = z.object({ urls: z.array(z.string().max(2000)).min(1).max(500) }).parse(req.body);
    return reply.code(201).send({ added: await fingerprints.addManual(urls) });
  });
  app.patch('/api/admin/ads/fingerprints', async (req) => {
    const body = fpKey.extend({ status: z.enum(['manual', 'ignored', 'candidate']) }).parse(req.body);
    await fingerprints.setStatus(body.key, body.status);
    return { ok: true };
  });
  app.delete('/api/admin/ads/fingerprints', async (req) => {
    const { key } = fpKey.parse(req.query);
    await fingerprints.remove(key);
    return { ok: true };
  });

  // 待确认合并队列
  app.get('/api/admin/merges', () => merges.list());
  app.post('/api/admin/merges/scan', () => merges.scan());
  app.post('/api/admin/merges/:id', (req) => {
    const { id: mergeId } = z.object({ id }).parse(req.params);
    const body = z.object({ action: z.enum(['merge', 'reject']), keep: z.enum(['target', 'video']).default('target') }).parse(req.body);
    return merges.resolve(mergeId, body.action, body.keep);
  });

  // TMDB 元数据
  app.put('/api/admin/tmdb', async (req) => {
    const body = z
      .object({
        key: z.string().trim().max(400).nullable(),
        apiBase: z.string().trim().url(),
        imageBase: z.string().trim().url(),
        language: z.string().trim().regex(/^[a-z]{2}(-[A-Z]{2})?$/, '语言格式如 zh-CN'),
      })
      .partial()
      .parse(req.body);
    await tmdb.configure(body);
    return (await sysInfo()).tmdb;
  });
  app.post('/api/admin/videos/:id/tmdb', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.literal('manual'),
          tmdbId: z.number().int().positive(),
          type: z.enum(['tv', 'movie']),
          season: z.number().int().min(0).max(100).nullable().default(null),
        }),
        z.object({ action: z.literal('none') }),
        z.object({ action: z.literal('rematch') }),
      ])
      .parse(req.body);
    if (body.action === 'rematch') return { tmdb: await tmdb.rematch(videoId) };
    return { tmdb: await tmdb.setManual(videoId, body.action === 'none' ? null : body) };
  });

  // 系统与备份
  const sysInfo = () =>
    systemInfo({ dbKind: deps.backup?.driver.kind ?? 'pglite', backups, tmdb, images, imageMaxMb: imgOpts.maxMb, settings, tasks, notify, offsite });
  app.get('/api/admin/system', () => sysInfo());
  app.post('/api/admin/backups', async (_req, reply) => reply.code(201).send(await backups.run()));
  app.get('/api/admin/backups/:name', async (req, reply) => {
    const { name } = z.object({ name: z.string().max(80) }).parse(req.params);
    const file = backups.path(name);
    const stream = createReadStream(file);
    await new Promise<void>((ok, fail) => {
      stream.once('open', () => ok());
      stream.once('error', () => fail(new BackupError('备份文件不存在')));
    });
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(stream);
  });
  app.delete('/api/admin/backups/:name', async (req) => {
    const { name } = z.object({ name: z.string().max(80) }).parse(req.params);
    await backups.remove(name);
    return { ok: true };
  });
  // 异地备份
  app.get('/api/admin/offsite', () => offsite.info());
  app.put('/api/admin/offsite', (req) => {
    const s = z.string().max(500);
    const body = z
      .object({
        kind: z.enum(['none', 's3', 'webdav']),
        keep: z.number().int().min(1).max(100),
        s3: z
          .object({
            endpoint: s,
            region: z.string().max(50),
            bucket: z.string().max(63),
            prefix: z.string().max(200),
            accessKey: z.string().max(200),
            secretKey: s.optional(),
            pathStyle: z.boolean(),
          })
          .optional(),
        webdav: z.object({ url: s, user: z.string().max(200), password: s.optional() }).optional(),
        encrypt: z.boolean().optional(),
        passphrase: z.string().max(200).optional(),
      })
      .parse(req.body);
    return offsite.save(body);
  });
  app.post('/api/admin/offsite/test', () => offsite.test());
  // 大文件上传可能要几分钟：后台进行，页面轮询状态
  app.post('/api/admin/offsite/upload', async (_req, reply) => {
    if (!(await offsite.enabled())) throw new OffsiteError('先配置并保存异地备份');
    if (!(await backups.list()).length) throw new OffsiteError('还没有本地备份，先点“立即备份”');
    offsite.upload(true).catch((err) => app.log.warn({ err }, '异地备份上传失败'));
    return reply.code(202).send({ started: true });
  });
  // 换口令后把远端旧备份改用新口令加密（M10），同样后台进行
  app.post('/api/admin/offsite/rekey', async (_req, reply) => {
    const o = await offsite.info();
    if (o.kind === 'none') throw new OffsiteError('先配置并保存异地备份');
    if (!o.encrypt || !o.hasPassphrase) throw new OffsiteError('先开启加密并设置口令');
    offsite.rekey().catch((err) => app.log.warn({ err }, '重新加密远端备份失败'));
    return reply.code(202).send({ started: true });
  });
  app.delete('/api/admin/images/cache', async () => ({ removed: imgOpts.enabled ? await images.clear() : 0 }));

  // 影片管理：合并 / 拆分
  app.get('/api/admin/videos', (req) => {
    const q = z.object({ q: z.string().max(50).default(''), page, pageSize: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
    return videosAdmin.list(q.q, q.page, q.pageSize);
  });
  app.get('/api/admin/videos/:id', async (req, reply) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    return (await videosAdmin.detail(videoId)) ?? reply.code(404).send({ error: '影片不存在' });
  });
  app.post('/api/admin/videos/:id/merge', async (req) => {
    const { id: targetId } = z.object({ id }).parse(req.params);
    const { fromId } = z.object({ fromId: z.number().int().positive() }).parse(req.body);
    await videosAdmin.merge(targetId, fromId);
    return { ok: true };
  });
  app.post('/api/admin/video-sources/:id/split', async (req) => {
    const { id: vsId } = z.object({ id }).parse(req.params);
    return { videoId: await videosAdmin.split(vsId) };
  });

  app.get('/api/admin/runs', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(30), sourceId: id.optional() }).parse(req.query);
    return admin.runs(q.limit, q.sourceId);
  });

  // 更新日历
  app.get('/api/calendar', async (req) => {
    const q = z
      .object({ scope: z.enum(['following', 'all']).default('following'), offset: z.coerce.number().int().min(-8).max(4).default(0) })
      .parse(req.query);
    return calendar.week(req.userKey, q.scope, q.offset, await users.timezone(req.userKey), await users.hiddenCategories(req.userKey));
  });

  // ---------- 收藏 ----------
  app.get('/api/favorites', (req) => catalog.favorites(req.userKey));

  app.put('/api/favorites/:id', async (req, reply) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    if (!(await catalog.addFavorite(req.userKey, videoId))) return reply.code(404).send({ error: '影片不存在' });
    recommend.forget(req.userKey);
    return { favorite: true };
  });

  app.patch('/api/favorites/:id', async (req, reply) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    const body = z.object({ folderId: z.number().int().positive().nullable().optional(), note: z.string().max(400).optional() }).parse(req.body);
    if (!(await catalog.updateFavorite(req.userKey, videoId, body))) return reply.code(404).send({ error: '没有收藏这部影片' });
    return { ok: true };
  });

  app.post('/api/favorite-folders', async (req, reply) => {
    const body = z.object({ name: z.string().max(100) }).parse(req.body);
    return reply.code(201).send(await catalog.createFolder(req.userKey, body.name));
  });

  app.patch('/api/favorite-folders/:id', async (req) => {
    const { id: folderId } = z.object({ id }).parse(req.params);
    const body = z.object({ name: z.string().max(100) }).parse(req.body);
    await catalog.renameFolder(req.userKey, folderId, body.name);
    return { ok: true };
  });

  app.delete('/api/favorite-folders/:id', async (req) => {
    const { id: folderId } = z.object({ id }).parse(req.params);
    await catalog.deleteFolder(req.userKey, folderId);
    return { ok: true };
  });

  app.delete('/api/favorites/:id', async (req) => {
    const { id: videoId } = z.object({ id }).parse(req.params);
    await catalog.removeFavorite(req.userKey, videoId);
    return { favorite: false };
  });

  // ---------- 观看统计 ----------
  app.get('/api/stats', (req) => {
    const q = z
      .object({ range: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.literal(0)])).default(30) })
      .parse(req.query);
    return stats.summary(req.userKey, q.range);
  });

  app.get('/api/stats/year', (req) => {
    const q = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }).parse(req.query);
    return stats.year(req.userKey, q.year);
  });

  app.get('/api/stats/export.csv', async (req, reply) => {
    const csv = await stats.exportCsv(req.userKey);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="vodhub-stats-${day}.csv"`)
      .header('cache-control', 'no-store')
      .send(csv);
  });

  app.delete('/api/stats', async (req) => {
    await stats.clear(req.userKey);
    return { ok: true };
  });

  // 海报 / 背景图代理
  app.get('/api/img/:kind/:id', { logLevel: 'warn' }, async (req, reply) => {
    const p = z.object({ kind: z.enum(['poster', 'backdrop']), id }).parse(req.params);
    const q = z.object({ w: z.coerce.number().int().min(1).max(4000).optional() }).passthrough().parse(req.query);
    if (!images.enabled) {
      const url = await images.redirect(p.kind, p.id);
      return url ? reply.redirect(url, 302) : reply.code(404).send({ error: '没有图片' });
    }
    const img = await images.get(p.kind, p.id, q.w);
    if (!img) return reply.code(404).header('cache-control', 'private, max-age=600').send({ error: '图片不可用' });
    if (req.headers['if-none-match'] === img.etag) return reply.code(304).send();
    return reply
      .header('content-type', img.contentType)
      .header('cache-control', 'private, max-age=2592000, immutable')
      .header('etag', img.etag)
      .send(createReadStream(img.file));
  });

  // 健康检查：数据库连不上时返回 503，供 Docker / 反代探活
  app.get('/api/health', { logLevel: 'warn' }, async (_req, reply) => {
    try {
      await deps.db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false, error: '数据库不可用' });
    }
  });


  // ---------- 前端静态文件（生产环境，SPA 回退到 index.html） ----------
  if (deps.webDist) {
    await app.register(fastifyStatic, {
      root: deps.webDist,
      wildcard: false,
      // 带 hash 的资源长期缓存；index.html 每次都重新验证，保证发版后能拿到新资源
      setHeaders: (res, filePath) => {
        res.header('cache-control', /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      // 只有前端路由（无扩展名）才回退到 index.html；缺失的 js/css 返回 404，避免浏览器把 HTML 当脚本执行
      if (req.method === 'GET' && !path.startsWith('/api/') && !/\.[a-z0-9]+$/i.test(path)) {
        return reply.header('cache-control', 'no-cache').sendFile('index.html');
      }
      return reply.code(404).send({ error: path.startsWith('/api/') ? '接口不存在' : '文件不存在' });
    });
  }

  return app;
}
