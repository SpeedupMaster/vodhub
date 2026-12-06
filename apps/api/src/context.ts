import type { SystemInfo } from '@vodhub/shared';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { FingerprintService } from './ads/fingerprints.ts';
import type { FetchLike } from './collector/applecms.ts';
import { Collector } from './collector/collector.ts';
import { DEV_SECRET_KEY } from './config.ts';
import type { Db } from './db/client.ts';
import { FollowService } from './follow/service.ts';
import { HealthService } from './health/service.ts';
import { HlsProxy } from './hls/proxy.ts';
import { registerPolishTasks, wireTaskAlerts } from './jobs/polish.ts';
import { registerDefaultTasks, registerFollowTasks, TaskRunner } from './jobs/runner.ts';
import { ImageService, type LookupFn } from './meta/images.ts';
import { TmdbService } from './meta/tmdb.ts';
import { wireBreakerAlerts } from './notify/alerts.ts';
import type { MailTransportFactory } from './notify/mail.ts';
import { Sealer } from './notify/secrets.ts';
import { NotifyService } from './notify/service.ts';
import { AdminService } from './services/admin.ts';
import { AdsAdminService } from './services/ads-admin.ts';
import { BackupService, type BackupDriver } from './services/backups.ts';
import { CalendarService } from './services/calendar.ts';
import { CatalogService } from './services/catalog.ts';
import { DashboardService } from './services/dashboard.ts';
import { LineSpeedService } from './services/linespeeds.ts';
import { MergeService } from './services/merges.ts';
import { OffsiteService } from './services/offsite.ts';
import { RecommendService } from './services/recommend.ts';
import { RecoveryService } from './services/recovery.ts';
import { SessionsService } from './services/sessions.ts';
import { SettingsService } from './services/settings.ts';
import { StatsService } from './services/stats.ts';
import { systemInfo } from './services/system.ts';
import { TwoFactorService } from './services/twofactor.ts';
import { UsersService } from './services/users.ts';
import { VideosAdminService } from './services/videos-admin.ts';

export interface AppDeps {
  db: Db;
  /** 不传则用 app.log 创建（测试可注入带假 fetch 的 Collector） */
  collector?: Collector;
  sitePassword: string;
  cookieSecret: string;
  cookieSecure: boolean;
  /** 是否信任反向代理 X-Forwarded-* 头，默认 false */
  trustProxy?: boolean | number | string;
  /** 是否允许出站请求访问内网/保留地址 */
  allowPrivateUrls?: boolean;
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
  /** 加密敏感配置的密钥来源，默认开发密钥 */
  secretKey?: string;
  /** 密钥轮换期用于兼容解密的旧密钥 */
  oldSecretKey?: string | null;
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

/** 装配好的各领域服务上下文，供路由模块按需取用 */
export interface AppContext {
  db: Db;
  collector: Collector;
  health: HealthService;
  settings: SettingsService;
  users: UsersService;
  sessions: SessionsService;
  recovery: RecoveryService;
  twoFactor: TwoFactorService;
  notify: NotifyService;
  follow: FollowService;
  videosAdmin: VideosAdminService;
  merges: MergeService;
  fingerprints: FingerprintService;
  tmdb: TmdbService;
  images: ImageService;
  imageEnabled: boolean;
  backups: BackupService;
  offsite: OffsiteService;
  calendar: CalendarService;
  tasks: TaskRunner;
  proxy: HlsProxy;
  stats: StatsService;
  catalog: CatalogService;
  recommend: RecommendService;
  lineSpeedSync: LineSpeedService;
  admin: AdminService;
  dashboard: DashboardService;
  adsAdmin: AdsAdminService;
  systemInfo: () => Promise<SystemInfo>;
}

/** 构造并串联所有领域服务、定时任务、密钥轮换与缓存失效钩子 */
export async function createAppContext(app: FastifyInstance, deps: AppDeps): Promise<AppContext> {
  const secretKey = deps.secretKey ?? DEV_SECRET_KEY;
  const oldSecretKey = deps.oldSecretKey ?? null;
  const notifyFetch = deps.notifyFetch ?? deps.healthFetch ?? deps.hlsFetch;
  const imgOpts = deps.images ?? { dir: '', maxMb: 0, enabled: false };

  const collector = deps.collector ?? new Collector(deps.db, app.log);
  const health = new HealthService(deps.db, collector, {
    fetch: deps.healthFetch ?? deps.hlsFetch,
    allowPrivate: deps.allowPrivateUrls,
    now: deps.now,
    log: app.log,
  });
  const settings = new SettingsService(deps.db);
  const users = new UsersService(deps.db, {
    sitePassword: deps.sitePassword,
    resetOwnerPassword: deps.resetOwnerPassword,
    settings,
    now: deps.now,
  });
  await users.init(app.log);
  const sessions = new SessionsService(deps.db, deps.now);
  const notify = new NotifyService(deps.db, settings, {
    secretKey,
    oldSecretKey,
    publicUrl: deps.publicUrl,
    vapidSubject: deps.vapidSubject,
    fetch: notifyFetch,
    allowPrivateUrls: deps.allowPrivateUrls,
    now: deps.now,
    log: app.log,
    users,
    mailTransport: deps.mailTransport,
  });
  const follow = new FollowService(deps.db, collector, health, notify, {
    fetch: notifyFetch,
    allowPrivate: deps.allowPrivateUrls,
    now: deps.now,
    log: app.log,
  });
  wireBreakerAlerts(deps.db, health, notify);

  const videosAdmin = new VideosAdminService(deps.db);
  const merges = new MergeService(deps.db, settings, videosAdmin);
  const fingerprints = new FingerprintService(deps.db, settings, deps.now);
  const tmdb = new TmdbService(deps.db, settings, new Sealer(secretKey, oldSecretKey), {
    fetch: deps.tmdbFetch,
    now: deps.now,
    log: app.log,
    delayMs: deps.tmdbDelayMs,
  });
  const images = new ImageService(deps.db, tmdb, {
    ...imgOpts,
    allowPrivate: imgOpts.allowPrivate ?? deps.allowPrivateUrls,
    now: deps.now,
    log: app.log,
  });
  const backups = new BackupService(deps.backup?.driver ?? null, {
    dir: deps.backup?.dir ?? '',
    keep: deps.backup?.keep ?? 7,
    hour: deps.backup?.hour ?? 4,
    now: deps.now,
    log: app.log,
  });
  const offsite = new OffsiteService(settings, backups, { secretKey, oldSecretKey, fetch: deps.offsiteFetch, now: deps.now });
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
      await merges.scan({ autoMerge: true });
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

  const proxy = new HlsProxy(
    deps.db,
    settings,
    deps.cookieSecret,
    deps.hlsFetch,
    fingerprints,
    deps.allowPrivateUrls != null ? { allowPrivate: deps.allowPrivateUrls } : {},
  );
  const stats = new StatsService(deps.db, (k) => users.timezone(k), deps.now);
  const catalog = new CatalogService(deps.db, settings, proxy, health, follow, users, stats);
  const recommend = new RecommendService(deps.db, users, deps.now);
  const lineSpeedSync = new LineSpeedService(deps.db, deps.now);
  const admin = new AdminService(deps.db, collector, health);
  const dashboard = new DashboardService(deps.db, health, admin, tasks, { merges, backups: deps.backup ? backups : null });
  const adsAdmin = new AdsAdminService(deps.db, settings, proxy, fingerprints);
  const recovery = new RecoveryService(users, notify, app.log);
  const twoFactor = new TwoFactorService(deps.db, users, new Sealer(secretKey, oldSecretKey), deps.now);

  // 数据变更后联动清理推荐与代理缓存
  collector.onChange(() => recommend.clearAll());
  videosAdmin.onChange(() => {
    recommend.clearAll();
    proxy.invalidate();
  });
  admin.onChange(() => {
    recommend.clearAll();
    proxy.invalidate();
  });

  return {
    db: deps.db,
    collector,
    health,
    settings,
    users,
    sessions,
    recovery,
    twoFactor,
    notify,
    follow,
    videosAdmin,
    merges,
    fingerprints,
    tmdb,
    images,
    imageEnabled: imgOpts.enabled,
    backups,
    offsite,
    calendar,
    tasks,
    proxy,
    stats,
    catalog,
    recommend,
    lineSpeedSync,
    admin,
    dashboard,
    adsAdmin,
    systemInfo: () =>
      systemInfo({ dbKind: deps.backup?.driver.kind ?? 'pglite', backups, tmdb, images, imageMaxMb: imgOpts.maxMb, settings, tasks, notify, offsite }),
  };
}
