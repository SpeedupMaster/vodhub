/** API 响应类型，前后端共用 */

export interface Category {
  id: number;
  slug: string;
  name: string;
}

export interface VideoCard {
  id: number;
  title: string;
  poster: string | null;
  year: number | null;
  area: string | null;
  remarks: string | null;
  isFinished: boolean;
  latestEp: number | null;
  totalEps: number | null;
  categoryId: number | null;
  updatedAt: string;
  /** TMDB 评分（0–10），未匹配时为 null */
  rating?: number | null;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EpisodeRef {
  key: string;
  label: string;
}

export interface LineInfo {
  id: number;
  name: string;
  sourceId: number;
  sourceName: string;
  /** 版本标签（国语、泰语、TV版…）：同一部影片合并了多个版本时才有 */
  version: string | null;
  /** 展示名，同一部影片内互不相同 */
  label: string;
  episodes: EpisodeRef[];
}

export interface HistoryEntry {
  videoId: number;
  epKey: string;
  epLabel: string;
  lineId: number | null;
  positionSec: number;
  durationSec: number;
  updatedAt: string;
}

export interface VideoDetail {
  video: VideoCard & {
    aliases: string[];
    lang: string | null;
    genres: string | null;
    director: string | null;
    actors: string | null;
    description: string | null;
    category: Category | null;
    /** TMDB 评分（0–10） */
    rating: number | null;
    /** 横幅图（TMDB），本站图片代理地址 */
    backdrop: string | null;
    /** 下一集的播出日期（TMDB），YYYY-MM-DD */
    nextAir: { date: string; ep: number | null } | null;
  };
  lines: LineInfo[];
  history: HistoryEntry | null;
  /** 追剧状态；未追为 null */
  follow: { notify: boolean } | null;
  /** 是否已收藏 */
  favorite: boolean;
}

export interface PlayCandidate {
  lineId: number;
  lineName: string;
  sourceId: number;
  sourceName: string;
  version: string | null;
  /** 展示名，与详情页 LineInfo.label 一致 */
  label: string;
  episodeId: number;
  /** 实际播放地址：开启去广告时是本站代理地址 */
  url: string;
  /** 资源站原始地址（代理失败或关闭去广告时直连） */
  rawUrl: string;
  adFiltered: boolean;
  /** 所属采集源的健康状态 */
  health: HealthStatus;
  /** 这条线路最近 10 分钟播放失败次数过多，已排到后面 */
  demoted: boolean;
}

export interface SkipPrefs {
  /** 片头长度：从 0 秒到片头结束的秒数 */
  introSec: number | null;
  /** 片尾长度：距离结尾的秒数（各集时长略有差异，用倒数更稳） */
  outroSec: number | null;
}

export interface PlayInfo {
  video: { id: number; title: string };
  episode: EpisodeRef;
  /** 按优先级排序：指定线路 → 上次线路 → 源权重 */
  candidates: PlayCandidate[];
  prev: EpisodeRef | null;
  next: EpisodeRef | null;
  /** 仅当历史记录正好是这一集时返回，用于续播 */
  resumeSec: number | null;
  skip: SkipPrefs;
}

/** “为你推荐”的一项（M10） */
export interface RecommendItem {
  video: VideoCard;
  /** 推荐理由，例如“看过《雾港来信》” */
  reason: string;
}

/** 首页“接着看”的一项：追剧有新集的和没看完的合成一个队列 */
export interface UpNextItem {
  video: VideoCard;
  /** 横幅图（TMDB），本站图片代理地址；没有时前端用海报 */
  backdrop: string | null;
  /** 纯文本剧情简介（优先 TMDB 简介，否则清洗后的资源站简介） */
  overview?: string | null;
  following: boolean;
  /** 在追且没看的集数；不在追为 0 */
  newEps: number;
  /** 上次看过以后新出的集数 */
  freshEps: number;
  /** 最近一次观看，含进度；还没看过为空 */
  history: HistoryEntry | null;
  /** 主按钮：继续 / 下一集 / 开始看 */
  cta: { label: string; epKey: string | null };
  /** 排序用：新集到达或最后一次观看，取较晚的 */
  at: string;
}

/** 首页空队列时的兜底主视觉信息 */
export interface HomeFeaturedFallback {
  video: VideoCard;
  backdrop: string | null;
  overview: string | null;
}

export interface HomeData {
  continueWatching: (HistoryEntry & { video: VideoCard })[];
  /** 追的剧里有新集没看的 */
  followUpdates: FollowItem[];
  /** 接着看：followUpdates 和没看完的 continueWatching 合并去重，按最近动静排 */
  upNext: UpNextItem[];
  /** upNext 为空时，供首页全宽影院主视觉展示的最新影片信息 */
  featuredFallback?: HomeFeaturedFallback | null;
  /** todayCount：这个分类今天（用户时区）有新集的影片数 */
  latest: { category: Category; items: VideoCard[]; todayCount: number }[];
}

export interface SourceSummary {
  id: number;
  name: string;
  apiUrl: string;
  format: 'json' | 'xml';
  enabled: boolean;
  weight: number;
  requestIntervalMs: number;
  headers: Record<string, string>;
  adFilter: boolean;
  /** 备用接口地址：主地址失败时依次尝试 */
  backupUrls: string[];
  lastCollectedAt: string | null;
  categoriesTotal: number;
  categoriesMapped: number;
  videoCount: number;
  running: boolean;
  health: SourceHealth;
}

export interface SourceCategory {
  remoteTypeId: number;
  remoteName: string;
  remoteParentId: number | null;
  categoryId: number | null;
  /** 这个源在这个分类下已经采集到的条目数（改成不采集后可以一并移除） */
  collected: number;
}

/** 移除不采集分类下已采集的条目 */
export interface CategoryPurgeResult {
  /** 删掉的源条目（连同它的线路和剧集） */
  entries: number;
  /** 只来自这些条目、没有其他来源而整部删除的影片 */
  videosDeleted: number;
  /** 其他源也有、只去掉了这个源线路的影片 */
  videosKept: number;
}

export interface CollectRun {
  id: number;
  sourceId: number;
  sourceName: string;
  mode: 'full' | 'incremental';
  status: 'running' | 'ok' | 'error';
  pages: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SourceTestResult {
  ok: boolean;
  latencyMs: number;
  categories: number;
  total: number;
  pageCount: number;
  sample: { title: string; lines: number; hlsLines: number }[];
  error?: string;
}

// ---------------------------------------------------------------- 去广告

export interface AdFilterSettings {
  enabled: boolean;
  threshold: number;
  maxRemoveRatio: number;
  /** R6：是否用指纹库识别广告 */
  fingerprint: boolean;
  /** 同一分片出现在多少部不同影片里就自动认定为广告 */
  fingerprintMinVideos: number;
}

/** candidate：还在观察；auto：出现在足够多的影片里，自动认定；manual：手动加入；ignored：手动排除，不再认定 */
export type FingerprintStatus = 'candidate' | 'auto' | 'manual' | 'ignored';

export interface AdFingerprintItem {
  key: string;
  sampleUrl: string;
  status: FingerprintStatus;
  /** 出现过的不同影片数 */
  videoCount: number;
  /** 被记录的次数（每次拉取未缓存的 m3u8 算一次） */
  seenCount: number;
  durationSec: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AdFingerprintList {
  items: AdFingerprintItem[];
  total: number;
  counts: Record<FingerprintStatus, number>;
}

export interface AdRuleItem {
  id: number;
  name: string;
  kind: 'host' | 'path' | 'regex';
  pattern: string;
  points: number;
  sourceId: number | null;
  sourceName: string | null;
  enabled: boolean;
  hits7d: number;
}

export interface AdRulesOverview {
  settings: AdFilterSettings;
  builtin: { id: string; name: string; points: number; desc: string; hits7d: number }[];
  rules: AdRuleItem[];
  /** 指纹库条数（生效中 = auto + manual） */
  fingerprints: { active: number; candidates: number };
}

export interface AdDebugResult {
  /** 实际分析的 media playlist 地址（输入是 master 时会自动选最高码率） */
  mediaUrl: string;
  note: string | null;
  report: import('./hls.ts').AdReport;
  /** 原始 m3u8 的行（地址已转为绝对地址），标出被移除的行 */
  lines: { text: string; removed: boolean }[];
}

// ---------------------------------------------------------------- 影片管理

export interface AdminVideoRow {
  id: number;
  title: string;
  year: number | null;
  category: string | null;
  latestEp: number | null;
  sourceCount: number;
  updatedAt: string;
}

export interface AdminVideoSource {
  id: number;
  sourceId: number;
  sourceName: string;
  remoteVodId: string;
  remoteTitle: string;
  remarks: string | null;
  lines: number;
  episodes: number;
}

export interface AdminVideoDetail {
  video: AdminVideoRow & { aliases: string[] };
  sources: AdminVideoSource[];
  tmdb: TmdbMatch | null;
}

/** TMDB 匹配状态：matched 自动匹配；manual 手动指定；none 没找到或手动设为不匹配 */
export interface TmdbMatch {
  status: 'matched' | 'manual' | 'none';
  id: number | null;
  type: 'tv' | 'movie' | null;
  season: number | null;
  title: string | null;
  rating: number | null;
  syncedAt: string | null;
}

/** 合并策略：smart 为字段级智能互补与择优融合，keep-target 为仅保留主侧原元数据 */
export type MergeMode = 'smart' | 'keep-target';

/** 单字段在智能合并预览中的来源标注 */
export type MergeFieldOrigin = 'same' | 'target' | 'video' | 'merged';

export interface MergePreview {
  title: string;
  year: number | null;
  category: string | null;
  area: string | null;
  director: string | null;
  actors: string | null;
  latestEp: number | null;
  totalEps: number | null;
  doubanId: string | null;
  fields: {
    title: MergeFieldOrigin;
    year: MergeFieldOrigin;
    category: MergeFieldOrigin;
    area: MergeFieldOrigin;
    director: MergeFieldOrigin;
    actors: MergeFieldOrigin;
    latestEp: MergeFieldOrigin;
    doubanId: MergeFieldOrigin;
  };
}

/** 待确认合并：新采集的影片和已有影片疑似同一部 */
export interface MergeCandidateItem {
  id: number;
  /** 0–1，综合片名、年份、导演主演 */
  score: number;
  reasons: string[];
  /** 是否属于高置信安全项（可纳入一键全选批量合并） */
  safe: boolean;
  /** 不建议自动批量合并的冲突/风险提示 */
  cautionReasons: string[];
  /** 是否已因规则升级/硬冲突/同源重合而失效，可通过扫描清理 */
  stale?: boolean;
  /** 以已有条目（target）为主的智能互补融合预览 */
  preview: MergePreview;
  /** 以新采集条目（video）为主的智能互补融合预览 */
  previewKeepVideo: MergePreview;
  createdAt: string;
  /** 新出现的影片（合并时被并入 target） */
  video: MergeSide;
  target: MergeSide;
}

export interface MergeScanResult {
  scanned: number;
  found: number;
  cleaned: number;
  autoMerged: number;
}

export interface MergeSettings {
  /** 后台定时扫描及采集后是否自动智能合并所有安全项（可批量项） */
  autoMergeSafe: boolean;
}

export interface MergeBatchResult {
  ok: true;
  merged: number;
  rejected: number;
  skipped: number;
  failed: { id: number; error: string }[];
  pending: number;
}

export interface MergeSide {
  id: number;
  title: string;
  year: number | null;
  area: string | null;
  category: string | null;
  director: string | null;
  actors: string | null;
  latestEp: number | null;
  totalEps: number | null;
  doubanId: string | null;
  sources: string[];
  poster: string | null;
  description: string | null;
  remarks: string | null;
  isFinished: boolean;
  rating: number | null;
  tmdb: { id: number; type: 'tv' | 'movie' | null; title: string | null } | null;
}

export interface MergeCandidateList {
  items: MergeCandidateItem[];
  pending: number;
  autoMergeSafe: boolean;
}

// ---------------------------------------------------------------- 更新日历

export interface CalendarEntry {
  video: VideoCard;
  /** updated：本站已采集到；aired：TMDB 播出日；expected：按以往更新规律推测 */
  kind: 'updated' | 'aired' | 'expected';
  ep: number | null;
  /** 已更新时的时间（HH:MM） */
  time: string | null;
  following: boolean;
}

export interface CalendarDay {
  /** YYYY-MM-DD */
  date: string;
  /** 1–7，周一为 1 */
  weekday: number;
  today: boolean;
  entries: CalendarEntry[];
}

export interface CalendarWeek {
  scope: 'following' | 'all';
  /** 0 = 本周，-1 = 上周 */
  offset: number;
  days: CalendarDay[];
}

// ---------------------------------------------------------------- 系统与备份

export interface BackupFile {
  name: string;
  size: number;
  createdAt: string;
}

export interface SystemInfo {
  db: 'pglite' | 'postgres';
  backups: { dir: string; keep: number; hour: number; files: BackupFile[]; available: boolean; note: string | null };
  tmdb: {
    configured: boolean;
    apiBase: string;
    language: string;
    counts: { matched: number; none: number; pending: number };
    lastError: string | null;
  };
  images: { enabled: boolean; dir: string; files: number; bytes: number; maxMb: number; webp: boolean };
  smtp: SmtpInfo;
  offsite: OffsiteInfo;
  tasks: AdminTask[];
}

/** 异地备份（M8） */
export type OffsiteKind = 'none' | 's3' | 'webdav';

export interface OffsiteInfo {
  kind: OffsiteKind;
  s3: { endpoint: string; region: string; bucket: string; prefix: string; accessKey: string; pathStyle: boolean; hasSecret: boolean };
  webdav: { url: string; user: string; hasPassword: boolean };
  keep: number;
  lastUploadAt: string | null;
  lastFile: string | null;
  lastError: string | null;
  /** 上次上传后远端的备份份数 */
  remoteCount: number | null;
  /** 上传前用口令加密（M9） */
  encrypt: boolean;
  hasPassphrase: boolean;
  uploading: boolean;
  /** 远端还不是用当前口令加密的备份份数（含未加密、还没确认过的）（M10） */
  staleCount: number;
  rekeying: boolean;
  lastRekey: { at: string; message: string; ok: boolean } | null;
}

export interface OffsiteInput {
  kind: OffsiteKind;
  keep: number;
  /** secretKey 不传表示不改 */
  s3?: { endpoint: string; region: string; bucket: string; prefix: string; accessKey: string; secretKey?: string; pathStyle: boolean };
  /** password 不传表示不改 */
  webdav?: { url: string; user: string; password?: string };
  /** 不传表示不改 */
  encrypt?: boolean;
  /** 加密口令：不传表示不改，空串清除 */
  passphrase?: string;
}

export type SmtpSecurity = 'tls' | 'starttls' | 'none';

export interface SmtpInfo {
  configured: boolean;
  host: string;
  port: number;
  security: SmtpSecurity;
  user: string;
  /** 是否保存了密码（不返回密码本身） */
  hasPassword: boolean;
  from: string;
  lastError: string | null;
}

// ---------------------------------------------------------------- 健康检测

/** 熔断器：closed 正常；open 熔断冷却中；half_open 冷却结束，等待一次探测 */
export type BreakerState = 'closed' | 'open' | 'half_open';
/** healthy ≥70 分；degraded 40–70；down <40 或熔断中；unknown 还没有检测数据 */
export type HealthStatus = 'healthy' | 'degraded' | 'down' | 'unknown';

export interface HealthParts {
  /** 近 24 小时接口层 + 播放层检测的成功率 */
  availability: number;
  /** ts 下载速度归一化 */
  speed: number;
  /** 接口响应时间归一化 */
  latency: number;
  /** 最新数据的新鲜度 */
  freshness: number;
  /** 近 24 小时用户播放失败率 */
  userFail: number;
}

export interface SourceHealth {
  status: HealthStatus;
  score: number | null;
  parts: HealthParts | null;
  breaker: BreakerState;
  consecutiveFails: number;
  /** 连续熔断次数，决定冷却时长（10 → 20 → 40 分钟…，最长 6 小时） */
  openCount: number;
  openUntil: string | null;
  apiLatencyMs: number | null;
  /** 接口里最新一条数据的更新时间 */
  latestDataAt: string | null;
  /** 超过 48 小时没有新数据 */
  stale: boolean;
  lastCheckAt: string | null;
}

export type HealthLayer = 'api' | 'play' | 'breaker';

export interface HealthCheckRow {
  id: number;
  layer: HealthLayer;
  ok: boolean;
  latencyMs: number | null;
  speedKBps: number | null;
  detail: string;
  checkedAt: string;
}

export interface SourceHealthDetail {
  health: SourceHealth;
  layers: {
    api: HealthCheckRow | null;
    play: { ok: number; total: number; avgSpeedKBps: number | null; at: string | null; detail: string | null };
    user: { fails10m: number; fails24h: number; oks24h: number; demotedLines: number };
  };
  log: HealthCheckRow[];
}

export interface PlayReportInput {
  lineId: number;
  episodeId?: number;
  kind: 'ok' | 'fail' | 'stall';
  reason?: string;
}

export interface AdminTask {
  name: string;
  label: string;
  intervalMin: number;
  running: boolean;
  lastRunAt: string | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: string | null;
}

export interface AdminDashboard {
  kpis: {
    videos: number;
    updatedToday: number;
    sourcesUsable: number;
    sourcesTotal: number;
    sourcesOpen: number;
    playFailRate24h: number | null;
    playReports24h: number;
    adGroupsToday: number;
    /** 今天去掉的广告段里，指纹库命中的占比 */
    fingerprintShareToday: number | null;
  };
  /** 每个源近 24 小时的可用性，按小时分格（最旧在前） */
  uptime: { sourceId: number; name: string; pct: number | null; cells: ('ok' | 'warn' | 'bad' | 'none')[] }[];
  runs: CollectRun[];
  todos: {
    kind: 'breaker' | 'stale' | 'categories' | 'degraded' | 'merge' | 'task' | 'backup';
    text: string;
    sub: string;
    href: string;
    /** 和采集源有关的事项（熔断、降级、停更、分类）：对应的源，后台可以直接在这一行上探测 */
    sourceId?: number;
    /** 任务失败：任务名，后台可以直接在这一行上重试 */
    task?: string;
  }[];
  tasks: AdminTask[];
  schedulerOn: boolean;
  /** 待确认合并的条数（后台侧边栏的角标） */
  pendingMerges: number;
}

// ---------------------------------------------------------------- M4 追剧与通知

export type NotifyKind = 'episode' | 'finished' | 'online' | 'line' | 'system' | 'test';

export interface NotificationItem {
  id: number;
  kind: NotifyKind;
  title: string;
  body: string;
  /** 站内跳转地址，如 /play/12?ep=n18 */
  href: string | null;
  videoId: number | null;
  poster: string | null;
  createdAt: string;
  readAt: string | null;
  /** 外部推送状态：pending 等待（免打扰 / 每日汇总）、sent 已推送、skipped 没有可用渠道 */
  push: 'pending' | 'sent' | 'skipped';
  /** 推送成功的渠道名称 */
  deliveredVia: string[];
}

export interface NotificationList {
  items: NotificationItem[];
  unread: number;
}

export type PushChannelKind = 'webpush' | 'telegram' | 'bark' | 'webhook' | 'email';

export interface PushChannelInfo {
  id: number;
  kind: PushChannelKind;
  /** 设备名 / 备注 */
  name: string;
  enabled: boolean;
  /** 脱敏后的配置摘要，如 api.day.app/•••• */
  summary: string;
  lastOkAt: string | null;
  lastError: string | null;
  createdAt: string;
  /** 邮件渠道输入验证码后才会推送（M8）；其他渠道总是 true */
  verified: boolean;
}

export interface NotifyPrefs {
  /** realtime：确认可播后推送；digest：每天 digestTime 推一条汇总 */
  mode: 'realtime' | 'digest';
  digestTime: string;
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  /** 追的剧完结时提醒 */
  finishedAlert: boolean;
  /** 预约的关键词被收录时提醒 */
  onlineAlert: boolean;
  /** 采集源熔断 / 恢复时提醒 */
  lineAlert: boolean;
  /** 定时任务（采集、备份等）失败和恢复时提醒 */
  systemAlert: boolean;
}

export interface PushSetup {
  prefs: NotifyPrefs;
  channels: PushChannelInfo[];
  telegram: { configured: boolean; botUsername: string | null };
  webpush: { publicKey: string };
  /** 站长是否配置了 SMTP（配置后才能添加邮件渠道） */
  email: { configured: boolean };
  /** 免打扰和每日汇总按这个时区计算 */
  timezone: string;
  /** 推送消息里的链接前缀（PUBLIC_URL）；未设置时外部推送不带链接 */
  publicUrl: string | null;
}

export interface FollowItem {
  video: VideoCard;
  notify: boolean;
  /** new：有没看的新集；caught：已追平；finished：已完结但没看完 */
  group: 'new' | 'caught' | 'finished';
  /** 已看完的集数 */
  seenEp: number;
  /** 没看的新集数 */
  newEps: number;
  /** 上次看这部剧以后新更新的集数（追剧页标“新”） */
  freshEps: number;
  history: { epKey: string; epLabel: string } | null;
  /** 主按钮：继续 / 下一集 / 开始看；追平时为空 */
  cta: { label: string; epKey: string | null } | null;
  followedAt: string;
}

export interface KeywordSub {
  id: number;
  keyword: string;
  createdAt: string;
  matched: { id: number; title: string; at: string } | null;
}

export interface FollowingData {
  items: FollowItem[];
  keywords: KeywordSub[];
}

// ---------------------------------------------------------------- M6 多用户

export type UserRole = 'admin' | 'user';

/** 当前登录的用户 */
export interface SessionUser {
  key: string;
  username: string;
  displayName: string;
  role: UserRole;
  /** 站长（第一个账号，不能被停用或删除） */
  owner: boolean;
  /** 生效的时区（没设置时是服务器时区） */
  timezone: string;
  /** 是否自己设置过时区 */
  timezoneSet: boolean;
  /** 是否设置了密码（免密码模式下的站长为 false） */
  hasPassword: boolean;
  /** 隐藏的分类（slug）：首页、搜索、全站日历不显示 */
  hiddenCategories: string[];
  /** 开启了两步验证（M10） */
  twoFactor: boolean;
}

/** 登录 / 找回密码的结果：twoFactor 为 true 时还要输入验证码（M10） */
export interface LoginResult {
  ok: true;
  twoFactor?: boolean;
}

/** 两步验证第二步的结果 */
export interface TwoFactorLoginResult {
  ok: true;
  /** 用的是恢复码 */
  usedRecovery: boolean;
  /** 剩余恢复码数量 */
  recoveryLeft: number;
}

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryLeft: number;
}

export interface TwoFactorSetup {
  /** Base32 密钥，扫不了码时手动输入 */
  secret: string;
  /** otpauth:// 地址，生成二维码用 */
  uri: string;
}

/** 登录设备（M10） */
export interface SessionItem {
  id: string;
  /** 例如“Chrome · Windows” */
  device: string;
  ip: string;
  createdAt: string;
  lastSeenAt: string;
  /** 就是当前这台设备 */
  current: boolean;
}

export interface AuthMe {
  authenticated: boolean;
  /** false：免密码模式，所有访问者都是站长 */
  authRequired: boolean;
  user: SessionUser | null;
  /** 可以用邮箱验证码找回密码（登录模式且配置了 SMTP，M8） */
  recovery: boolean;
  /** 站点是否开放新用户自主注册（登录模式且管理员开启注册开关） */
  registrationOpen: boolean;
}

export interface InviteCheck {
  valid: boolean;
  reason: string | null;
  role: UserRole | null;
}

export interface UserAdminItem {
  key: string;
  username: string;
  displayName: string;
  role: UserRole;
  owner: boolean;
  disabled: boolean;
  hasPassword: boolean;
  timezone: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  /** 邀请人的显示名 */
  invitedBy: string | null;
  follows: number;
  history: number;
  channels: number;
  /** 最近 30 天观看时长（秒） */
  watch30: number;
  /** 开启了两步验证（M10） */
  twoFactor: boolean;
  /** 登录中的设备数（M10） */
  sessions: number;
}

export interface InviteItem {
  id: number;
  code: string;
  note: string;
  role: UserRole;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
  createdBy: string | null;
  revoked: boolean;
  /** active / used（次数用完）/ expired / revoked */
  state: 'active' | 'used' | 'expired' | 'revoked';
  /** 注册了哪些账号 */
  users: string[];
}

export interface UsersOverview {
  authRequired: boolean;
  /** SITE_PASSWORD 是否设置（站长没设密码时用它登录） */
  sitePassword: boolean;
  /** 站点是否开放新用户注册（持久化开关当前值） */
  registrationOpen: boolean;
  users: UserAdminItem[];
  invites: InviteItem[];
}

// ---------------------------------------------------------------- M7 收藏与观看统计

export interface FavoriteItem {
  video: VideoCard;
  addedAt: string;
  /** 看到哪了；没看过为 null */
  history: { epLabel: string; positionSec: number; durationSec: number; updatedAt: string } | null;
  following: boolean;
  /** 所在分组（M8）；未分组为 null */
  folderId: number | null;
  /** 备注（M8） */
  note: string;
}

export interface FavoriteFolder {
  id: number;
  name: string;
  count: number;
}

export interface FavoritesData {
  items: FavoriteItem[];
  folders: FavoriteFolder[];
}

/** 统计范围（天）；0 表示全部 */
export type StatsRange = 7 | 30 | 90 | 365 | 0;

export interface WatchStatsTop {
  video: VideoCard;
  seconds: number;
  /** 看过的不同集数 */
  episodes: number;
  lastDay: string;
}

export interface WatchStats {
  range: StatsRange;
  timezone: string;
  /** 用户时区的今天，YYYY-MM-DD */
  today: string;
  /** 第一条记录的日期；没有记录为 null */
  since: string | null;
  totals: {
    seconds: number;
    videos: number;
    episodes: number;
    /** 看完（播放到 90% 以上）的集数 */
    completed: number;
    /** 看了至少 1 分钟的天数 */
    activeDays: number;
  };
  /** 连续观看天数（全部记录） */
  streak: { current: number; longest: number };
  /** 每天的观看时长：范围内逐日补零；“全部”时为最近 365 天 */
  daily: { date: string; seconds: number }[];
  top: WatchStatsTop[];
  categories: { slug: string | null; name: string; seconds: number }[];
  /** 周一到周日的观看时长 */
  weekdays: number[];
}

/** 年度回顾（M8） */
export interface YearReview {
  year: number;
  /** 有观看统计的年份，新到旧 */
  years: number[];
  timezone: string;
  totals: { seconds: number; videos: number; episodes: number; completed: number; activeDays: number };
  /** 这一年里最长连续观看天数 */
  longestStreak: number;
  /** 1–12 月的观看秒数 */
  monthly: number[];
  busiestDay: { date: string; seconds: number } | null;
  /** 看得最多的月份（1–12） */
  busiestMonth: number | null;
  top: WatchStatsTop[];
  categories: { slug: string | null; name: string; seconds: number }[];
  /** 这一年第一次看的剧 */
  firstWatch: { date: string; video: VideoCard } | null;
  /** 这一年开始看的新剧（以前没看过） */
  newShows: number;
}
