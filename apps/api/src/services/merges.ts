import { seasonOf, titleSimilarity, type MergeCandidateItem, type MergeCandidateList, type MergeSide } from '@vodhub/shared';
import { and, asc, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { categories, mergeCandidates, sources, videoSources, videos } from '../db/schema.ts';
import type { SettingsService } from './settings.ts';
import { VideoAdminError, type VideosAdminService } from './videos-admin.ts';

/** 综合分达到这个值才进入待确认队列 */
export const MERGE_SUGGEST_SCORE = 0.6;
const SCAN_BATCH = 200;
const SCAN_MAX_PER_RUN = 2000;

type VideoRow = Pick<
  typeof videos.$inferSelect,
  'id' | 'title' | 'titleNorm' | 'titlePinyin' | 'year' | 'categoryId' | 'director' | 'actors' | 'doubanId'
>;

const people = (s: string | null) =>
  new Set(
    (s ?? '')
      .split(/[,，/、|;；\s]+/)
      .map((x) => x.trim())
      .filter((x) => x.length > 1 && !/^(未知|内详|不详|其他)$/.test(x)),
  );

const validDouban = (s: string | null) => (s && /^\d{5,}$/.test(s) ? s : null);

/**
 * 计算两部影片是同一部的可能性。返回 null 表示肯定不是（不同季、不同豆瓣 ID）。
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

  const sa = seasonOf(a.titleNorm);
  const sb = seasonOf(b.titleNorm);
  if (sa != null && sb != null && sa !== sb) return null;

  let title = titleSimilarity(a.title, b.title);
  if (a.titleNorm === b.titleNorm) reasons.push('片名去后缀后一致');
  else if (a.titlePinyin && a.titlePinyin === b.titlePinyin) {
    title = Math.max(title, 0.9);
    reasons.push('片名拼音相同（繁简或同音字）');
  } else {
    const [short, long] = a.titleNorm.length <= b.titleNorm.length ? [a.titleNorm, b.titleNorm] : [b.titleNorm, a.titleNorm];
    if ([...short].length >= 2 && long.includes(short)) {
      title = Math.max(title, 0.6);
      reasons.push('片名部分匹配');
    } else reasons.push(`片名相似 ${title.toFixed(2)}`);
  }

  let year = 0.6;
  if (a.year != null && b.year != null) {
    const diff = Math.abs(a.year - b.year);
    year = diff === 0 ? 1 : diff === 1 ? 0.8 : diff === 2 ? 0.4 : 0;
    reasons.push(diff === 0 ? '年份一致' : `年份相差 ${diff} 年`);
  } else reasons.push('缺少年份');

  const pa = new Set([...people(a.director), ...people(a.actors)]);
  const pb = new Set([...people(b.director), ...people(b.actors)]);
  let crew = 0.5;
  if (pa.size && pb.size) {
    const common = [...pa].filter((x) => pb.has(x));
    crew = common.length ? 1 : 0;
    reasons.push(common.length ? `导演或主演有交集（${common.slice(0, 2).join('、')}）` : '导演和主演都没有交集');
  } else reasons.push('缺少导演主演信息');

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

/**
 * 待确认合并队列：采集时只自动合并“规范化片名相同 + 年份接近”的影片，
 * 片名相似但不完全一样、年份差得多、繁简不同等情况交给管理员确认。
 */
export class MergeService {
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
  };

  /** 扫描上次之后新增的影片，和更早的影片比对；返回新加入队列的条数 */
  async scan(): Promise<{ scanned: number; found: number }> {
    let cursor = await this.settings.mergeScanCursor();
    let scanned = 0;
    let found = 0;
    while (scanned < SCAN_MAX_PER_RUN) {
      const batch = await this.db.select(this.cols).from(videos).where(gt(videos.id, cursor)).orderBy(asc(videos.id)).limit(SCAN_BATCH);
      if (batch.length === 0) break;
      for (const v of batch) found += await this.findFor(v);
      scanned += batch.length;
      cursor = batch.at(-1)!.id;
      await this.settings.setMergeScanCursor(cursor);
    }
    return { scanned, found };
  }

  /** 为一部影片找疑似重复的更早影片 */
  async findFor(v: VideoRow): Promise<number> {
    if (!v.titleNorm) return 0;
    const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const conds = [eq(videos.titleNorm, v.titleNorm), sql`${videos.titleNorm} like ${like(v.titleNorm)}`];
    if ([...v.titleNorm].length >= 2)
      conds.push(
        sql`(char_length(${videos.titleNorm}) >= 2 and ${v.titleNorm} like '%' || replace(replace(replace(${videos.titleNorm}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')`,
      );
    if (v.titlePinyin) conds.push(sql`similarity(${videos.titlePinyin}, ${v.titlePinyin}) >= 0.5`);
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
      this.db.select({ v: videoSources.videoId, s: videoSources.sourceId }).from(videoSources).where(inArray(videoSources.videoId, ids)),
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
    const [row] = await this.db.select({ n: sql<number>`count(*)::int` }).from(mergeCandidates).where(eq(mergeCandidates.status, 'pending'));
    return row?.n ?? 0;
  }

  async list(limit = 100): Promise<MergeCandidateList> {
    const rows = await this.db
      .select()
      .from(mergeCandidates)
      .where(eq(mergeCandidates.status, 'pending'))
      .orderBy(desc(mergeCandidates.score), desc(mergeCandidates.id))
      .limit(limit);
    const ids = [...new Set(rows.flatMap((r) => [r.videoId, r.targetId]))];
    const sides = new Map<number, MergeSide>();
    if (ids.length) {
      const [vs, srcs] = await Promise.all([
        this.db
          .select({
            id: videos.id,
            title: videos.title,
            year: videos.year,
            area: videos.area,
            category: categories.name,
            director: videos.director,
            actors: videos.actors,
            latestEp: videos.latestEp,
            totalEps: videos.totalEps,
            doubanId: videos.doubanId,
          })
          .from(videos)
          .leftJoin(categories, eq(categories.id, videos.categoryId))
          .where(inArray(videos.id, ids)),
        this.db
          .select({ videoId: videoSources.videoId, name: sources.name, remoteTitle: videoSources.remoteTitle })
          .from(videoSources)
          .innerJoin(sources, eq(sources.id, videoSources.sourceId))
          .where(inArray(videoSources.videoId, ids)),
      ]);
      for (const v of vs) {
        sides.set(v.id, {
          ...v,
          sources: srcs.filter((s) => s.videoId === v.id).map((s) => (s.remoteTitle === v.title ? s.name : `${s.name}（${s.remoteTitle}）`)),
        });
      }
    }
    const items: MergeCandidateItem[] = rows
      .filter((r) => sides.has(r.videoId) && sides.has(r.targetId))
      .map((r) => ({
        id: r.id,
        score: r.score,
        reasons: r.reasons,
        createdAt: r.createdAt.toISOString(),
        video: sides.get(r.videoId)!,
        target: sides.get(r.targetId)!,
      }));
    return { items, pending: await this.pendingCount() };
  }

  /**
   * merge：把新影片并入已有影片（keep = 'video' 时反过来，保留新影片）；reject：确认不是同一部，以后不再提示
   */
  async resolve(id: number, action: 'merge' | 'reject', keep: 'target' | 'video' = 'target') {
    const [c] = await this.db.select().from(mergeCandidates).where(eq(mergeCandidates.id, id));
    if (!c) throw new VideoAdminError('这条待确认记录不存在（可能已经处理过）');
    if (c.status !== 'pending') throw new VideoAdminError('这条记录已经处理过了');
    if (action === 'reject') {
      await this.db.update(mergeCandidates).set({ status: 'rejected', resolvedAt: new Date() }).where(eq(mergeCandidates.id, id));
      return { ok: true, videoId: null };
    }
    const [targetId, fromId] = keep === 'target' ? [c.targetId, c.videoId] : [c.videoId, c.targetId];
    await this.db.update(mergeCandidates).set({ status: 'merged', resolvedAt: new Date() }).where(eq(mergeCandidates.id, id));
    await this.videosAdmin.merge(targetId, fromId);
    return { ok: true, videoId: targetId };
  }
}

