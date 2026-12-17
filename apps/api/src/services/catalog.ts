import {
  type Category,
  episodeKey,
  escapeLike,
  type FavoriteFolder,
  type FavoritesData,
  type FollowItem,
  type HistoryEntry,
  type HomeData,
  type HomeFeaturedFallback,
  type LineInfo,
  lineLabels,
  normalizeTitle,
  type Paged,
  type PlayInfo,
  type SkipPrefs,
  serverTimeZone,
  type UpNextItem,
  type VideoCard,
  type VideoDetail,
  versionTags,
  zonedDate,
  zonedTimeToUtc,
} from '@vodhub/shared';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, like, or, type SQL, sql } from 'drizzle-orm';
import { areaTokens } from '../collector/area.ts';
import type { Db } from '../db/client.ts';
import {
  categories,
  episodes,
  playLines,
  sources,
  subscriptions,
  videoPrefs,
  videoSources,
  videos,
  watchHistory,
} from '../db/schema.ts';
import { classify, seenFromHistory } from '../follow/classify.ts';
import type { FollowService } from '../follow/service.ts';
import type { HealthService } from '../health/service.ts';
import type { HlsProxy } from '../hls/proxy.ts';
import { FavoriteError, FavoritesService } from './favorites.ts';
import type { SettingsService } from './settings.ts';
import type { StatsService } from './stats.ts';
import {
  backdropUrl,
  type CardRow,
  cardColumns,
  hasEnabledSource,
  notHidden,
  posterUrl,
  stripOverviewHtml,
  toCard,
  type UserLookup,
} from './video-cards.ts';

export {
  backdropUrl,
  type CardRow,
  cardColumns,
  FavoriteError,
  hasEnabledSource,
  notHidden,
  posterUrl,
  stripOverviewHtml,
  toCard,
  type UserLookup,
};

/** 多地区的条目（“英国,美国”）拆开分别计数，按出现次数取前几个 */
export function topAreas(rows: { area: string | null; n: number }[], limit: number): string[] {
  const count = new Map<string, number>();
  for (const r of rows) for (const t of areaTokens(r.area)) count.set(t, (count.get(t) ?? 0) + r.n);
  return [...count]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([t]) => t);
}

const NO_USERS: UserLookup = { timezone: async () => serverTimeZone(), hiddenCategories: async () => [] };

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

export class CatalogService {
  /** 同用户同影片进度上报串行化，避免定时上报与离开页面 beacon 并发导致观看时长重复累加 */
  private readonly historyLocks = new Map<string, Promise<void>>();
  private readonly favs: FavoritesService;

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly proxy: HlsProxy,
    private readonly health: HealthService,
    private readonly follows: FollowService,
    private readonly people: UserLookup = NO_USERS,
    /** 观看统计；为空时不记录 */
    private readonly stats: StatsService | null = null,
  ) {
    this.favs = new FavoritesService(this.db);
  }

  private timezone(userKey: string) {
    return this.people.timezone(userKey);
  }

  async categories(): Promise<Category[]> {
    return this.db
      .select({ id: categories.id, slug: categories.slug, name: categories.name })
      .from(categories)
      .orderBy(asc(categories.sort));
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
    // 地区存成“法国,日本”这样的逗号列表：先用 trigram 索引过滤再按整个地区名边界匹配
    const area = areaTokens(q.area)[0];
    if (area) {
      const escapedArea = escapeLike(area);
      where.push(
        ilike(videos.area, `%${escapedArea}%`),
        sql`(',' || ${videos.area} || ',') like ${`%,${escapedArea},%`}`,
      );
    }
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
    if (categorySlug)
      where.push(sql`${videos.categoryId} = (select id from ${categories} where slug = ${categorySlug})`);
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
      conds.push(like(videos.titleInitials, `${escapeLike(latin)}%`));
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
      .where(
        inArray(
          episodes.lineId,
          rows.map((r) => r.lineId),
        ),
      )
      .orderBy(asc(episodes.lineId), asc(episodes.sort));
    const byLine = new Map<number, (typeof eps)[number][]>();
    for (const e of eps) {
      const list = byLine.get(e.lineId) ?? [];
      list.push(e);
      byLine.set(e.lineId, list);
    }
    // 合并了多个版本（国语 / 泰语…）时用原始片名的差异区分，否则同一个源的几条线路名字一样
    const tags = versionTags(
      rows.map((r) => r.remoteTitle),
      title,
    );
    const labels = lineLabels(
      rows.map((r, i) => ({ id: r.lineId, sourceName: r.sourceName, name: r.lineName, version: tags[i]! })),
    );
    return rows.map((r, i) => ({
      ...r,
      version: tags[i]!,
      label: labels.get(r.lineId)!,
      episodes: byLine.get(r.lineId) ?? [],
    }));
  }

  async detail(videoId: number, userKey: string): Promise<VideoDetail | null> {
    const [row] = await this.db
      .select({ v: videos, poster: posterUrl, backdrop: backdropUrl })
      .from(videos)
      .where(eq(videos.id, videoId));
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
  async play(
    videoId: number,
    epKey: string | undefined,
    lineId: number | undefined,
    userKey: string,
  ): Promise<PlayInfo | null> {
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
    const tier = (l: (typeof lines)[number]) =>
      healthOf(l.sourceId).status === 'down' || demoted.has(l.lineId) ? 1 : 0;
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
    const lockKey = `${userKey}:${body.videoId}`;
    const prevLock = this.historyLocks.get(lockKey) ?? Promise.resolve();
    const run = prevLock.then(async () => {
      await this.db.transaction(async (txRaw) => {
        const tx = txRaw as unknown as Db;
        const [prev] = this.stats
          ? await tx
              .select({
                epKey: watchHistory.epKey,
                positionSec: watchHistory.positionSec,
                updatedAt: watchHistory.updatedAt,
              })
              .from(watchHistory)
              .where(and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, body.videoId)))
              .for('update')
          : [];
        const values = { userKey, ...body, updatedAt: new Date(this.stats?.now() ?? Date.now()) };
        await tx
          .insert(watchHistory)
          .values(values)
          .onConflictDoUpdate({ target: [watchHistory.userKey, watchHistory.videoId], set: values });
        // 看过了，追剧页的“新”标记清掉：基线挪到现在更新到的集数
        await tx
          .update(subscriptions)
          .set({ seenLatestEp: sql`(select ${videos.latestEp} from ${videos} where ${videos.id} = ${body.videoId})` })
          .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, body.videoId)));
        await this.stats?.record(userKey, prev ?? null, body, tx);
      });
    });
    const tail = run.catch(() => {});
    this.historyLocks.set(lockKey, tail);
    try {
      await run;
    } finally {
      if (this.historyLocks.get(lockKey) === tail) this.historyLocks.delete(lockKey);
    }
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
      .leftJoin(
        watchHistory,
        and(eq(watchHistory.userKey, subscriptions.userKey), eq(watchHistory.videoId, subscriptions.videoId)),
      )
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
    const featuredFallbacks: HomeFeaturedFallback[] = [];
    if (!upNext.length) {
      const nonEmptyBlocks = latestBlocks.filter((b) => b.items.length > 0);
      const candidateIds: number[] = [];
      const seenCandidate = new Set<number>();
      for (const b of nonEmptyBlocks) {
        for (const v of b.items.slice(0, 4)) {
          if (!seenCandidate.has(v.id)) {
            seenCandidate.add(v.id);
            candidateIds.push(v.id);
          }
        }
      }
      if (candidateIds.length) {
        const metaRows = await this.db
          .select({
            id: videos.id,
            backdrop: backdropUrl,
            tmdbOverview: videos.tmdbOverview,
            description: videos.description,
          })
          .from(videos)
          .where(inArray(videos.id, candidateIds));
        const metaById = new Map(
          metaRows.map((r) => [
            r.id,
            {
              backdrop: r.backdrop ?? null,
              overview: stripOverviewHtml(r.tmdbOverview) ?? stripOverviewHtml(r.description),
            },
          ]),
        );
        const picked = new Set<number>();
        const pushVideo = (v: VideoCard) => {
          if (picked.has(v.id) || featuredFallbacks.length >= 4) return;
          picked.add(v.id);
          const meta = metaById.get(v.id);
          featuredFallbacks.push({
            video: v,
            backdrop: meta?.backdrop ?? null,
            overview: meta?.overview ?? null,
          });
        };

        // 跨分类轮询挑选最多 4 部：优先宽幅剧照，不足再按同顺序补齐
        for (const requireBackdrop of [true, false]) {
          for (let round = 0; round < 4 && featuredFallbacks.length < 4; round++) {
            for (const b of nonEmptyBlocks) {
              if (featuredFallbacks.length >= 4) break;
              const match = b.items
                .slice(0, 4)
                .find((v) => !picked.has(v.id) && (!requireBackdrop || Boolean(metaById.get(v.id)?.backdrop)));
              if (match) pushVideo(match);
            }
          }
        }
      }
    }
    const featuredFallback: HomeData['featuredFallback'] = featuredFallbacks[0] ?? null;
    return {
      // 6 部：宽屏一行（6 列）、手机两行（3 列）；4 列时前端只显示 4 部
      continueWatching: recent.slice(0, 6),
      followUpdates,
      upNext,
      featuredFallback,
      featuredFallbacks,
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
      .select({
        id: videos.id,
        backdrop: backdropUrl,
        tmdbOverview: videos.tmdbOverview,
        description: videos.description,
      })
      .from(videos)
      .where(
        inArray(
          videos.id,
          top.map((i) => i.video.id),
        ),
      );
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

  // ---------------------------------------------------------------- 收藏（委托给 FavoritesService）

  isFavorite(userKey: string, videoId: number) {
    return this.favs.isFavorite(userKey, videoId);
  }

  /** 收藏；影片不存在返回 false */
  addFavorite(userKey: string, videoId: number) {
    return this.favs.addFavorite(userKey, videoId);
  }

  removeFavorite(userKey: string, videoId: number) {
    return this.favs.removeFavorite(userKey, videoId);
  }

  /** 收藏列表（最近收藏的在前），附带看到哪了、是否在追，以及分组 */
  favorites(userKey: string): Promise<FavoritesData> {
    return this.favs.favorites(userKey);
  }

  /** 改收藏的分组 / 备注；没收藏过返回 false */
  updateFavorite(userKey: string, videoId: number, patch: { folderId?: number | null; note?: string }) {
    return this.favs.updateFavorite(userKey, videoId, patch);
  }

  createFolder(userKey: string, raw: string): Promise<FavoriteFolder> {
    return this.favs.createFolder(userKey, raw);
  }

  renameFolder(userKey: string, id: number, raw: string) {
    return this.favs.renameFolder(userKey, id, raw);
  }

  /** 删除分组：里面的收藏变成未分组 */
  deleteFolder(userKey: string, id: number) {
    return this.favs.deleteFolder(userKey, id);
  }

  /** 跳过片头片尾：传 null 表示清除 */
  async savePrefs(userKey: string, videoId: number, prefs: SkipPrefs) {
    await this.db
      .insert(videoPrefs)
      .values({ userKey, videoId, ...prefs })
      .onConflictDoUpdate({
        target: [videoPrefs.userKey, videoPrefs.videoId],
        set: { ...prefs, updatedAt: new Date() },
      });
  }
}
