import { baseTitle, seasonOf, type TmdbMatch, titleSimilarity } from '@vodhub/shared';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { FetchLike } from '../collector/applecms.ts';
import type { Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { categories, subscriptions, videos } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { type LookupFn, readTextLimited, SafeFetchError, safeFetch } from '../net/safe-fetch.ts';
import type { Sealer } from '../notify/secrets.ts';
import type { SettingsService, TmdbSettings } from '../services/settings.ts';

export class TmdbError extends AppError {
  constructor(
    message: string,
    /** 密钥无效 / 网络不通 / 限流：这一轮停下，不要把影片标记成“没找到” */
    public fatal = false,
  ) {
    super(message, fatal ? 502 : 400);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
const REFRESH_HOURS = 20;

interface SearchResult {
  id: number;
  name?: string;
  original_name?: string;
  title?: string;
  original_title?: string;
  first_air_date?: string;
  release_date?: string;
}

interface Details {
  name?: string;
  title?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  number_of_seasons?: number;
  seasons?: { season_number: number; air_date: string | null }[];
  credits?: { cast?: { name: string }[] };
}

interface SeasonDetails {
  poster_path?: string | null;
  overview?: string;
  episodes?: { episode_number: number; air_date: string | null }[];
}

type VideoRow = {
  id: number;
  title: string;
  titleNorm: string;
  aliases: string[];
  year: number | null;
  slug: string | null;
  latestEp: number | null;
  isFinished: boolean;
  tmdbStatus: 'matched' | 'manual' | 'none' | null;
  tmdbId: number | null;
  tmdbType: 'tv' | 'movie' | null;
  tmdbSeason: number | null;
};

const yearOf = (d?: string | null) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);

const MAX_TMDB_BYTES = 5 * 1024 * 1024;

/** TMDB 元数据补全：评分、海报、横幅、简介、演员，剧集当前季每集的播出日期（更新日历用） */
export class TmdbService {
  private fetchImpl?: FetchLike;
  private allowPrivate?: boolean;
  private lookup?: LookupFn;
  private now: () => number;
  private log?: Logger;
  private delayMs: number;

  constructor(
    private db: Db,
    private settings: SettingsService,
    private sealer: Sealer,
    opts: {
      fetch?: FetchLike;
      allowPrivate?: boolean;
      lookup?: LookupFn;
      now?: () => number;
      log?: Logger;
      delayMs?: number;
    } = {},
  ) {
    this.fetchImpl = opts.fetch;
    this.allowPrivate = opts.allowPrivate;
    this.lookup = opts.lookup;
    this.now = opts.now ?? Date.now;
    this.log = opts.log;
    this.delayMs = opts.delayMs ?? 250;
  }

  private async key(s?: TmdbSettings) {
    const cfg = s ?? (await this.settings.tmdb());
    return cfg.keyEnc ? this.sealer.open<string>(cfg.keyEnc) : null;
  }

  async configured() {
    return (await this.key()) != null;
  }

  /** 当前配置的 TMDB 图片基地址（已去除末尾斜杠） */
  async imageBase(): Promise<string> {
    const { imageBase } = await this.settings.tmdb();
    return imageBase.replace(/\/+$/, '');
  }

  /** 图片完整地址；size 如 w500 / w1280 */
  async imageUrl(path: string | null, size: string) {
    if (!path) return null;
    const base = await this.imageBase();
    return `${base}/${size}${path}`;
  }

  private async api<T>(
    path: string,
    params: Record<string, string | number | undefined> = {},
    keyOverride?: string,
  ): Promise<T> {
    const cfg = await this.settings.tmdb();
    const key = keyOverride ?? (await this.key(cfg));
    if (!key) throw new TmdbError('还没有配置 TMDB API Key', true);
    const url = new URL(`${cfg.apiBase.replace(/\/+$/, '')}${path}`);
    url.searchParams.set('language', cfg.language);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    // v4 读取令牌（eyJ 开头的 JWT）走 Bearer，v3 API Key 走查询参数
    const bearer = key.startsWith('eyJ');
    if (!bearer) url.searchParams.set('api_key', key);
    let res: Response;
    try {
      res = await safeFetch(
        url.toString(),
        {
          headers: { accept: 'application/json', ...(bearer ? { authorization: `Bearer ${key}` } : {}) },
          signal: AbortSignal.timeout(10_000),
        },
        {
          fetch: this.fetchImpl,
          allowPrivate: this.allowPrivate,
          lookup: this.lookup,
          maxRedirects: 3,
        },
      );
    } catch (e) {
      if (e instanceof SafeFetchError) throw new TmdbError(e.message, true);
      throw new TmdbError(`无法连接 TMDB：${(e as Error).message}（国内服务器可以在“API 地址”里填反向代理）`, true);
    }
    if (res.status === 401) throw new TmdbError('TMDB API Key 无效', true);
    if (res.status === 429) throw new TmdbError('TMDB 请求过于频繁，稍后再试', true);
    if (res.status === 404) throw new TmdbError('TMDB 上没有这个条目');
    if (!res.ok) throw new TmdbError(`TMDB 返回 HTTP ${res.status}`, res.status >= 500);
    let text: string;
    try {
      text = await readTextLimited(res, MAX_TMDB_BYTES, 'TMDB 响应过大');
    } catch (e) {
      throw new TmdbError(e instanceof Error ? e.message : 'TMDB 响应过大', true);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new TmdbError('TMDB 返回内容不是合法的 JSON', true);
    }
  }

  /** 保存配置；传入新 key 时先验证 */
  async configure(input: { key?: string | null; apiBase?: string; imageBase?: string; language?: string }) {
    const patch: Partial<TmdbSettings> = {};
    if (input.apiBase) patch.apiBase = input.apiBase.replace(/\/+$/, '');
    if (input.imageBase) patch.imageBase = input.imageBase.replace(/\/+$/, '');
    if (input.language) patch.language = input.language;
    if (patch.apiBase || patch.imageBase || patch.language) await this.settings.setTmdb(patch);
    if (input.key === null) await this.settings.setTmdb({ keyEnc: null, lastError: null });
    else if (input.key) {
      const key = input.key.trim();
      await this.api('/configuration', {}, key);
      await this.settings.setTmdb({ keyEnc: this.sealer.seal(key), lastError: null });
    }
    return this.settings.tmdb();
  }

  async counts() {
    const rows = await this.db
      .select({ status: videos.tmdbStatus, n: sql<number>`count(*)::int` })
      .from(videos)
      .groupBy(videos.tmdbStatus);
    const get = (s: string | null) => rows.find((r) => r.status === s)?.n ?? 0;
    return { matched: get('matched') + get('manual'), none: get('none'), pending: get(null) };
  }

  private async rows(
    where: ReturnType<typeof and>,
    limit: number,
    order = desc(videos.updatedAt),
  ): Promise<VideoRow[]> {
    return this.db
      .select({
        id: videos.id,
        title: videos.title,
        titleNorm: videos.titleNorm,
        aliases: videos.aliases,
        year: videos.year,
        slug: categories.slug,
        latestEp: videos.latestEp,
        isFinished: videos.isFinished,
        tmdbStatus: videos.tmdbStatus,
        tmdbId: videos.tmdbId,
        tmdbType: videos.tmdbType,
        tmdbSeason: videos.tmdbSeason,
      })
      .from(videos)
      .leftJoin(categories, eq(categories.id, videos.categoryId))
      .where(where)
      .orderBy(order)
      .limit(limit);
  }

  /** 密钥轮换或算法升级后，用当前主密钥重加密 TMDB API Key */
  async reseal(): Promise<number> {
    const cfg = await this.settings.tmdb();
    if (!cfg.keyEnc || !this.sealer.needsReseal(cfg.keyEnc)) return 0;
    const plain = this.sealer.open<string>(cfg.keyEnc);
    if (!plain) return 0;
    await this.settings.setTmdb({ keyEnc: this.sealer.seal(plain) });
    return 1;
  }

  /**
   * 定时任务：先补没匹配过的（追剧的优先，其次最近更新的），再刷新连载中剧集的播出日期。
   */
  async run(limit = 40, signal?: AbortSignal): Promise<string> {
    if (!(await this.configured())) return '未配置 TMDB API Key，跳过';
    const followed = sql`exists (select 1 from ${subscriptions} s where s.video_id = ${videos.id})`;
    const pending = await this.rows(
      and(isNull(videos.tmdbStatus)),
      limit,
      desc(sql`(${followed})::int * 1e12 + extract(epoch from ${videos.updatedAt})`),
    );
    const stale = new Date(this.now() - REFRESH_HOURS * 3600_000);
    const refresh =
      pending.length < limit
        ? await this.rows(
            and(
              inArray(videos.tmdbStatus, ['matched', 'manual']),
              eq(videos.tmdbType, 'tv'),
              eq(videos.isFinished, false),
              or(isNull(videos.tmdbSyncedAt), lt(videos.tmdbSyncedAt, stale)),
            ),
            limit - pending.length,
          )
        : [];

    let matched = 0;
    let none = 0;
    let refreshed = 0;
    try {
      for (const v of pending) {
        if (signal?.aborted) break;
        if ((await this.match(v, signal)) === 'matched') matched++;
        else none++;
      }
      for (const v of refresh) {
        if (signal?.aborted) break;
        await this.sync(
          v.id,
          v.tmdbId!,
          v.tmdbType!,
          v.tmdbSeason,
          v.tmdbStatus as 'matched' | 'manual',
          undefined,
          signal,
        );
        refreshed++;
      }
      if (!signal?.aborted) await this.settings.setTmdb({ lastError: null });
    } catch (e) {
      if (!(e instanceof TmdbError) || !e.fatal) throw e;
      await this.settings.setTmdb({ lastError: e.message });
      throw e;
    }
    return `匹配 ${matched}，未找到 ${none}，刷新 ${refreshed}`;
  }

  /** 搜索并匹配一部影片；返回结果状态 */
  async match(v: VideoRow, signal?: AbortSignal): Promise<'matched' | 'none'> {
    // 纪录片既可能是单部电影（如《徒手攀岩》）也可能是多集剧集（如《地球脉动》），按集数决定首选并在无结果时回退
    const candidateTypes: ('tv' | 'movie')[] =
      v.slug === 'movie'
        ? ['movie']
        : v.slug === 'documentary'
          ? (v.latestEp ?? 0) > 1
            ? ['tv', 'movie']
            : ['movie', 'tv']
          : ['tv'];
    const query = baseTitle(v.title) || v.title;
    const names = [query, ...v.aliases].filter(Boolean);

    let chosen: { type: 'tv' | 'movie'; season: number | null; id: number } | null = null;
    for (const type of candidateTypes) {
      if (signal?.aborted) break;
      const season = type === 'tv' ? seasonOf(v.titleNorm) : null;
      const search = async (withYear: boolean) => {
        const yearParam = withYear && v.year != null && (season == null || season === 1) ? v.year : undefined;
        const r = await this.api<{ results?: SearchResult[] }>(`/search/${type}`, {
          query,
          ...(type === 'movie' ? { year: yearParam } : { first_air_date_year: yearParam }),
        });
        await sleep(this.delayMs, signal);
        return r.results ?? [];
      };

      let results = await search(true);
      if (results.length === 0 && v.year != null && !signal?.aborted) results = await search(false);

      const scored = results.slice(0, 10).map((r) => {
        const titles = [r.name, r.original_name, r.title, r.original_title].filter((x): x is string => !!x);
        const sim = Math.max(0, ...titles.flatMap((t) => names.map((n) => titleSimilarity(n, t))));
        const ry = yearOf(r.first_air_date ?? r.release_date);
        // 第 2 季以后：剧集首播年份早于这一季
        const yearOk =
          v.year == null || ry == null || (season != null && season > 1 ? ry <= v.year : Math.abs(ry - v.year) <= 1);
        return { r, sim, yearOk };
      });
      const best = scored.find((s) => s.sim === 1 && s.yearOk) ?? scored.find((s) => s.sim >= 0.85 && s.yearOk);
      if (best) {
        chosen = { type, season, id: best.r.id };
        break;
      }
    }

    if (!chosen) {
      await this.db
        .update(videos)
        .set({ tmdbStatus: 'none', tmdbSyncedAt: new Date(this.now()) })
        .where(eq(videos.id, v.id));
      return 'none';
    }
    try {
      await this.sync(v.id, chosen.id, chosen.type, chosen.season, 'matched', v.year, signal);
    } catch (e) {
      if (e instanceof TmdbError && !e.fatal) {
        await this.db
          .update(videos)
          .set({ tmdbStatus: 'none', tmdbSyncedAt: new Date(this.now()) })
          .where(eq(videos.id, v.id));
        return 'none';
      }
      throw e;
    }
    return 'matched';
  }

  /** 拉取详情（剧集再拉当前季）并写入 */
  async sync(
    videoId: number,
    tmdbId: number,
    type: 'tv' | 'movie',
    season: number | null,
    status: 'matched' | 'manual',
    year?: number | null,
    signal?: AbortSignal,
  ) {
    const d = await this.api<Details>(`/${type}/${tmdbId}`, { append_to_response: 'credits' });
    await sleep(this.delayMs, signal);
    let s: SeasonDetails | null = null;
    let seasonNo = season;
    if (type === 'tv') {
      if (seasonNo == null) {
        const list = (d.seasons ?? []).filter((x) => x.season_number > 0);
        // 没写第几季：只有一季就是第一季；否则找和影片年份相同的一季，再不行取最新一季
        seasonNo =
          list.length <= 1
            ? 1
            : (list.find((x) => year != null && yearOf(x.air_date) === year)?.season_number ??
              list.at(-1)!.season_number);
      }
      try {
        s = await this.api<SeasonDetails>(`/tv/${tmdbId}/season/${seasonNo}`);
      } catch (e) {
        if (!(e instanceof TmdbError) || e.fatal) throw e;
      }
      await sleep(this.delayMs, signal);
    }
    const cast = (d.credits?.cast ?? [])
      .slice(0, 8)
      .map((c) => c.name)
      .join(' / ');
    await this.db
      .update(videos)
      .set({
        tmdbStatus: status,
        tmdbId,
        tmdbType: type,
        tmdbSeason: type === 'tv' ? seasonNo : null,
        tmdbTitle:
          (d.name ?? d.title ?? null) &&
          `${d.name ?? d.title}${type === 'tv' && seasonNo && seasonNo > 1 ? ` 第 ${seasonNo} 季` : ''}`,
        tmdbSyncedAt: new Date(this.now()),
        rating: d.vote_average && (d.vote_count ?? 0) >= 5 ? Math.round(d.vote_average * 10) / 10 : null,
        tmdbPoster: s?.poster_path ?? d.poster_path ?? null,
        backdrop: d.backdrop_path ?? null,
        tmdbOverview: (s?.overview || d.overview || '').trim() || null,
        tmdbCast: cast || null,
        airDates: s?.episodes
          ? s.episodes.filter((e) => e.air_date).map((e) => ({ ep: e.episode_number, date: e.air_date! }))
          : null,
      })
      .where(eq(videos.id, videoId));
  }

  /** 后台：手动指定 TMDB 条目（null 表示“没有对应条目”），或清空后重新自动匹配 */
  async setManual(
    videoId: number,
    input: { tmdbId: number; type: 'tv' | 'movie'; season: number | null } | null,
  ): Promise<TmdbMatch | null> {
    if (input === null) {
      await this.db
        .update(videos)
        .set({
          tmdbStatus: 'none',
          tmdbId: null,
          rating: null,
          tmdbPoster: null,
          backdrop: null,
          tmdbOverview: null,
          tmdbCast: null,
          airDates: null,
          tmdbTitle: null,
        })
        .where(eq(videos.id, videoId));
    } else {
      await this.sync(videoId, input.tmdbId, input.type, input.type === 'tv' ? input.season : null, 'manual');
    }
    return this.status(videoId);
  }

  async rematch(videoId: number): Promise<TmdbMatch | null> {
    await this.db.update(videos).set({ tmdbStatus: null }).where(eq(videos.id, videoId));
    const [v] = await this.rows(and(eq(videos.id, videoId)), 1);
    if (v) await this.match(v);
    return this.status(videoId);
  }

  async status(videoId: number): Promise<TmdbMatch | null> {
    const [v] = await this.db
      .select({
        status: videos.tmdbStatus,
        id: videos.tmdbId,
        type: videos.tmdbType,
        season: videos.tmdbSeason,
        title: videos.tmdbTitle,
        rating: videos.rating,
        syncedAt: videos.tmdbSyncedAt,
      })
      .from(videos)
      .where(eq(videos.id, videoId));
    if (!v?.status) return null;
    return { ...v, status: v.status, syncedAt: v.syncedAt?.toISOString() ?? null };
  }
}
