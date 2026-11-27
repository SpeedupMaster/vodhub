import { sql } from 'drizzle-orm';
import type { BreakerState, FingerprintStatus, HealthLayer, HealthParts, HealthStatus, NotifyKind, NotifyPrefs, PushChannelKind, SpeedBook, UserRole } from '@vodhub/shared';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** 本站分类（电视剧 / 电影 / 综艺 / 动漫），各采集源的分类绑定到这里 */
export const categories = pgTable('categories', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  sort: integer('sort').notNull().default(0),
});

export const sources = pgTable('sources', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  apiUrl: text('api_url').notNull(),
  format: text('format').$type<'json' | 'xml'>().notNull().default('json'),
  enabled: boolean('enabled').notNull().default(true),
  /** 权重越高越优先播放；实际排序 = 权重 × 健康分 */
  weight: integer('weight').notNull().default(50),
  headers: jsonb('headers').$type<Record<string, string>>().notNull().default({}),
  /** 采集时每页之间的间隔，避免打爆资源站 */
  requestIntervalMs: integer('request_interval_ms').notNull().default(500),
  /** 备用接口地址（资源站经常换域名）：主地址失败时依次尝试 */
  backupUrls: text('backup_urls').array().notNull().default(sql`'{}'::text[]`),
  /** 是否对这个源的 m3u8 做去广告处理 */
  adFilter: boolean('ad_filter').notNull().default(true),
  /** 全量采集断点：下次从这一页继续；为空表示没有未完成的全量采集 */
  fullCursorPage: integer('full_cursor_page'),
  lastCollectedAt: timestamp('last_collected_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const sourceCategories = pgTable(
  'source_categories',
  {
    id: serial('id').primaryKey(),
    sourceId: integer('source_id').notNull().references(() => sources.id, { onDelete: 'cascade' }),
    remoteTypeId: integer('remote_type_id').notNull(),
    remoteName: text('remote_name').notNull(),
    remoteParentId: integer('remote_parent_id'),
    /** 为空表示不采集这个分类 */
    categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
  },
  (t) => [uniqueIndex('source_categories_source_remote_uq').on(t.sourceId, t.remoteTypeId)],
);

/** 规范化后的“一部剧”，前台只展示这个；多个源的同一部剧合并到这里 */
export const videos = pgTable(
  'videos',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    titleNorm: text('title_norm').notNull(),
    titlePinyin: text('title_pinyin').notNull().default(''),
    titleInitials: text('title_initials').notNull().default(''),
    aliases: text('aliases').array().notNull().default(sql`'{}'::text[]`),
    year: integer('year'),
    area: text('area'),
    lang: text('lang'),
    categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
    genres: text('genres'),
    director: text('director'),
    actors: text('actors'),
    description: text('description'),
    poster: text('poster'),
    remarks: text('remarks'),
    isFinished: boolean('is_finished').notNull().default(false),
    totalEps: integer('total_eps'),
    latestEp: integer('latest_ep'),
    doubanId: text('douban_id'),
    // ---- TMDB 补全（M5）；tmdbStatus 为空表示还没尝试匹配
    tmdbStatus: text('tmdb_status').$type<'matched' | 'manual' | 'none'>(),
    tmdbId: integer('tmdb_id'),
    tmdbType: text('tmdb_type').$type<'tv' | 'movie'>(),
    tmdbSeason: integer('tmdb_season'),
    tmdbTitle: text('tmdb_title'),
    tmdbSyncedAt: timestamp('tmdb_synced_at', { withTimezone: true }),
    rating: real('rating'),
    tmdbPoster: text('tmdb_poster'),
    backdrop: text('backdrop'),
    tmdbOverview: text('tmdb_overview'),
    tmdbCast: text('tmdb_cast'),
    /** 当前季每集的播出日期 */
    airDates: jsonb('air_dates').$type<{ ep: number; date: string }[]>(),
    createdAt: createdAt(),
    /** 内容更新时间：出现新集时才会变 */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('videos_category_updated_idx').on(t.categoryId, t.updatedAt.desc()),
    index('videos_title_norm_idx').on(t.titleNorm),
    index('videos_title_norm_trgm_idx').using('gin', sql`${t.titleNorm} gin_trgm_ops`),
    index('videos_title_pinyin_trgm_idx').using('gin', sql`${t.titlePinyin} gin_trgm_ops`),
    index('videos_douban_id_idx').on(t.doubanId).where(sql`${t.doubanId} is not null`),
    index('videos_aliases_gin_idx').using('gin', t.aliases),
    index('videos_actors_trgm_idx').using('gin', sql`${t.actors} gin_trgm_ops`),
    index('videos_genres_trgm_idx').using('gin', sql`${t.genres} gin_trgm_ops`),
    index('videos_director_trgm_idx').using('gin', sql`${t.director} gin_trgm_ops`),
  ],
);

/** 某个采集源里的某一条影片，挂在 videos 下面 */
export const videoSources = pgTable(
  'video_sources',
  {
    id: serial('id').primaryKey(),
    videoId: integer('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
    sourceId: integer('source_id').notNull().references(() => sources.id, { onDelete: 'cascade' }),
    remoteVodId: text('remote_vod_id').notNull(),
    remoteTitle: text('remote_title').notNull(),
    remoteTypeId: integer('remote_type_id'),
    remoteUpdatedAt: timestamp('remote_updated_at', { withTimezone: true }),
    remarks: text('remarks'),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('video_sources_source_remote_uq').on(t.sourceId, t.remoteVodId),
    index('video_sources_video_idx').on(t.videoId),
    index('video_sources_source_type_idx').on(t.sourceId, t.remoteTypeId),
  ],
);

export const playLines = pgTable(
  'play_lines',
  {
    id: serial('id').primaryKey(),
    videoSourceId: integer('video_source_id').notNull().references(() => videoSources.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [uniqueIndex('play_lines_vs_name_uq').on(t.videoSourceId, t.name)],
);

export const episodes = pgTable(
  'episodes',
  {
    id: serial('id').primaryKey(),
    lineId: integer('line_id').notNull().references(() => playLines.id, { onDelete: 'cascade' }),
    sort: integer('sort').notNull(),
    label: text('label').notNull(),
    epNo: integer('ep_no'),
    url: text('url').notNull(),
  },
  (t) => [uniqueIndex('episodes_line_sort_uq').on(t.lineId, t.sort)],
);

/** M1 只有一个用户（owner）；多用户在后续里程碑加 users 表后沿用 user_key */
export const watchHistory = pgTable(
  'watch_history',
  {
    userKey: text('user_key').notNull(),
    videoId: integer('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
    epKey: text('ep_key').notNull(),
    epLabel: text('ep_label').notNull(),
    lineId: integer('line_id'),
    positionSec: real('position_sec').notNull().default(0),
    durationSec: real('duration_sec').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userKey, t.videoId] }), index('watch_history_user_updated_idx').on(t.userKey, t.updatedAt.desc())],
);

export const collectRuns = pgTable(
  'collect_runs',
  {
    id: serial('id').primaryKey(),
    sourceId: integer('source_id').notNull().references(() => sources.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<'full' | 'incremental'>().notNull(),
    status: text('status').$type<'running' | 'ok' | 'error'>().notNull().default('running'),
    pages: integer('pages').notNull().default(0),
    added: integer('added').notNull().default(0),
    updated: integer('updated').notNull().default(0),
    unchanged: integer('unchanged').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('collect_runs_started_idx').on(t.startedAt.desc())],
);

/** 自定义去广告规则（R7）；sourceId 为空表示全局 */
export const adRules = pgTable('ad_rules', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').$type<'host' | 'path' | 'regex'>().notNull(),
  pattern: text('pattern').notNull(),
  points: integer('points').notNull().default(100),
  sourceId: integer('source_id').references(() => sources.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: createdAt(),
});

/** 去广告规则每日命中次数；rule 为 R1–R5 或 C<自定义规则 id> */
export const adRuleHits = pgTable(
  'ad_rule_hits',
  {
    day: text('day').notNull(),
    rule: text('rule').notNull(),
    hits: integer('hits').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.rule] })],
);

/** 站点设置（键值） */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 每部剧的个人设置：跳过片头片尾（整部剧所有集通用） */
export const videoPrefs = pgTable(
  'video_prefs',
  {
    userKey: text('user_key').notNull(),
    videoId: integer('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
    introSec: real('intro_sec'),
    outroSec: real('outro_sec'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userKey, t.videoId] })],
);

/** 采集源的健康状态与熔断器（每个源一行） */
export const sourceHealth = pgTable('source_health', {
  sourceId: integer('source_id')
    .primaryKey()
    .references(() => sources.id, { onDelete: 'cascade' }),
  breaker: text('breaker').$type<BreakerState>().notNull().default('closed'),
  consecutiveFails: integer('consecutive_fails').notNull().default(0),
  openCount: integer('open_count').notNull().default(0),
  openUntil: timestamp('open_until', { withTimezone: true }),
  status: text('status').$type<HealthStatus>().notNull().default('unknown'),
  score: integer('score'),
  parts: jsonb('parts').$type<HealthParts>(),
  apiLatencyMs: integer('api_latency_ms'),
  latestDataAt: timestamp('latest_data_at', { withTimezone: true }),
  lastCheckAt: timestamp('last_check_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 检测记录：接口层、播放层，以及熔断状态变化（layer = breaker） */
export const healthChecks = pgTable(
  'health_checks',
  {
    id: serial('id').primaryKey(),
    sourceId: integer('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    layer: text('layer').$type<HealthLayer>().notNull(),
    ok: boolean('ok').notNull(),
    latencyMs: integer('latency_ms'),
    speedKBps: integer('speed_kbps'),
    detail: text('detail').notNull().default(''),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('health_checks_source_time_idx').on(t.sourceId, t.checkedAt.desc()), index('health_checks_time_idx').on(t.checkedAt)],
);

/** 用户层：播放器上报的播放成功 / 失败 / 卡顿。lineId 不加外键，重新采集替换线路后记录仍保留 */
export const playReports = pgTable(
  'play_reports',
  {
    id: serial('id').primaryKey(),
    sourceId: integer('source_id')
      .notNull()
      .references(() => sources.id, { onDelete: 'cascade' }),
    lineId: integer('line_id').notNull(),
    episodeId: integer('episode_id'),
    userKey: text('user_key').notNull(),
    kind: text('kind').$type<'ok' | 'fail' | 'stall'>().notNull(),
    reason: text('reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('play_reports_line_time_idx').on(t.lineId, t.createdAt),
    index('play_reports_source_time_idx').on(t.sourceId, t.createdAt),
    index('play_reports_time_idx').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------- M4 追剧与通知

/**
 * 追剧：lastNotifiedEp 是已经提醒过的最新集数；
 * seenLatestEp 是用户上次看这部剧时它更新到第几集，之后多出来的集在追剧页标成“新”
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    notify: boolean('notify').notNull().default(true),
    lastNotifiedEp: integer('last_notified_ep'),
    seenLatestEp: integer('seen_latest_ep'),
    finishedNotified: boolean('finished_notified').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('subscriptions_user_video_idx').on(t.userKey, t.videoId), index('subscriptions_video_idx').on(t.videoId)],
);

/** 预约追剧：还没收录的剧按关键词订阅，收录后提醒并自动追剧 */
export const keywordSubs = pgTable(
  'keyword_subs',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    keyword: text('keyword').notNull(),
    keywordNorm: text('keyword_norm').notNull(),
    matchedVideoId: integer('matched_video_id').references(() => videos.id, { onDelete: 'set null' }),
    matchedAt: timestamp('matched_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('keyword_subs_user_kw_idx').on(t.userKey, t.keywordNorm)],
);

/** 站内信；push 记录外部推送状态 */
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    kind: text('kind').$type<NotifyKind>().notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    href: text('href'),
    videoId: integer('video_id').references(() => videos.id, { onDelete: 'set null' }),
    push: text('push').$type<'pending' | 'sent' | 'skipped'>().notNull().default('pending'),
    deliveredVia: text('delivered_via').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [index('notifications_user_time_idx').on(t.userKey, t.createdAt.desc()), index('notifications_push_idx').on(t.push)],
);

/** 推送渠道；config 加密存储 */
export const pushChannels = pgTable(
  'push_channels',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    kind: text('kind').$type<PushChannelKind>().notNull(),
    name: text('name').notNull().default(''),
    configEnc: text('config_enc').notNull(),
    /** 用于去重的配置指纹（如 web push endpoint 的哈希） */
    fingerprint: text('fingerprint').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    lastOkAt: timestamp('last_ok_at', { withTimezone: true }),
    lastError: text('last_error'),
    /** 邮件渠道要输入验证码后才会推送（M8）；其他渠道创建时即视为已验证 */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('push_channels_user_fp_idx').on(t.userKey, t.fingerprint)],
);

/** 每个用户的推送规则 */
export const notifyPrefs = pgTable('notify_prefs', {
  userKey: text('user_key').primaryKey(),
  prefs: jsonb('prefs').$type<NotifyPrefs>().notNull(),
  lastDigestAt: timestamp('last_digest_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- M5 打磨

/** 广告指纹库（R6）：key 是分片的域名 + 路径 */
export const adFingerprints = pgTable(
  'ad_fingerprints',
  {
    key: text('key').primaryKey(),
    sampleUrl: text('sample_url').notNull(),
    status: text('status').$type<FingerprintStatus>().notNull().default('candidate'),
    videoCount: integer('video_count').notNull().default(0),
    seenCount: integer('seen_count').notNull().default(0),
    durationSec: real('duration_sec'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ad_fingerprints_status_idx').on(t.status, t.videoCount.desc())],
);

/** 指纹出现在哪些影片里（用来数“不同影片数”） */
export const adFingerprintVideos = pgTable(
  'ad_fingerprint_videos',
  {
    key: text('key')
      .notNull()
      .references(() => adFingerprints.key, { onDelete: 'cascade' }),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.key, t.videoId] }), index('ad_fingerprint_videos_video_idx').on(t.videoId)],
);

/** 待确认合并：videoId 是新出现的影片，targetId 是疑似同一部的已有影片 */
export const mergeCandidates = pgTable(
  'merge_candidates',
  {
    id: serial('id').primaryKey(),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    targetId: integer('target_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    score: real('score').notNull(),
    reasons: text('reasons').array().notNull().default(sql`'{}'::text[]`),
    status: text('status').$type<'pending' | 'merged' | 'rejected'>().notNull().default('pending'),
    createdAt: createdAt(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('merge_candidates_pair_uq').on(t.videoId, t.targetId), index('merge_candidates_status_idx').on(t.status)],
);

/** 最新集数变化记录（更新日历用） */
export const episodeUpdates = pgTable(
  'episode_updates',
  {
    id: serial('id').primaryKey(),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    fromEp: integer('from_ep'),
    toEp: integer('to_ep').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('episode_updates_video_at_idx').on(t.videoId, t.at), index('episode_updates_at_idx').on(t.at)],
);

// ---------------------------------------------------------------- M6 多用户

/**
 * 账号。key 就是其他表里的 user_key：第一个账号（站长）固定为 owner，兼容 M1–M5 的数据；
 * 邀请注册的账号是 u_ + 随机串。
 */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  /** 登录名，小写保存 */
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull().default(''),
  /** scrypt 哈希；为空表示没设密码（站长用 SITE_PASSWORD 登录或免密码模式） */
  passwordHash: text('password_hash'),
  role: text('role').$type<UserRole>().notNull().default('user'),
  disabled: boolean('disabled').notNull().default(false),
  /** IANA 时区名，为空时用服务器时区 */
  timezone: text('timezone'),
  /** 隐藏的分类 slug：首页、搜索、全站日历不显示（M7） */
  hiddenCategories: text('hidden_categories').array().notNull().default(sql`'{}'::text[]`),
  /** 改密码、停用、“退出所有设备”时加一，旧的登录 cookie 随之失效 */
  sessionVersion: integer('session_version').notNull().default(1),
  inviteId: integer('invite_id'),
  invitedBy: text('invited_by'),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  // ---- 两步验证（M10）：密钥用 COOKIE_SECRET 派生的密钥加密保存
  /** 已启用的 TOTP 密钥（加密） */
  totpSecret: text('totp_secret'),
  /** 正在设置、还没确认的密钥（加密） */
  totpPending: text('totp_pending'),
  totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
  /** 最近一次用过的时间步，同一个验证码不能用两次 */
  totpLastStep: integer('totp_last_step'),
  /** 恢复码的 SHA-256，用掉一个删一个 */
  recoveryCodes: text('recovery_codes').array().notNull().default(sql`'{}'::text[]`),
  createdAt: createdAt(),
});

/**
 * 登录设备（M10）：每次登录一行，cookie 里带着它的 id。
 * 删掉这一行，这台设备就退出登录；version 跟着账号的 sessionVersion，旧版本的行等清理时删掉。
 */
export const userSessions = pgTable(
  'user_sessions',
  {
    id: text('id').primaryKey(),
    userKey: text('user_key').notNull(),
    version: integer('version').notNull(),
    userAgent: text('user_agent').notNull().default(''),
    ip: text('ip').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('user_sessions_user_idx').on(t.userKey)],
);

/** 邀请码 */
export const invites = pgTable('invites', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  note: text('note').notNull().default(''),
  role: text('role').$type<UserRole>().notNull().default('user'),
  maxUses: integer('max_uses').notNull().default(1),
  uses: integer('uses').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdBy: text('created_by'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- M7 收藏与观看统计

/** 收藏分组（M8） */
export const favoriteFolders = pgTable(
  'favorite_folders',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    name: text('name').notNull(),
    sort: integer('sort').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('favorite_folders_user_name_uq').on(t.userKey, t.name)],
);

export const favorites = pgTable(
  'favorites',
  {
    userKey: text('user_key').notNull(),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    /** 所在分组；为空表示未分组 */
    folderId: integer('folder_id').references(() => favoriteFolders.id, { onDelete: 'set null' }),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userKey, t.videoId] }), index('favorites_user_created_idx').on(t.userKey, t.createdAt.desc())],
);

/**
 * 观看统计：每人每天每部剧一行。播放进度上报时按“进度前进量”累加，
 * 拖动进度条不计（前进量不能超过两次上报的间隔 × 2 倍速）。day 按用户时区。
 */
export const watchDays = pgTable(
  'watch_days',
  {
    userKey: text('user_key').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    videoId: integer('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    seconds: real('seconds').notNull().default(0),
    /** 这一天看过的集（epKey） */
    episodes: text('episodes').array().notNull().default(sql`'{}'::text[]`),
    /** 这一天看完（进度越过 90%）的集数 */
    completed: integer('completed').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userKey, t.day, t.videoId] }), index('watch_days_user_day_idx').on(t.userKey, t.day)],
);

/**
 * 邮件验证码（M8）：verify = 验证邮件推送渠道，reset = 找回密码。
 * 只存哈希；每个验证码最多试 5 次，过期或用掉后删除。
 */
export const emailCodes = pgTable(
  'email_codes',
  {
    id: serial('id').primaryKey(),
    userKey: text('user_key').notNull(),
    purpose: text('purpose').$type<'verify' | 'reset'>().notNull(),
    channelId: integer('channel_id').references(() => pushChannels.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('email_codes_user_idx').on(t.userKey, t.purpose)],
);

/**
 * 线路测速记录的多设备同步（M11）：每个账号一行，只有打开同步的设备会上传。
 * book 的 key 是 “源 id:p|d”，只含速度和时间，不含地址。
 */
export const lineSpeeds = pgTable('line_speeds', {
  userKey: text('user_key').primaryKey(),
  book: jsonb('book').$type<SpeedBook>().notNull().default(sql`'{}'::jsonb`),
  /** 最近一次清除的时间；比它早的记录合并时丢掉 */
  clearedAt: timestamp('cleared_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
