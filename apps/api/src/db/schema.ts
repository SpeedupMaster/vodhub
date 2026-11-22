import { sql } from 'drizzle-orm';
import {
  boolean,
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
  /** 权重越高越优先播放（M3 起与健康分共同决定） */
  weight: integer('weight').notNull().default(50),
  headers: jsonb('headers').$type<Record<string, string>>().notNull().default({}),
  /** 采集时每页之间的间隔，避免打爆资源站 */
  requestIntervalMs: integer('request_interval_ms').notNull().default(500),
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
    createdAt: createdAt(),
    /** 内容更新时间：出现新集时才会变 */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('videos_category_updated_idx').on(t.categoryId, t.updatedAt.desc()),
    index('videos_title_norm_idx').on(t.titleNorm),
    index('videos_title_norm_trgm_idx').using('gin', sql`${t.titleNorm} gin_trgm_ops`),
    index('videos_title_pinyin_trgm_idx').using('gin', sql`${t.titlePinyin} gin_trgm_ops`),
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
  (t) => [index('episodes_line_sort_idx').on(t.lineId, t.sort)],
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
