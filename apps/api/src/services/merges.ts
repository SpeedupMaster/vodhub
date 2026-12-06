import { createHash } from 'node:crypto';
import {
  type MergeBatchResult,
  type MergeCandidateItem,
  type MergeCandidateList,
  type MergeMode,
  type MergeScanResult,
  type MergeSettings,
  type MergeSide,
  normalizeTitle,
  seasonOf,
  titleSimilarity,
} from '@vodhub/shared';
import { and, asc, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { chunk } from '../db/batch.ts';
import type { Db } from '../db/client.ts';
import { categories, mergeCandidates, sources, videoSources, videos } from '../db/schema.ts';
import type { SettingsService } from './settings.ts';
import {
  classifyMergeSafety,
  cleanDoubanId,
  cleanMetaValue,
  extractPeopleSet,
  hasMatchingHighEpisodes,
  planMergedMetadata,
  splitTrailingYear,
  stripMediumSuffixNorm,
  stripSeasonOneNorm,
} from './video-merge-plan.ts';
import { VideoAdminError, type VideosAdminService } from './videos-admin.ts';

/** 综合分达到这个值才进入待确认队列 */
export const MERGE_SUGGEST_SCORE = 0.6;
const SCAN_BATCH = 200;
const SCAN_MAX_PER_RUN = 2000;

type VideoRow = Pick<
  typeof videos.$inferSelect,
  'id' | 'title' | 'titleNorm' | 'titlePinyin' | 'year' | 'categoryId' | 'director' | 'actors' | 'doubanId'
> &
  Partial<Pick<typeof videos.$inferSelect, 'latestEp' | 'tmdbStatus' | 'tmdbId'>>;

const people = (s: string | null) => extractPeopleSet(s);

const validDouban = (s: string | null) => cleanDoubanId(s);

const isTmdbMatched = (v: Pick<VideoRow, 'tmdbStatus' | 'tmdbId'>) =>
  (v.tmdbStatus === 'matched' || v.tmdbStatus === 'manual') && v.tmdbId != null;

function buildPosterUrl(v: Pick<typeof videos.$inferSelect, 'id' | 'poster' | 'tmdbPoster'>): string | null {
  if (!v.poster && !v.tmdbPoster) return null;
  const hash = createHash('md5')
    .update(`${v.poster ?? ''}|${v.tmdbPoster ?? ''}`)
    .digest('hex')
    .slice(0, 8);
  return `/api/img/poster/${v.id}?v=${hash}`;
}

function cleanDescription(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const plain = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleanMetaValue(plain);
}

/**
 * 计算两部影片是同一部的可能性。返回 null 表示肯定不是（不同季、不同豆瓣 ID、不同 TMDB ID）。
 * a 是新出现的影片，b 是已有影片。
 */
export function scorePair(a: VideoRow, b: VideoRow): { score: number; title: number; reasons: string[] } | null {
  const reasons: string[] = [];
  const da = validDouban(a.doubanId);
  const db = validDouban(b.doubanId);
  if (da && db) {
    if (da !== db) return null;
    return { score: 1, title: 1, reasons: ['豆瓣 ID 相同'] };
  }

  if (isTmdbMatched(a) && isTmdbMatched(b) && a.tmdbId !== b.tmdbId) return null;

  const sa = seasonOf(a.titleNorm);
  const sb = seasonOf(b.titleNorm);
  if (sa != null && sb != null && sa !== sb) return null;

  let title = titleSimilarity(a.title, b.title);
  const aSplit = splitTrailingYear(a.title);
  const bSplit = splitTrailingYear(b.title);
  const aYearBase = normalizeTitle(aSplit.base);
  const bYearBase = normalizeTitle(bSplit.base);
  const trailingYearMatch =
    (aSplit.year != null || bSplit.year != null) &&
    !(aSplit.year != null && bSplit.year != null && aSplit.year !== bSplit.year) &&
    aYearBase.length > 0 &&
    aYearBase === bYearBase &&
    [...aYearBase].length >= 2;

  const seasonOneMatch =
    ((sa === 1 && sb == null) || (sb === 1 && sa == null)) &&
    stripSeasonOneNorm(a.titleNorm) === stripSeasonOneNorm(b.titleNorm);

  const aMed = stripMediumSuffixNorm(a.titleNorm);
  const bMed = stripMediumSuffixNorm(b.titleNorm);
  const mediumSuffixMatch = (aMed !== a.titleNorm || bMed !== b.titleNorm) && aMed === bMed;

  if (a.titleNorm === b.titleNorm) {
    title = 1;
    reasons.push('片名去后缀后一致');
  } else if (trailingYearMatch) {
    title = Math.max(title, 0.96);
    reasons.push('片名去末尾年份后一致');
  } else if (seasonOneMatch) {
    title = Math.max(title, 0.95);
    reasons.push('片名去第一季后一致');
  } else if (mediumSuffixMatch) {
    title = Math.max(title, 0.92);
    reasons.push('片名去形态后缀后一致');
  } else if (a.titlePinyin && a.titlePinyin === b.titlePinyin) {
    title = Math.max(title, 0.9);
    reasons.push('片名拼音相同（繁简或同音字）');
  } else {
    const [short, long] =
      a.titleNorm.length <= b.titleNorm.length ? [a.titleNorm, b.titleNorm] : [b.titleNorm, a.titleNorm];
    const sLen = [...short].length;
    const lLen = [...long].length;
    const ratio = lLen > 0 ? sLen / lLen : 0;
    const isTightPartial =
      long.includes(short) && ((sLen >= 3 && ratio >= 0.6) || (sLen >= 2 && lLen - sLen <= 2 && ratio >= 0.5));
    if (isTightPartial) {
      title = Math.max(title, Math.min(0.75, Math.max(0.55, ratio)));
      reasons.push('片名部分匹配');
    } else {
      reasons.push(`片名相似 ${title.toFixed(2)}`);
    }
  }

  let year = 0.6;
  let yearDiff: number | null = null;
  if (a.year != null && b.year != null) {
    yearDiff = Math.abs(a.year - b.year);
    year = yearDiff === 0 ? 1 : yearDiff === 1 ? 0.8 : yearDiff === 2 ? 0.4 : 0;
    reasons.push(yearDiff === 0 ? '年份一致' : `年份相差 ${yearDiff} 年`);
  } else reasons.push('缺少年份');

  const pa = new Set([...people(a.director), ...people(a.actors)]);
  const pb = new Set([...people(b.director), ...people(b.actors)]);
  let crew = 0.5;
  if (pa.size && pb.size) {
    const common = [...pa].filter((x) => pb.has(x));
    crew = common.length ? 1 : 0;
    reasons.push(common.length ? `导演或主演有交集（${common.slice(0, 2).join('、')}）` : '导演和主演都没有交集');
  } else reasons.push('缺少导演主演信息');

  const sameCategory = a.categoryId != null && b.categoryId != null && a.categoryId === b.categoryId;
  const highEpMatch = sameCategory && title >= 0.9 && hasMatchingHighEpisodes(a.latestEp, b.latestEp);
  if (highEpMatch) {
    reasons.push(a.latestEp === b.latestEp ? `同为 ${a.latestEp} 集` : `集数相近（${a.latestEp} / ${b.latestEp} 集）`);
  }

  // 长篇连载（动漫/综艺/剧集）常见“首播年 vs 更新年”偏差：在同分类+片名等价+演职员或高集数佐证时缓和年份惩罚
  if (
    yearDiff != null &&
    yearDiff >= 2 &&
    yearDiff <= 5 &&
    sameCategory &&
    title >= 0.9 &&
    (crew === 1 || highEpMatch)
  ) {
    year = Math.max(year, 0.7);
  }

  let score = 0.6 * title + 0.2 * year + 0.2 * crew;
  if ((sa == null) !== (sb == null) && (sa ?? sb)! >= 2) {
    score *= 0.7;
    reasons.push('疑似不同季');
  }
  if (a.categoryId != null && b.categoryId != null && a.categoryId !== b.categoryId) {
    score *= 0.9;
    reasons.push('分类不同');
  }
  return { score: Math.round(score * 100) / 100, title, reasons };
}

/** 生成可用于 B-Tree 索引精确命中的短片名候选，取代全表反向 LIKE 扫描 */
function reverseTitleCandidates(v: Pick<VideoRow, 'title' | 'titleNorm'>): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    if (s) out.add(s);
  };
  add(v.titleNorm);
  add(normalizeTitle(splitTrailingYear(v.title).base));
  add(stripSeasonOneNorm(v.titleNorm));
  add(stripMediumSuffixNorm(v.titleNorm));

  const chars = [...v.titleNorm];
  const len = chars.length;
  if (len >= 2 && len <= 20) {
    const minLen = len <= 4 ? 2 : Math.ceil(len * 0.6);
    for (let k = minLen; k < len; k++) {
      for (let i = 0; i <= len - k; i++) {
        out.add(chars.slice(i, i + k).join(''));
      }
    }
  }
  return [...out];
}

/**
 * 待确认合并队列：采集时只自动合并“规范化片名相同 + 年份接近”的影片，
 * 片名相似但不完全一样、年份差得多、繁简不同等情况交给管理员确认。
 */
export class MergeService {
  private scanQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private db: Db,
    private settings: SettingsService,
    private videosAdmin: VideosAdminService,
  ) {}

  private cols = {
    id: videos.id,
    title: videos.title,
    titleNorm: videos.titleNorm,
    titlePinyin: videos.titlePinyin,
    year: videos.year,
    categoryId: videos.categoryId,
    director: videos.director,
    actors: videos.actors,
    doubanId: videos.doubanId,
    latestEp: videos.latestEp,
    tmdbStatus: videos.tmdbStatus,
    tmdbId: videos.tmdbId,
  };

  /** 清理已因规则升级、同源重合或硬冲突而失效的待确认记录 */
  async pruneStalePending(): Promise<number> {
    const rows = await this.db
      .select({ id: mergeCandidates.id, videoId: mergeCandidates.videoId, targetId: mergeCandidates.targetId })
      .from(mergeCandidates)
      .where(eq(mergeCandidates.status, 'pending'));
    if (rows.length === 0) return 0;

    const ids = [...new Set(rows.flatMap((r) => [r.videoId, r.targetId]))];
    const videoMap = new Map<number, VideoRow>();
    const sourceSets = new Map<number, Set<number>>();
    for (const batch of chunk(ids)) {
      const [vs, srcs] = await Promise.all([
        this.db.select(this.cols).from(videos).where(inArray(videos.id, batch)),
        this.db
          .select({ videoId: videoSources.videoId, sourceId: videoSources.sourceId })
          .from(videoSources)
          .where(inArray(videoSources.videoId, batch)),
      ]);
      for (const v of vs) videoMap.set(v.id, v);
      for (const s of srcs) {
        let set = sourceSets.get(s.videoId);
        if (!set) {
          set = new Set<number>();
          sourceSets.set(s.videoId, set);
        }
        set.add(s.sourceId);
      }
    }

    const toDelete: number[] = [];
    for (const r of rows) {
      const v = videoMap.get(r.videoId);
      const t = videoMap.get(r.targetId);
      if (!v || !t) {
        toDelete.push(r.id);
        continue;
      }
      const vSrcs = sourceSets.get(r.videoId);
      const tSrcs = sourceSets.get(r.targetId);
      const sharedSource = Boolean(vSrcs && tSrcs && [...vSrcs].some((sid) => tSrcs.has(sid)));
      if (sharedSource) {
        toDelete.push(r.id);
        continue;
      }
      const live = scorePair(v, t);
      if (!live || live.score < MERGE_SUGGEST_SCORE || live.title < 0.5) {
        toDelete.push(r.id);
      }
    }

    for (const batch of chunk(toDelete)) {
      await this.db.delete(mergeCandidates).where(inArray(mergeCandidates.id, batch));
    }
    return toDelete.length;
  }

  getSettings(): Promise<MergeSettings> {
    return this.settings.mergeSettings();
  }

  updateSettings(patch: Partial<MergeSettings>): Promise<MergeSettings> {
    return this.settings.setMergeSettings(patch);
  }

  /** 将当前待确认队列中所有高置信安全项（safe && !stale）按智能互补规则自动合并 */
  async autoMergeSafeCandidates(maxRounds = 5): Promise<number> {
    let totalMerged = 0;
    for (let round = 0; round < maxRounds; round++) {
      const { items } = await this.list(200);
      const safeIds = items.filter((i) => i.safe && !i.stale).map((i) => i.id);
      if (safeIds.length === 0) break;
      const res = await this.resolveBatch(safeIds, 'merge', 'smart');
      totalMerged += res.merged;
      if (res.merged === 0) break;
    }
    return totalMerged;
  }

  /** 先清理失效待确认项，再扫描上次之后新增的影片（串行防游标竞态）；autoMerge 且开关开启时自动智能合并全部安全项 */
  scan(opts: { autoMerge?: boolean; signal?: AbortSignal } = {}): Promise<MergeScanResult> {
    const run = this.scanQueue.then(() => this.doScan(opts));
    this.scanQueue = run.catch(() => {});
    return run;
  }

  private async doScan(opts: { autoMerge?: boolean; signal?: AbortSignal }): Promise<MergeScanResult> {
    if (opts.signal?.aborted) return { scanned: 0, found: 0, cleaned: 0, autoMerged: 0 };
    const cleaned = await this.pruneStalePending();
    let cursor = await this.settings.mergeScanCursor();
    let scanned = 0;
    let found = 0;
    while (scanned < SCAN_MAX_PER_RUN) {
      if (opts.signal?.aborted) break;
      const batch = await this.db
        .select(this.cols)
        .from(videos)
        .where(gt(videos.id, cursor))
        .orderBy(asc(videos.id))
        .limit(SCAN_BATCH);
      if (batch.length === 0) break;
      for (const v of batch) {
        if (opts.signal?.aborted) break;
        found += await this.findFor(v);
        scanned++;
        cursor = v.id;
      }
      await this.settings.setMergeScanCursor(cursor);
    }
    let autoMerged = 0;
    if (!opts.signal?.aborted && opts.autoMerge && (await this.settings.mergeSettings()).autoMergeSafe) {
      autoMerged = await this.autoMergeSafeCandidates();
    }
    return { scanned, found, cleaned, autoMerged };
  }

  /** 为一部影片找疑似重复的更早影片 */
  async findFor(v: VideoRow): Promise<number> {
    if (!v.titleNorm) return 0;
    const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const exact = reverseTitleCandidates(v);
    const conds = [
      exact.length === 1 ? eq(videos.titleNorm, exact[0]!) : inArray(videos.titleNorm, exact),
      sql`${videos.titleNorm} like ${like(v.titleNorm)}`,
    ];
    if ([...v.titleNorm].length > 20) {
      conds.push(sql`${videos.titleNorm} % ${v.titleNorm}`);
    }
    if (v.titlePinyin) {
      conds.push(
        and(
          sql`${videos.titlePinyin} % ${v.titlePinyin}`,
          sql`similarity(${videos.titlePinyin}, ${v.titlePinyin}) >= 0.5`,
        )!,
      );
    }
    const doubanId = validDouban(v.doubanId);
    if (doubanId) conds.push(eq(videos.doubanId, doubanId));

    const others = await this.db
      .select(this.cols)
      .from(videos)
      .where(and(sql`${videos.id} < ${v.id}`, or(...conds)))
      .orderBy(desc(v.titlePinyin ? sql`similarity(${videos.titlePinyin}, ${v.titlePinyin})` : videos.id))
      .limit(20);
    if (others.length === 0) return 0;

    // 已经处理过的配对、同一个源里的两个条目（资源站里本来就是两部）不再提示
    const ids = others.map((o) => o.id);
    const [known, mySources, theirSources] = await Promise.all([
      this.db
        .select({ a: mergeCandidates.videoId, b: mergeCandidates.targetId })
        .from(mergeCandidates)
        .where(
          or(
            and(eq(mergeCandidates.videoId, v.id), inArray(mergeCandidates.targetId, ids)),
            and(eq(mergeCandidates.targetId, v.id), inArray(mergeCandidates.videoId, ids)),
          ),
        ),
      this.db.select({ s: videoSources.sourceId }).from(videoSources).where(eq(videoSources.videoId, v.id)),
      this.db
        .select({ v: videoSources.videoId, s: videoSources.sourceId })
        .from(videoSources)
        .where(inArray(videoSources.videoId, ids)),
    ]);
    const seen = new Set(known.flatMap((k) => [k.a, k.b]));
    const mine = new Set(mySources.map((r) => r.s));

    let added = 0;
    for (const o of others) {
      if (seen.has(o.id)) continue;
      if (theirSources.some((r) => r.v === o.id && mine.has(r.s))) continue;
      const r = scorePair(v, o);
      if (!r || r.score < MERGE_SUGGEST_SCORE || r.title < 0.5) continue;
      const rows = await this.db
        .insert(mergeCandidates)
        .values({ videoId: v.id, targetId: o.id, score: r.score, reasons: r.reasons })
        .onConflictDoNothing()
        .returning({ id: mergeCandidates.id });
      added += rows.length;
    }
    return added;
  }

  async pendingCount() {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(mergeCandidates)
      .where(eq(mergeCandidates.status, 'pending'));
    return row?.n ?? 0;
  }

  async list(limit = 200): Promise<MergeCandidateList> {
    const rows = await this.db
      .select()
      .from(mergeCandidates)
      .where(eq(mergeCandidates.status, 'pending'))
      .orderBy(desc(mergeCandidates.score), desc(mergeCandidates.id))
      .limit(limit);
    const ids = [...new Set(rows.flatMap((r) => [r.videoId, r.targetId]))];
    const videoRows = new Map<number, typeof videos.$inferSelect>();
    const sides = new Map<number, MergeSide>();
    const weights = new Map<number, number>();
    const sourceIdsByVideo = new Map<number, Set<number>>();
    const slugById = new Map<number, string>();
    const nameById = new Map<number, string>();

    if (ids.length) {
      const [cats, vs, srcs] = await Promise.all([
        this.db.select({ id: categories.id, slug: categories.slug, name: categories.name }).from(categories),
        this.db.select().from(videos).where(inArray(videos.id, ids)),
        this.db
          .select({
            videoId: videoSources.videoId,
            sourceId: videoSources.sourceId,
            name: sources.name,
            remoteTitle: videoSources.remoteTitle,
            weight: sources.weight,
          })
          .from(videoSources)
          .innerJoin(sources, eq(sources.id, videoSources.sourceId))
          .where(inArray(videoSources.videoId, ids)),
      ]);
      for (const c of cats) {
        slugById.set(c.id, c.slug);
        nameById.set(c.id, c.name);
      }
      for (const s of srcs) {
        weights.set(s.videoId, Math.max(weights.get(s.videoId) ?? 0, s.weight));
        let set = sourceIdsByVideo.get(s.videoId);
        if (!set) {
          set = new Set<number>();
          sourceIdsByVideo.set(s.videoId, set);
        }
        set.add(s.sourceId);
      }
      for (const v of vs) {
        videoRows.set(v.id, v);
        sides.set(v.id, {
          id: v.id,
          title: v.title,
          year: v.year,
          area: v.area,
          category: v.categoryId != null ? (nameById.get(v.categoryId) ?? null) : null,
          director: v.director,
          actors: v.actors,
          latestEp: v.latestEp,
          totalEps: v.totalEps,
          doubanId: v.doubanId,
          sources: srcs
            .filter((s) => s.videoId === v.id)
            .map((s) => (s.remoteTitle === v.title ? s.name : `${s.name}（${s.remoteTitle}）`)),
          poster: buildPosterUrl(v),
          description: cleanDescription(v.tmdbOverview) ?? cleanDescription(v.description),
          remarks: cleanMetaValue(v.remarks),
          isFinished: v.isFinished,
          rating: v.rating,
          tmdb: isTmdbMatched(v) && v.tmdbId != null ? { id: v.tmdbId, type: v.tmdbType, title: v.tmdbTitle } : null,
        });
      }
    }

    const items: MergeCandidateItem[] = rows
      .filter((r) => videoRows.has(r.videoId) && videoRows.has(r.targetId))
      .map((r) => {
        const videoRow = videoRows.get(r.videoId)!;
        const targetRow = videoRows.get(r.targetId)!;
        const vSrcs = sourceIdsByVideo.get(r.videoId);
        const tSrcs = sourceIdsByVideo.get(r.targetId);
        const sharedSource = Boolean(vSrcs && tSrcs && [...vSrcs].some((sid) => tSrcs.has(sid)));
        const live = scorePair(videoRow, targetRow);
        const liveScore = live ? live.score : 0;
        const liveReasons = live ? live.reasons : ['豆瓣 ID、TMDB 或季数已产生冲突'];
        const stale = sharedSource || !live || live.score < MERGE_SUGGEST_SCORE || live.title < 0.5;
        const rawSafety = classifyMergeSafety({
          score: live ? live.score : null,
          reasons: liveReasons,
          target: targetRow,
          video: videoRow,
        });
        const cautionReasons = sharedSource
          ? ['两条目已包含同一采集源，疑似误报', ...rawSafety.cautionReasons]
          : rawSafety.cautionReasons;
        const safe = !stale && rawSafety.safe;

        const targetWeight = weights.get(targetRow.id) ?? 0;
        const fromWeight = weights.get(videoRow.id) ?? 0;
        const planKeepTarget = planMergedMetadata(targetRow, videoRow, {
          slugById,
          nameById,
          targetWeight,
          fromWeight,
        });
        const planKeepVideo = planMergedMetadata(videoRow, targetRow, {
          slugById,
          nameById,
          targetWeight: fromWeight,
          fromWeight: targetWeight,
        });

        return {
          id: r.id,
          score: liveScore,
          reasons: liveReasons,
          safe,
          cautionReasons,
          stale,
          preview: planKeepTarget.preview,
          previewKeepVideo: planKeepVideo.preview,
          createdAt: r.createdAt.toISOString(),
          video: sides.get(r.videoId)!,
          target: sides.get(r.targetId)!,
        };
      })
      .sort((a, b) => {
        if (Boolean(a.stale) !== Boolean(b.stale)) return a.stale ? 1 : -1;
        if (a.safe !== b.safe) return a.safe ? -1 : 1;
        if (b.score !== a.score) return b.score - a.score;
        return b.id - a.id;
      });
    const [pending, ms] = await Promise.all([this.pendingCount(), this.settings.mergeSettings()]);
    return { items, pending, autoMergeSafe: ms.autoMergeSafe };
  }

  /**
   * merge：把新影片并入已有影片（keep = 'video' 时反过来，保留新影片）；reject：确认不是同一部，以后不再提示。
   * 候选状态更新与影片合并在同一个事务内原子完成，避免并发重复合并或失败后卡在 merged 状态。
   */
  async resolve(
    id: number,
    action: 'merge' | 'reject',
    keep: 'target' | 'video' = 'target',
    mode: MergeMode = 'smart',
  ) {
    const result = await this.db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      const [c] = await tx
        .update(mergeCandidates)
        .set({ status: action === 'reject' ? 'rejected' : 'merged', resolvedAt: new Date() })
        .where(and(eq(mergeCandidates.id, id), eq(mergeCandidates.status, 'pending')))
        .returning();
      if (!c) {
        const [existing] = await tx
          .select({ status: mergeCandidates.status })
          .from(mergeCandidates)
          .where(eq(mergeCandidates.id, id));
        if (!existing) throw new VideoAdminError('这条待确认记录不存在（可能已经处理过）');
        throw new VideoAdminError('这条记录已经处理过了');
      }
      if (action === 'reject') {
        return { ok: true as const, videoId: null };
      }
      const [targetId, fromId] = keep === 'target' ? [c.targetId, c.videoId] : [c.videoId, c.targetId];
      await this.videosAdmin.mergeInTx(tx, targetId, fromId, { mode });
      return { ok: true as const, videoId: targetId };
    });
    if (action === 'merge') this.videosAdmin.notifyChanged();
    return result;
  }

  /** 批量处理待确认候选：逐条独立事务，因连锁合并已失效或目标变更后产生硬冲突的记录自动跳过计入 skipped */
  async resolveBatch(ids: number[], action: 'merge' | 'reject', mode: MergeMode = 'smart'): Promise<MergeBatchResult> {
    const uniqueIds = [...new Set(ids)];
    let merged = 0;
    let rejected = 0;
    let skipped = 0;
    const failed: { id: number; error: string }[] = [];
    const mutatedTargets = new Set<number>();

    for (const id of uniqueIds) {
      const [c] = await this.db.select().from(mergeCandidates).where(eq(mergeCandidates.id, id));
      if (!c || c.status !== 'pending') {
        skipped++;
        continue;
      }
      if (action === 'merge') {
        const pair = await this.db
          .select()
          .from(videos)
          .where(inArray(videos.id, [c.targetId, c.videoId]));
        const targetRow = pair.find((v) => v.id === c.targetId);
        const videoRow = pair.find((v) => v.id === c.videoId);
        if (!targetRow || !videoRow) {
          skipped++;
          continue;
        }
        const live = scorePair(videoRow, targetRow);
        if (!live) {
          // 豆瓣 ID 或季数硬冲突
          skipped++;
          continue;
        }
        if (mutatedTargets.has(c.targetId)) {
          const safety = classifyMergeSafety({
            score: live.score,
            reasons: live.reasons,
            target: targetRow,
            video: videoRow,
          });
          if (!safety.safe) {
            skipped++;
            continue;
          }
        }
      }
      try {
        await this.resolve(id, action, 'target', mode);
        if (action === 'merge') {
          merged++;
          mutatedTargets.add(c.targetId);
        } else rejected++;
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    return { ok: true, merged, rejected, skipped, failed, pending: await this.pendingCount() };
  }
}
