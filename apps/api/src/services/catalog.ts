import {
  episodeKey,
  escapeLike,
  lineLabels,
  normalizeTitle,
  serverTimeZone,
  versionTags,
  zonedDate,
  zonedTimeToUtc,
  type Category,
  type FavoriteFolder,
  type FavoriteItem,
  type FavoritesData,
  type FollowItem,
  type HistoryEntry,
  type HomeData,
  type LineInfo,
  type Paged,
  type PlayInfo,
  type SkipPrefs,
  type UpNextItem,
  type VideoCard,
  type VideoDetail,
} from '@vodhub/shared';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { areaTokens } from '../collector/area.ts';
import type { Db } from '../db/client.ts';
import { AppError } from '../errors.ts';
import { categories, episodes, favoriteFolders, favorites, playLines, sources, subscriptions, videoPrefs, videoSources, videos, watchHistory } from '../db/schema.ts';
import { classify, seenFromHistory, type FollowService } from '../follow/service.ts';
import type { HealthService } from '../health/service.ts';
import type { HlsProxy } from '../hls/proxy.ts';
import type { SettingsService } from './settings.ts';
import type { StatsService } from './stats.ts';

/** 目录服务需要的用户信息 */
export interface UserLookup {
  /** 生效的时区（下一集播出日期按它算“今天”） */
  timezone(userKey: string): Promise<string>;
  /** 隐藏的分类 slug */
  hiddenCategories(userKey: string): Promise<string[]>;
}

/** 多地区的条目（“英国,美国”）拆开分别计数，按出现次数取前几个 */
export function topAreas(rows: { area: string | null; n: number }[], limit: number): string[] {
  const count = new Map<string, number>();
  for (const r of rows) for (const t of areaTokens(r.area)) count.set(t, (count.get(t) ?? 0) + r.n);
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([t]) => t);
}

export class FavoriteError extends AppError {}
const MAX_FOLDERS = 20;
const MAX_FOLDER_NAME = 20;
const MAX_NOTE = 200;

const NO_USERS: UserLookup = { timezone: async () => serverTimeZone(), hiddenCategories: async () => [] };

/** 排除隐藏分类的条件（没有分类的影片不受影响） */
export const notHidden = (hidden: string[]): SQL | undefined =>
  hidden.length
    ? sql`(${videos.categoryId} is null or ${videos.categoryId} not in (select id from ${categories} where slug in (${sql.join(
        hidden.map((h) => sql`${h}`),
        sql`, `,
      )})))`
    : undefined;

/**
 * 海报走本站图片代理（/api/img/poster/:id）：防盗链、失效时回退 TMDB 海报、缓存成 WebP。
 * v 参数是原图地址的短哈希，原图换了地址浏览器缓存自然失效。
 */
export const posterUrl = sql<string | null>`case when coalesce(${videos.poster}, ${videos.tmdbPoster}) is null then null
  else '/api/img/poster/' || ${videos.id} || '?v=' || substr(md5(coalesce(${videos.poster}, '') || '|' || coalesce(${videos.tmdbPoster}, '')), 1, 8) end`;

export const backdropUrl = sql<string | null>`case when ${videos.backdrop} is null then null
  else '/api/img/backdrop/' || ${videos.id} || '?v=' || substr(md5(${videos.backdrop}), 1, 8) end`;

export const cardColumns = {
  id: videos.id,
  title: videos.title,
  poster: posterUrl,
  year: videos.year,
  area: videos.area,
  remarks: videos.remarks,
  isFinished: videos.isFinished,
  latestEp: videos.latestEp,
  totalEps: videos.totalEps,
  categoryId: videos.categoryId,
  updatedAt: videos.updatedAt,
  rating: videos.rating,
};

const HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  quot: '"',
  apos: "'",
  '#39': "'",
  lt: '<',
  gt: '>',
  amp: '&',
};

/** 剥离资源站简介中的 HTML 标签与常见实体，返回干净纯文本；空串返回 null */
export function stripOverviewHtml(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:p|div|li|tr|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|quot|apos|#39|lt|gt|amp);/gi, (_, key: string) => HTML_ENTITIES[key.toLowerCase()] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

export type CardRow = Omit<VideoCard, 'updatedAt'> & { updatedAt: Date };

export const toCard = (r: CardRow): VideoCard => ({ ...r, updatedAt: r.updatedAt.toISOString() });

/** 下一集的播出日期（TMDB 排期里第一个今天及以后、且比当前更新集数大的）；tz 为用户时区 */
export function nextAir(
  airDates: { ep: number; date: string }[] | null,
  latestEp: number | null,
  finished: boolean,
  now = new Date(),
  tz: string = serverTimeZone(),
) {
  if (!airDates?.length || finished) return null;
  const today = zonedDate(now.getTime(), tz);
  const next = airDates.find((a) => a.date >= today && (latestEp == null || a.ep > latestEp));
  return next ? { date: next.date, ep: next.ep } : null;
}

const toHistory = (h: typeof watchHistory.$inferSelect): HistoryEntry => ({
  videoId: h.videoId,
  epKey: h.epKey,
  epLabel: h.epLabel,
  lineId: h.lineId,
  positionSec: h.positionSec,
  durationSec: h.durationSec,
  updatedAt: h.updatedAt.toISOString(),
});

/** 只展示至少有一个启用中采集源的影片 */
export const hasEnabledSource = sql`exists (select 1 from ${videoSources} vs join ${sources} s on s.id = vs.source_id where vs.video_id = ${videos.id} and s.enabled)`;

export class CatalogService {
  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly proxy: HlsProxy,
    private readonly health: HealthService,
    private readonly follows: FollowService,
    private readonly people: UserLookup = NO_USERS,
    /** 观看统计；为空时不记录 */
    private readonly stats: StatsService | null = null,
  ) {}

  private timezone(userKey: string) {
    return this.people.timezone(userKey);
  }

  async categories(): Promise<Category[]> {
    return this.db.select({ id: categories.id, slug: categories.slug, name: categories.name }).from(categories).orderBy(asc(categories.sort));
  }

  async list(q: {
    category?: string;
    year?: number;
    area?: string;
    status?: 'ongoing' | 'finished';
    sort?: 'updated' | 'year' | 'created';
    page: number;
    pageSize: number;
  }): Promise<Paged<VideoCard>> {
    const where: SQL[] = [hasEnabledSource];
    if (q.category) {
      const [cat] = await this.db.select().from(categories).where(eq(categories.slug, q.category));
      if (!cat) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      where.push(eq(videos.categoryId, cat.id));
    }
    if (q.year) where.push(eq(videos.year, q.year));
    // 地区存成“法国,日本”这样的逗号列表：按整个地区名匹配；旧链接里的“国产”之类也先换成标准名称
    const area = areaTokens(q.area)[0];
    if (area) where.push(sql`(',' || ${videos.area} || ',') like ${`%,${escapeLike(area)},%`}`);
    if (q.status) where.push(eq(videos.isFinished, q.status === 'finished'));

    const order =
      q.sort === 'year'
        ? [sql`${videos.year} desc nulls last`, desc(videos.updatedAt)]
        : q.sort === 'created'
          ? [desc(videos.createdAt)]
          : [desc(videos.updatedAt)];

    const cond = and(...where);
    const [items, [count]] = await Promise.all([
      this.db
        .select(cardColumns)
        .from(videos)
        .where(cond)
        .orderBy(...order)
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      this.db.select({ n: sql<number>`count(*)::int` }).from(videos).where(cond),
    ]);
    return { items: (items as CardRow[]).map(toCard), total: count?.n ?? 0, page: q.page, pageSize: q.pageSize };
  }

  /** 筛选项：该分类下出现过的年份和最常见的地区 */
  async filters(categorySlug?: string) {
    const where: SQL[] = [hasEnabledSource];
    if (categorySlug) where.push(sql`${videos.categoryId} = (select id from ${categories} where slug = ${categorySlug})`);
    const cond = and(...where);
    const [years, areas] = await Promise.all([
      this.db
        .selectDistinct({ year: videos.year })
        .from(videos)
        // 年份是资源站填的，偶尔有未来年份，筛选项里不列出来
        .where(and(cond, isNotNull(videos.year), sql`${videos.year} <= ${new Date().getFullYear()}`))
        .orderBy(desc(videos.year))
        .limit(30),
      this.db
        .select({ area: videos.area, n: sql<number>`count(*)::int` })
        .from(videos)
        .where(and(cond, isNotNull(videos.area)))
        .groupBy(videos.area),
    ]);
    return { years: years.map((y) => y.year!).filter(Boolean), areas: topAreas(areas, 12) };
  }

  /** 搜索：片名（规范化）、全拼、首字母前缀、别名、导演、演员 */
  async search(raw: string, page: number, pageSize: number, hidden: string[] = []): Promise<Paged<VideoCard>> {
    const q = raw.trim();
    if (!q) return { items: [], total: 0, page, pageSize };
    const norm = normalizeTitle(q);
    const latin = q.toLowerCase().replace(/[^a-z0-9]/g, '');
    const conds: SQL[] = [
      ilike(videos.director, `%${escapeLike(q)}%`),
      ilike(videos.actors, `%${escapeLike(q)}%`),
      sql`array_to_string(${videos.aliases}, ' ') ilike ${`%${escapeLike(q)}%`}`,
    ];
    if (norm) conds.push(ilike(videos.titleNorm, `%${escapeLike(norm)}%`));
    if (latin.length >= 2) {
      conds.push(ilike(videos.titleInitials, `${escapeLike(latin)}%`));
      conds.push(ilike(videos.titlePinyin, `%${escapeLike(latin)}%`));
    }
    const cond = and(hasEnabledSource, or(...conds), notHidden(hidden));
    const rank = sql`case
      when ${videos.titleNorm} = ${norm} then 0
      when ${videos.titleNorm} like ${`${escapeLike(norm)}%`} then 1
      when ${videos.titleInitials} = ${latin} then 1
      else 2 end`;
    const [items, [count]] = await Promise.all([
      this.db
        .select(cardColumns)
        .from(videos)
        .where(cond)
        .orderBy(rank, desc(videos.updatedAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ n: sql<number>`count(*)::int` }).from(videos).where(cond),
    ]);
    return { items: (items as CardRow[]).map(toCard), total: count?.n ?? 0, page, pageSize };
  }

  /** 这部剧所有启用中源的线路（按源权重排序）及选集 */
  private async lines(videoId: number, title: string) {
    const rows = await this.db
      .select({
        lineId: playLines.id,
        lineName: playLines.name,
        remoteTitle: videoSources.remoteTitle,
        sourceId: sources.id,
        sourceName: sources.name,
        weight: sources.weight,
        adFilter: sources.adFilter,
        lineSort: playLines.sort,
      })
      .from(playLines)
      .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .where(and(eq(videoSources.videoId, videoId), eq(sources.enabled, true)))
      .orderBy(desc(sources.weight), asc(sources.id), asc(videoSources.id), asc(playLines.sort));
    if (rows.length === 0) return [];
    const eps = await this.db
      .select()
      .from(episodes)
      .where(inArray(episodes.lineId, rows.map((r) => r.lineId)))
      .orderBy(asc(episodes.lineId), asc(episodes.sort));
    const byLine = new Map<number, (typeof eps)[number][]>();
    for (const e of eps) {
      const list = byLine.get(e.lineId) ?? [];
      list.push(e);
      byLine.set(e.lineId, list);
    }
    // 合并了多个版本（国语 / 泰语…）时用原始片名的差异区分，否则同一个源的几条线路名字一样
    const tags = versionTags(rows.map((r) => r.remoteTitle), title);
    const labels = lineLabels(rows.map((r, i) => ({ id: r.lineId, sourceName: r.sourceName, name: r.lineName, version: tags[i]! })));
    return rows.map((r, i) => ({ ...r, version: tags[i]!, label: labels.get(r.lineId)!, episodes: byLine.get(r.lineId) ?? [] }));
  }

  async detail(videoId: number, userKey: string): Promise<VideoDetail | null> {
    const [row] = await this.db.select({ v: videos, poster: posterUrl, backdrop: backdropUrl }).from(videos).where(eq(videos.id, videoId));
    if (!row) return null;
    const v = { ...row.v, poster: row.poster };
    const [cat] = v.categoryId ? await this.db.select().from(categories).where(eq(categories.id, v.categoryId)) : [];
    const lines = await this.lines(videoId, v.title);
    const [h] = await this.db
      .select()
      .from(watchHistory)
      .where(and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, videoId)));
    const lineInfos: LineInfo[] = lines.map((l) => ({
      id: l.lineId,
      name: l.lineName,
      sourceId: l.sourceId,
      sourceName: l.sourceName,
      version: l.version,
      label: l.label,
      episodes: l.episodes.map((e) => ({ key: episodeKey(e), label: e.label })),
    }));
    return {
      video: {
        ...toCard(v),
        aliases: v.aliases,
        lang: v.lang,
        genres: v.genres,
        director: v.director,
        actors: v.actors || v.tmdbCast,
        description: v.description || v.tmdbOverview,
        rating: v.rating,
        backdrop: row.backdrop,
        nextAir: nextAir(v.airDates, v.latestEp, v.isFinished, new Date(), await this.timezone(userKey)),
        category: cat ? { id: cat.id, slug: cat.slug, name: cat.name } : null,
      },
      lines: lineInfos,
      history: h ? toHistory(h) : null,
      follow: await this.follows.status(userKey, videoId),
      favorite: await this.isFavorite(userKey, videoId),
    };
  }

  /**
   * 播放候选：在每条线路里找“同一集”（按集号，其次按顺序），
   * 顺序见下方排序（指定线路 → 健康分层 → 上次线路 → 权重 × 健康分）。前端按顺序尝试，失败自动切下一个。
   */
  async play(videoId: number, epKey: string | undefined, lineId: number | undefined, userKey: string): Promise<PlayInfo | null> {
    const [v] = await this.db.select({ id: videos.id, title: videos.title }).from(videos).where(eq(videos.id, videoId));
    if (!v) return null;
    const lines = await this.lines(videoId, v.title);
    if (lines.length === 0) return null;
    const [h] = await this.db
      .select()
      .from(watchHistory)
      .where(and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, videoId)));

    const [prefs] = await this.db
      .select()
      .from(videoPrefs)
      .where(and(eq(videoPrefs.userKey, userKey), eq(videoPrefs.videoId, videoId)));
    const adOn = (await this.settings.adFilter()).enabled;

    const key = epKey ?? h?.epKey ?? episodeKey(lines[0]!.episodes[0] ?? { epNo: null, sort: 0 });
    // 顺序：指定线路 → 健康分层（源不可用 / 线路刚被用户上报多次失败的排后面）→ 上次播放的线路 → 权重 × 健康分
    const healthMap = await this.health.all();
    const demoted = await this.health.demotedLines(lines.map((l) => l.lineId));
    const healthOf = (sourceId: number) => healthMap.get(sourceId) ?? this.health.toPublic(undefined);
    const tier = (l: (typeof lines)[number]) => (healthOf(l.sourceId).status === 'down' || demoted.has(l.lineId) ? 1 : 0);
    const priority = (l: (typeof lines)[number]) => (l.weight * (healthOf(l.sourceId).score ?? 70)) / 100;
    const ordered = [...lines].sort((a, b) => {
      if (lineId != null && (a.lineId === lineId) !== (b.lineId === lineId)) return a.lineId === lineId ? -1 : 1;
      if (tier(a) !== tier(b)) return tier(a) - tier(b);
      const last = h?.lineId;
      if (last != null && (a.lineId === last) !== (b.lineId === last)) return a.lineId === last ? -1 : 1;
      return priority(b) - priority(a);
    });

    const candidates = ordered
      .map((l) => ({ l, ep: l.episodes.find((e) => episodeKey(e) === key) }))
      .filter((x) => x.ep)
      .map(({ l, ep }) => ({
        lineId: l.lineId,
        lineName: l.lineName,
        sourceId: l.sourceId,
        sourceName: l.sourceName,
        version: l.version,
        label: l.label,
        episodeId: ep!.id,
        url: adOn && l.adFilter ? this.proxy.episodeUrl(ep!.id) : ep!.url,
        rawUrl: ep!.url,
        adFiltered: adOn && l.adFilter,
        health: healthOf(l.sourceId).status,
        demoted: demoted.has(l.lineId),
        epLabel: ep!.label,
      }));
    if (candidates.length === 0) return null;

    // 上一集 / 下一集按“集数最多的线路”计算，避免某条线路缺集时导航断掉
    const nav = [...lines].sort((a, b) => b.episodes.length - a.episodes.length)[0]!;
    const idx = nav.episodes.findIndex((e) => episodeKey(e) === key);
    const ref = (e: (typeof nav.episodes)[number] | undefined) => (e ? { key: episodeKey(e), label: e.label } : null);

    return {
      video: v,
      episode: { key, label: candidates[0]!.epLabel },
      candidates: candidates.map(({ epLabel: _epLabel, ...c }) => c),
      prev: idx > 0 ? ref(nav.episodes[idx - 1]) : null,
      next: idx >= 0 ? ref(nav.episodes[idx + 1]) : null,
      skip: { introSec: prefs?.introSec ?? null, outroSec: prefs?.outroSec ?? null },
      resumeSec: h && h.epKey === key && h.positionSec > 5 && h.positionSec < h.durationSec - 30 ? h.positionSec : null,
    };
  }

  async saveHistory(userKey: string, body: Omit<HistoryEntry, 'updatedAt'>) {
    const [prev] = this.stats
      ? await this.db
          .select({ epKey: watchHistory.epKey, positionSec: watchHistory.positionSec, updatedAt: watchHistory.updatedAt })
          .from(watchHistory)
          .where(and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, body.videoId)))
      : [];
    const values = { userKey, ...body, updatedAt: new Date(this.stats?.now() ?? Date.now()) };
    await this.db
      .insert(watchHistory)
      .values(values)
      .onConflictDoUpdate({ target: [watchHistory.userKey, watchHistory.videoId], set: values });
    // 看过了，追剧页的“新”标记清掉：基线挪到现在更新到的集数
    await this.db
      .update(subscriptions)
      .set({ seenLatestEp: sql`(select ${videos.latestEp} from ${videos} where ${videos.id} = ${body.videoId})` })
      .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, body.videoId)));
    await this.stats?.record(userKey, prev ?? null, body);
  }

  async history(userKey: string, limit: number) {
    const rows = await this.db
      .select({ h: watchHistory, v: cardColumns })
      .from(watchHistory)
      .innerJoin(videos, eq(videos.id, watchHistory.videoId))
      .where(eq(watchHistory.userKey, userKey))
      .orderBy(desc(watchHistory.updatedAt))
      .limit(limit);
    return rows.map((r) => ({ ...toHistory(r.h), video: toCard(r.v as CardRow) }));
  }

  async deleteHistory(userKey: string, videoId: number) {
    await this.db.delete(watchHistory).where(and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, videoId)));
  }

  /** 某个分类下最新更新的若干部影片（不需要 COUNT(*)，供首页使用） */
  private async latestByCategory(categoryId: number, limit = 12): Promise<VideoCard[]> {
    const rows = await this.db
      .select(cardColumns)
      .from(videos)
      .where(and(hasEnabledSource, eq(videos.categoryId, categoryId)))
      .orderBy(desc(videos.updatedAt))
      .limit(limit);
    return (rows as CardRow[]).map(toCard);
  }

  /** 首页“追剧有更新”：直接查未完结的在追剧集，避免额外拉取预约关键词 */
  private async homeFollowUpdates(userKey: string, limit = 12): Promise<FollowItem[]> {
    const rows = await this.db
      .select({ sub: subscriptions, v: cardColumns, h: watchHistory })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .leftJoin(watchHistory, and(eq(watchHistory.userKey, subscriptions.userKey), eq(watchHistory.videoId, subscriptions.videoId)))
      .where(and(eq(subscriptions.userKey, userKey), eq(videos.isFinished, false)))
      .orderBy(desc(videos.updatedAt));
    const items: FollowItem[] = [];
    for (const { sub, v, h } of rows) {
      const c = classify(v, h);
      if (c.group !== 'new') continue;
      const latest = v.latestEp ?? 0;
      items.push({
        video: toCard(v as CardRow),
        notify: sub.notify,
        ...c,
        freshEps: Math.min(c.newEps, Math.max(0, latest - (sub.seenLatestEp ?? latest))),
        history: h ? { epKey: h.epKey, epLabel: h.epLabel } : null,
        followedAt: sub.createdAt.toISOString(),
      });
    }
    items.sort((a, b) => Number(b.freshEps > 0) - Number(a.freshEps > 0));
    return items.slice(0, limit);
  }

  async home(userKey: string): Promise<HomeData> {
    const [hiddenList, allCats, tz] = await Promise.all([
      this.people.hiddenCategories(userKey),
      this.categories(),
      this.timezone(userKey),
    ]);
    const hidden = new Set(hiddenList);
    const cats = allCats.filter((c) => !hidden.has(c.slug));
    const catIds = cats.map((c) => c.id);
    const dayStart = new Date(zonedTimeToUtc(zonedDate(Date.now(), tz), 0, tz));
    const [recent, followUpdates, todayRows, ...latest] = await Promise.all([
      this.history(userKey, 20),
      this.homeFollowUpdates(userKey),
      catIds.length
        ? this.db
            .select({ cat: videos.categoryId, n: sql<number>`count(*)::int` })
            .from(videos)
            .where(and(hasEnabledSource, inArray(videos.categoryId, catIds), gte(videos.updatedAt, dayStart)))
            .groupBy(videos.categoryId)
        : Promise.resolve([]),
      ...cats.map((c) => this.latestByCategory(c.id, 12).then((items) => ({ category: c, items }))),
    ]);
    const today = new Map(todayRows.map((r) => [r.cat, r.n]));
    const upNext = await this.upNext(recent, followUpdates);
    const latestBlocks = latest.map((b) => ({ ...b, todayCount: today.get(b.category.id) ?? 0 }));
    let featuredFallback: HomeData['featuredFallback'] = null;
    if (!upNext.length) {
      const firstVideo = latestBlocks.find((b) => b.items.length)?.items[0] ?? null;
      if (firstVideo) {
        const [meta] = await this.db
          .select({ backdrop: backdropUrl, tmdbOverview: videos.tmdbOverview, description: videos.description })
          .from(videos)
          .where(eq(videos.id, firstVideo.id));
        featuredFallback = {
          video: firstVideo,
          backdrop: meta?.backdrop ?? null,
          overview: stripOverviewHtml(meta?.tmdbOverview) ?? stripOverviewHtml(meta?.description),
        };
      }
    }
    return {
      // 6 部：宽屏一行（6 列）、手机两行（3 列）；4 列时前端只显示 4 部
      continueWatching: recent.slice(0, 6),
      followUpdates,
      upNext,
      featuredFallback,
      latest: latestBlocks,
    };
  }

  /**
   * 首页“接着看”：追剧有新集的，加上最近看过还没看完（或下一集已经出了）的，按影片去重，
   * 按最近动静（新集到达、最后一次观看，取较晚的）排，最多 8 部。
   */
  private async upNext(recent: (HistoryEntry & { video: VideoCard })[], follows: FollowItem[]): Promise<UpNextItem[]> {
    const byVideo = new Map(recent.map(({ video, ...h }) => [video.id, h]));
    const items: Omit<UpNextItem, 'backdrop' | 'overview'>[] = [];
    const seen = new Set<number>();
    for (const f of follows) {
      if (!f.cta) continue;
      const h = byVideo.get(f.video.id) ?? null;
      items.push({
        video: f.video,
        following: true,
        newEps: f.newEps,
        freshEps: f.freshEps,
        history: h,
        cta: f.cta,
        at: h && h.updatedAt > f.video.updatedAt ? h.updatedAt : f.video.updatedAt,
      });
      seen.add(f.video.id);
    }
    for (const { video, ...h } of recent) {
      if (seen.has(video.id)) continue;
      const s = seenFromHistory(h);
      let cta: UpNextItem['cta'] | null = null;
      if (s && !s.done) cta = { label: `继续 ${h.epLabel}`, epKey: h.epKey };
      else if (s?.kind === 'n' && video.latestEp != null && s.current < video.latestEp)
        cta = { label: `看 第 ${s.current + 1} 集`, epKey: `n${s.current + 1}` };
      if (!cta) continue;
      items.push({ video, following: false, newEps: 0, freshEps: 0, history: h, cta, at: h.updatedAt });
      seen.add(video.id);
    }
    items.sort((a, b) => b.at.localeCompare(a.at));
    const top = items.slice(0, 8);
    if (!top.length) return [];
    const rows = await this.db
      .select({ id: videos.id, backdrop: backdropUrl, tmdbOverview: videos.tmdbOverview, description: videos.description })
      .from(videos)
      .where(inArray(videos.id, top.map((i) => i.video.id)));
    const metaById = new Map(
      rows.map((r) => [
        r.id,
        {
          backdrop: r.backdrop,
          overview: stripOverviewHtml(r.tmdbOverview) ?? stripOverviewHtml(r.description),
        },
      ]),
    );
    return top.map((i) => ({
      ...i,
      backdrop: metaById.get(i.video.id)?.backdrop ?? null,
      overview: metaById.get(i.video.id)?.overview ?? null,
    }));
  }

  // ---------------------------------------------------------------- 收藏

  async isFavorite(userKey: string, videoId: number) {
    const [f] = await this.db
      .select({ v: favorites.videoId })
      .from(favorites)
      .where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)));
    return !!f;
  }

  /** 收藏；影片不存在返回 false */
  async addFavorite(userKey: string, videoId: number) {
    const [v] = await this.db.select({ id: videos.id }).from(videos).where(eq(videos.id, videoId));
    if (!v) return false;
    await this.db.insert(favorites).values({ userKey, videoId }).onConflictDoNothing();
    return true;
  }

  async removeFavorite(userKey: string, videoId: number) {
    await this.db.delete(favorites).where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)));
  }

  /** 收藏列表（最近收藏的在前），附带看到哪了、是否在追，以及分组 */
  async favorites(userKey: string): Promise<FavoritesData> {
    const rows = await this.db
      .select({ v: cardColumns, addedAt: favorites.createdAt, folderId: favorites.folderId, note: favorites.note, h: watchHistory, sub: subscriptions.id })
      .from(favorites)
      .innerJoin(videos, eq(videos.id, favorites.videoId))
      .leftJoin(watchHistory, and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, favorites.videoId)))
      .leftJoin(subscriptions, and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, favorites.videoId)))
      .where(eq(favorites.userKey, userKey))
      .orderBy(desc(favorites.createdAt))
      .limit(500);
    const items: FavoriteItem[] = rows.map((r) => ({
      video: toCard(r.v as CardRow),
      addedAt: r.addedAt.toISOString(),
      history: r.h
        ? { epLabel: r.h.epLabel, positionSec: r.h.positionSec, durationSec: r.h.durationSec, updatedAt: r.h.updatedAt.toISOString() }
        : null,
      following: r.sub != null,
      folderId: r.folderId,
      note: r.note,
    }));
    const counts = new Map<number, number>();
    for (const i of items) if (i.folderId != null) counts.set(i.folderId, (counts.get(i.folderId) ?? 0) + 1);
    const folders = (await this.folderRows(userKey)).map((f) => ({ id: f.id, name: f.name, count: counts.get(f.id) ?? 0 }));
    return { items, folders };
  }

  private folderRows(userKey: string) {
    return this.db
      .select({ id: favoriteFolders.id, name: favoriteFolders.name })
      .from(favoriteFolders)
      .where(eq(favoriteFolders.userKey, userKey))
      .orderBy(favoriteFolders.sort, favoriteFolders.id);
  }

  /** 改收藏的分组 / 备注；没收藏过返回 false */
  async updateFavorite(userKey: string, videoId: number, patch: { folderId?: number | null; note?: string }) {
    const set: { folderId?: number | null; note?: string } = {};
    if (patch.folderId !== undefined) {
      if (patch.folderId !== null && !(await this.folderRows(userKey)).some((f) => f.id === patch.folderId)) throw new FavoriteError('分组不存在');
      set.folderId = patch.folderId;
    }
    if (patch.note !== undefined) {
      const note = patch.note.trim();
      if (note.length > MAX_NOTE) throw new FavoriteError(`备注最多 ${MAX_NOTE} 个字`);
      set.note = note;
    }
    if (!Object.keys(set).length) return this.isFavorite(userKey, videoId);
    const done = await this.db
      .update(favorites)
      .set(set)
      .where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)))
      .returning({ v: favorites.videoId });
    return done.length > 0;
  }

  private async folderName(userKey: string, raw: string, exceptId?: number) {
    const name = raw.trim();
    if (!name) throw new FavoriteError('分组名不能为空');
    if (name.length > MAX_FOLDER_NAME) throw new FavoriteError(`分组名最多 ${MAX_FOLDER_NAME} 个字`);
    const rows = await this.folderRows(userKey);
    if (rows.some((f) => f.name === name && f.id !== exceptId)) throw new FavoriteError('已经有同名的分组');
    return { name, rows };
  }

  async createFolder(userKey: string, raw: string): Promise<FavoriteFolder> {
    const { name, rows } = await this.folderName(userKey, raw);
    if (rows.length >= MAX_FOLDERS) throw new FavoriteError(`最多 ${MAX_FOLDERS} 个分组`);
    const [row] = await this.db
      .insert(favoriteFolders)
      .values({ userKey, name, sort: rows.length })
      .returning({ id: favoriteFolders.id, name: favoriteFolders.name });
    return { ...row!, count: 0 };
  }

  async renameFolder(userKey: string, id: number, raw: string) {
    const { name } = await this.folderName(userKey, raw, id);
    const done = await this.db
      .update(favoriteFolders)
      .set({ name })
      .where(and(eq(favoriteFolders.userKey, userKey), eq(favoriteFolders.id, id)))
      .returning({ id: favoriteFolders.id });
    if (!done.length) throw new FavoriteError('分组不存在');
  }

  /** 删除分组：里面的收藏变成未分组 */
  async deleteFolder(userKey: string, id: number) {
    await this.db.delete(favoriteFolders).where(and(eq(favoriteFolders.userKey, userKey), eq(favoriteFolders.id, id)));
  }

  /** 跳过片头片尾：传 null 表示清除 */
  async savePrefs(userKey: string, videoId: number, prefs: SkipPrefs) {
    await this.db
      .insert(videoPrefs)
      .values({ userKey, videoId, ...prefs })
      .onConflictDoUpdate({ target: [videoPrefs.userKey, videoPrefs.videoId], set: { ...prefs, updatedAt: new Date() } });
  }
}
