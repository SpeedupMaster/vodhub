import { baseTitle, escapeLike, normalizeTitle, type RecommendItem, type VideoCard } from '@vodhub/shared';
import { type AnyColumn, and, desc, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { favorites, subscriptions, videos, watchDays, watchHistory } from '../db/schema.ts';
import { TtlLruCache } from '../lib/lru.ts';
import { cardColumns, hasEnabledSource, notHidden, toCard, type UserLookup } from './video-cards.ts';

/**
 * 相似影片和“为你推荐”（M10）。只用本站已有的数据：分类、类型、导演和演员、地区、年份、同一部剧的其他季。
 * 不调用外部服务，也不把观看记录发给任何人。
 */

export interface Features {
  id: number;
  title: string;
  categoryId: number | null;
  genres: Set<string>;
  people: Set<string>;
  director: Set<string>;
  area: string | null;
  year: number | null;
  rating: number | null;
  /** 去掉季数和版本后的片名，用来认出同一部剧的不同季 */
  stem: string;
}

const SPLIT = /[,，/／、|｜;；]+|\s{2,}|(?<=[\p{Script=Han}·])\s+(?=[\p{Script=Han}])/u;
const NOISE = new Set([
  '内详',
  '未知',
  '不详',
  '其他',
  '其它',
  '暂无',
  '无',
  '佚名',
  '群星',
  '主演',
  '导演',
  '演员',
  '编剧',
  'unknown',
  'none',
  'n/a',
  '剧情片',
  '电视剧',
  '电影',
]);
/** 资源站常把占位的人名写成 [导演]、【主演】 */
const BRACKETS = /^[[【(（<《]\s*(.*?)\s*[\]】)）>》]$/u;

/** “剧情,悬疑 / 犯罪” → {剧情, 悬疑, 犯罪} */
export function tokens(s: string | null | undefined, max = 12): Set<string> {
  const out = new Set<string>();
  if (!s) return out;
  for (const raw of s.split(SPLIT)) {
    const t = raw.trim().replace(BRACKETS, '$1').toLowerCase();
    if (t.length < 1 || t.length > 30 || NOISE.has(t)) continue;
    out.add(t);
    if (out.size >= max) break;
  }
  return out;
}

export const stemOf = (title: string) => normalizeTitle(baseTitle(title));

const featureColumns = {
  id: videos.id,
  title: videos.title,
  categoryId: videos.categoryId,
  genres: videos.genres,
  actors: sql<string | null>`coalesce(${videos.actors}, ${videos.tmdbCast})`,
  director: videos.director,
  area: videos.area,
  year: videos.year,
  rating: videos.rating,
};
type FeatureRow = {
  id: number;
  title: string;
  categoryId: number | null;
  genres: string | null;
  actors: string | null;
  director: string | null;
  area: string | null;
  year: number | null;
  rating: number | null;
};

export function features(r: FeatureRow): Features {
  const director = tokens(r.director, 3);
  // 只看前 8 位演员：主演才有参考价值
  const people = new Set([...director, ...tokens(r.actors, 8)]);
  return {
    id: r.id,
    title: r.title,
    categoryId: r.categoryId,
    genres: tokens(r.genres, 8),
    people,
    director,
    area: r.area?.trim() || null,
    year: r.year,
    rating: r.rating,
    stem: stemOf(r.title),
  };
}

const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};

/**
 * 两部影片有多像（不含评分加成）：
 * 类型 Jaccard × 4、共同的导演 / 主演每人 2 分（最多 3 人，导演多 1 分）、同一部剧的其他季 3 分、
 * 同分类 1.5 分、同地区 0.5 分、年份越近越多（最多 0.5 分）。
 */
export function similarity(a: Features, b: Features): number {
  let s = 0;
  const g = overlap(a.genres, b.genres);
  if (g) s += (4 * g) / (a.genres.size + b.genres.size - g);
  const p = overlap(a.people, b.people);
  s += 2 * Math.min(3, p) + overlap(a.director, b.director);
  if (a.stem && a.stem === b.stem) s += 3;
  if (a.categoryId != null && a.categoryId === b.categoryId) s += 1.5;
  if (a.area && a.area === b.area) s += 0.5;
  if (a.year != null && b.year != null) s += 0.5 * Math.max(0, 1 - Math.abs(a.year - b.year) / 6);
  return s;
}

/** 至少这么像才推荐：比如同分类 + 一半类型相同，或者同分类 + 一位共同主演 */
export const MIN_SIMILARITY = 3;
const ratingBonus = (f: Features) => 0.3 * ((f.rating ?? 6) / 10);

export type SeedKind = 'watch' | 'follow' | 'fav';
export interface Seed {
  f: Features;
  weight: number;
  kind: SeedKind;
}

/** 按种子影片给候选打分：加权平均相似度，理由取贡献最大的那部；同一部剧只推一季，同一个理由最多 3 部 */
export function rankForYou(seeds: Seed[], pool: Features[], limit: number) {
  const total = seeds.reduce((a, s) => a + s.weight, 0) || 1;
  const scored: { f: Features; score: number; by: Seed }[] = [];
  for (const c of pool) {
    let sum = 0;
    let best = 0;
    let by: Seed | null = null;
    for (const s of seeds) {
      const sim = similarity(s.f, c);
      if (sim < MIN_SIMILARITY) continue;
      sum += s.weight * sim;
      if (s.weight * sim > best) {
        best = s.weight * sim;
        by = s;
      }
    }
    if (by) scored.push({ f: c, score: sum / total + ratingBonus(c), by });
  }
  scored.sort((a, b) => b.score - a.score || b.f.id - a.f.id);
  const out: typeof scored = [];
  const stems = new Set<string>();
  const perSeed = new Map<number, number>();
  for (const x of scored) {
    if (stems.has(x.f.stem)) continue;
    const n = perSeed.get(x.by.f.id) ?? 0;
    if (n >= 3) continue;
    stems.add(x.f.stem);
    perSeed.set(x.by.f.id, n + 1);
    out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 出现在候选池里太多影片上的人名（占位符、或者资源站把同一串人名填给了一大批片子）不算“共同主创”：
 * 超过 8 部且超过候选池的 5% 就忽略。返回去掉这些人名后的新特征。
 */
export function withoutCommonPeople<T extends { f: Features }>(
  probe: T[],
  pool: Features[],
): { probe: T[]; pool: Features[] } {
  const df = new Map<string, number>();
  for (const c of pool) for (const p of c.people) df.set(p, (df.get(p) ?? 0) + 1);
  const limit = Math.max(8, pool.length * 0.05);
  const common = new Set([...df].filter(([, n]) => n > limit).map(([p]) => p));
  if (!common.size) return { probe, pool };
  const strip = (f: Features): Features => ({
    ...f,
    people: new Set([...f.people].filter((p) => !common.has(p))),
    director: new Set([...f.director].filter((p) => !common.has(p))),
  });
  return { probe: probe.map((x) => ({ ...x, f: strip(x.f) })), pool: pool.map(strip) };
}

const reasonText = (s: Seed) => `${{ watch: '看过', follow: '在追', fav: '收藏了' }[s.kind]}《${s.f.title}》`;

/** 候选池最多取这么多部（按更新时间） */
const POOL = 1500;
const SIMILAR_TTL_MS = 10 * 60_000;
const FOR_YOU_TTL_MS = 15 * 60_000;
const MAX_SEEDS = 30;

export class RecommendService {
  private readonly similarCache: TtlLruCache<string, VideoCard[]>;
  private readonly forYouCache: TtlLruCache<string, RecommendItem[]>;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly people: UserLookup,
    now?: () => number,
  ) {
    this.now = now ?? Date.now;
    this.similarCache = new TtlLruCache<string, VideoCard[]>({ maxSize: 500, ttlMs: SIMILAR_TTL_MS, now: this.now });
    this.forYouCache = new TtlLruCache<string, RecommendItem[]>({ maxSize: 200, ttlMs: FOR_YOU_TTL_MS, now: this.now });
  }

  /** 至少有一个类型 / 人名 / 片名对得上的候选，最近更新的在前 */
  private async pool(probe: Features[], extra: SQL[], hidden: string[]): Promise<Features[]> {
    const weight = new Map<string, number>();
    for (const f of probe) for (const t of [...f.genres, ...f.people]) weight.set(t, (weight.get(t) ?? 0) + 1);
    const top = [...weight.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([t]) => `%${escapeLike(t)}%`);
    const stems = [...new Set(probe.map((f) => f.stem).filter(Boolean))].slice(0, 30).map((s) => `${escapeLike(s)}%`);
    const any = (col: SQL | AnyColumn, pats: string[]) =>
      sql`${col} ilike any (array[${sql.join(
        pats.map((p) => sql`${p}`),
        sql`, `,
      )}]::text[])`;
    const match: SQL[] = [];
    if (top.length) {
      match.push(
        any(videos.genres, top),
        any(videos.actors, top),
        and(isNull(videos.actors), any(videos.tmdbCast, top))!,
        any(videos.director, top),
      );
    }
    if (stems.length) match.push(any(videos.titleNorm, stems));
    const cats = [...new Set(probe.map((f) => f.categoryId).filter((c): c is number => c != null))];
    if (!match.length && cats.length) match.push(inArray(videos.categoryId, cats));
    if (!match.length) return [];
    const rows = await this.db
      .select(featureColumns)
      .from(videos)
      .where(and(hasEnabledSource, notHidden(hidden), or(...match), ...extra))
      .orderBy(desc(videos.updatedAt))
      .limit(POOL);
    return rows.map(features);
  }

  private async cards(ids: number[]): Promise<Map<number, VideoCard>> {
    if (!ids.length) return new Map();
    const rows = await this.db.select(cardColumns).from(videos).where(inArray(videos.id, ids));
    return new Map(rows.map((r) => [r.id, toCard(r)]));
  }

  /** 详情页“相似影片” */
  async similar(videoId: number, userKey: string, limit = 12): Promise<VideoCard[]> {
    const hidden = await this.people.hiddenCategories(userKey);
    const ck = `${videoId}|${[...hidden].sort().join()}`;
    const hit = this.similarCache.get(ck);
    if (hit) return hit;

    const [row] = await this.db.select(featureColumns).from(videos).where(eq(videos.id, videoId));
    if (!row) return [];
    const raw = await this.pool([features(row)], [ne(videos.id, videoId)], hidden);
    const { probe, pool } = withoutCommonPeople([{ f: features(row) }], raw);
    const target = probe[0]!.f;
    const ranked = pool
      .map((c) => ({ c, sim: similarity(target, c) }))
      .filter((x) => x.sim >= MIN_SIMILARITY)
      .sort((a, b) => b.sim + ratingBonus(b.c) - (a.sim + ratingBonus(a.c)) || b.c.id - a.c.id)
      .slice(0, limit);
    const cards = await this.cards(ranked.map((x) => x.c.id));
    const items = ranked.map((x) => cards.get(x.c.id)).filter((c): c is VideoCard => !!c);

    this.similarCache.set(ck, items);
    return items;
  }

  /** 种子：看得多的、在追的、收藏的影片，按权重取前 30 部 */
  private async seeds(userKey: string): Promise<Seed[]> {
    const [watched, history, followed, faved] = await Promise.all([
      this.db
        .select({ id: watchDays.videoId, sec: sql<number>`sum(${watchDays.seconds})::float8` })
        .from(watchDays)
        .where(eq(watchDays.userKey, userKey))
        .groupBy(watchDays.videoId),
      this.db
        .select({ id: watchHistory.videoId, sec: watchHistory.positionSec })
        .from(watchHistory)
        .where(eq(watchHistory.userKey, userKey)),
      this.db.select({ id: subscriptions.videoId }).from(subscriptions).where(eq(subscriptions.userKey, userKey)),
      this.db.select({ id: favorites.videoId }).from(favorites).where(eq(favorites.userKey, userKey)),
    ]);
    const sec = new Map<number, number>();
    for (const r of [...watched, ...history]) sec.set(r.id, Math.max(sec.get(r.id) ?? 0, Number(r.sec) || 0));
    const follow = new Set(followed.map((r) => r.id));
    const fav = new Set(faved.map((r) => r.id));
    const all = new Set([...sec.keys(), ...follow, ...fav]);
    const weighted = [...all]
      .map((id) => {
        const s = sec.get(id) ?? 0;
        const weight = Math.log1p(s / 600) + (follow.has(id) ? 1.5 : 0) + (fav.has(id) ? 1 : 0);
        const kind: SeedKind = s >= 60 ? 'watch' : follow.has(id) ? 'follow' : 'fav';
        return { id, weight, kind };
      })
      .filter((s) => s.weight > 0)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, MAX_SEEDS);
    if (!weighted.length) return [];
    const rows = await this.db
      .select(featureColumns)
      .from(videos)
      .where(
        inArray(
          videos.id,
          weighted.map((s) => s.id),
        ),
      );
    const byId = new Map(rows.map((r) => [r.id, features(r)]));
    return weighted.flatMap((s) => {
      const f = byId.get(s.id);
      return f ? [{ f, weight: s.weight, kind: s.kind }] : [];
    });
  }

  /** 首页“为你推荐”：排除看过、在追和收藏的 */
  async forYou(userKey: string, limit = 12): Promise<RecommendItem[]> {
    const hit = this.forYouCache.get(userKey);
    if (hit) return hit;
    const seeds = await this.seeds(userKey);
    let items: RecommendItem[] = [];
    if (seeds.length) {
      const hidden = await this.people.hiddenCategories(userKey);
      const notMine = sql`not exists (select 1 from ${watchHistory} h where h.video_id = ${videos.id} and h.user_key = ${userKey})
        and not exists (select 1 from ${watchDays} d where d.video_id = ${videos.id} and d.user_key = ${userKey})
        and not exists (select 1 from ${subscriptions} s where s.video_id = ${videos.id} and s.user_key = ${userKey})
        and not exists (select 1 from ${favorites} f where f.video_id = ${videos.id} and f.user_key = ${userKey})`;
      const raw = await this.pool(
        seeds.map((s) => s.f),
        [notMine],
        hidden,
      );
      const { probe, pool } = withoutCommonPeople(seeds, raw);
      const ranked = rankForYou(probe, pool, limit);
      const cards = await this.cards(ranked.map((x) => x.f.id));
      items = ranked.flatMap((x) => {
        const video = cards.get(x.f.id);
        return video ? [{ video, reason: reasonText(x.by) }] : [];
      });
    }
    this.forYouCache.set(userKey, items);
    return items;
  }

  /** 观看记录、收藏、追剧变了以后让“为你推荐”重新算 */
  forget(userKey: string) {
    this.forYouCache.delete(userKey);
  }

  /** 影片合并、拆分或删源后清空所有推荐缓存 */
  clearAll() {
    this.similarCache.clear();
    this.forYouCache.clear();
  }
}
