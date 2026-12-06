import {
  type AdminVideoDetail,
  type AdminVideoRow,
  escapeLike,
  type MergeMode,
  normalizeTitle,
  type Paged,
  stripVersionSuffix,
} from '@vodhub/shared';
import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { titlePinyin } from '../collector/pinyin.ts';
import type { Db } from '../db/client.ts';
import {
  categories,
  episodes,
  episodeUpdates,
  favorites,
  keywordSubs,
  mergeCandidates,
  notifications,
  playLines,
  sources,
  subscriptions,
  videoPrefs,
  videoSources,
  videos,
  watchDays,
  watchHistory,
} from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { planMergedMetadata } from './video-merge-plan.ts';

export class VideoAdminError extends AppError {}

const rowColumns = {
  id: videos.id,
  title: videos.title,
  year: videos.year,
  category: categories.name,
  latestEp: videos.latestEp,
  updatedAt: videos.updatedAt,
  sourceCount: sql<number>`(select count(*)::int from ${videoSources} vs where vs.video_id = "videos"."id")`,
};

/** 重新计算最新集数（合并 / 拆分后） */
async function recomputeLatest(db: Db, videoId: number) {
  const [agg] = (await db
    .select({ latest: sql<number | null>`max(coalesce(${episodes.epNo}, ${episodes.sort} + 1))::int` })
    .from(episodes)
    .innerJoin(playLines, eq(playLines.id, episodes.lineId))
    .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
    .where(eq(videoSources.videoId, videoId))) as [{ latest: number | null }];
  await db.update(videos).set({ latestEp: agg.latest }).where(eq(videos.id, videoId));
}

/** 后台影片管理：搜索、合并、拆分 */
export class VideosAdminService {
  private readonly changeListeners: (() => void)[] = [];

  constructor(
    private db: Db,
    onChanged?: () => void,
  ) {
    if (onChanged) this.changeListeners.push(onChanged);
  }

  /** 影片合并或拆分后触发回调（供上层清理缓存） */
  onChange(fn: () => void) {
    this.changeListeners.push(fn);
  }

  private emitChange() {
    for (const fn of this.changeListeners) fn();
  }

  /** 供跨服务事务在提交后触发缓存失效回调 */
  notifyChanged() {
    this.emitChange();
  }

  async list(q: string, page: number, pageSize: number): Promise<Paged<AdminVideoRow>> {
    const text = q.trim();
    const where = text
      ? /^\d+$/.test(text)
        ? eq(videos.id, Number(text))
        : or(
            ilike(videos.title, `%${escapeLike(text)}%`),
            ilike(videos.titleInitials, `${escapeLike(text.toLowerCase())}%`),
          )
      : undefined;
    const [rows, [count]] = await Promise.all([
      this.db
        .select(rowColumns)
        .from(videos)
        .leftJoin(categories, eq(categories.id, videos.categoryId))
        .where(where)
        .orderBy(desc(videos.updatedAt), desc(videos.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ n: sql<number>`count(*)::int` }).from(videos).where(where),
    ]);
    return {
      items: rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })),
      total: count?.n ?? 0,
      page,
      pageSize,
    };
  }

  async detail(id: number): Promise<AdminVideoDetail | null> {
    const [v] = await this.db
      .select({
        ...rowColumns,
        aliases: videos.aliases,
        tmdbStatus: videos.tmdbStatus,
        tmdbId: videos.tmdbId,
        tmdbType: videos.tmdbType,
        tmdbSeason: videos.tmdbSeason,
        tmdbTitle: videos.tmdbTitle,
        rating: videos.rating,
        tmdbSyncedAt: videos.tmdbSyncedAt,
      })
      .from(videos)
      .leftJoin(categories, eq(categories.id, videos.categoryId))
      .where(eq(videos.id, id));
    if (!v) return null;
    const { tmdbStatus, tmdbId, tmdbType, tmdbSeason, tmdbTitle, rating, tmdbSyncedAt, ...video } = v;
    const rows = await this.db
      .select({
        id: videoSources.id,
        sourceId: sources.id,
        sourceName: sources.name,
        remoteVodId: videoSources.remoteVodId,
        remoteTitle: videoSources.remoteTitle,
        remarks: videoSources.remarks,
        lines: sql<number>`(select count(*)::int from ${playLines} pl where pl.video_source_id = "video_sources"."id")`,
        episodes: sql<number>`(select count(*)::int from ${episodes} e join ${playLines} pl on pl.id = e.line_id where pl.video_source_id = "video_sources"."id")`,
      })
      .from(videoSources)
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .where(eq(videoSources.videoId, id))
      .orderBy(desc(sources.weight), videoSources.id);
    return {
      video: { ...video, updatedAt: video.updatedAt.toISOString() },
      sources: rows,
      tmdb: tmdbStatus
        ? {
            status: tmdbStatus,
            id: tmdbId,
            type: tmdbType,
            season: tmdbSeason,
            title: tmdbTitle,
            rating,
            syncedAt: tmdbSyncedAt?.toISOString() ?? null,
          }
        : null,
    };
  }

  /** 把 fromId 合并进 targetId：片源、观看记录、个人设置都转过去；smart 模式下自动互补融合元数据 */
  async merge(targetId: number, fromId: number, opts: { mode?: MergeMode } = {}) {
    await this.db.transaction(async (txRaw) => {
      await this.mergeInTx(txRaw as unknown as Db, targetId, fromId, opts);
    });
    this.emitChange();
  }

  /** 在已有事务内执行合并（供 MergeService.resolve 与候选状态更新原子提交） */
  async mergeInTx(tx: Db, targetId: number, fromId: number, opts: { mode?: MergeMode } = {}) {
    if (targetId === fromId) throw new VideoAdminError('不能和自己合并');
    const mode: MergeMode = opts.mode ?? 'smart';
    const found = await tx
      .select()
      .from(videos)
      .where(inArray(videos.id, [targetId, fromId]));
    const target = found.find((v) => v.id === targetId);
    const from = found.find((v) => v.id === fromId);
    if (!target || !from) throw new VideoAdminError('影片不存在');

    let smartPatch: Partial<typeof videos.$inferInsert> | null = null;
    if (mode === 'smart') {
      const [cats, weightRows] = await Promise.all([
        tx.select({ id: categories.id, slug: categories.slug, name: categories.name }).from(categories),
        tx
          .select({ videoId: videoSources.videoId, maxWeight: sql<number>`coalesce(max(${sources.weight}), 0)::int` })
          .from(videoSources)
          .innerJoin(sources, eq(sources.id, videoSources.sourceId))
          .where(inArray(videoSources.videoId, [targetId, fromId]))
          .groupBy(videoSources.videoId),
      ]);
      const weights = new Map(weightRows.map((r) => [r.videoId, r.maxWeight]));
      smartPatch = planMergedMetadata(target, from, {
        slugById: new Map(cats.map((c) => [c.id, c.slug])),
        nameById: new Map(cats.map((c) => [c.id, c.name])),
        targetWeight: weights.get(targetId) ?? 0,
        fromWeight: weights.get(fromId) ?? 0,
      }).patch;
    }

    await tx.update(videoSources).set({ videoId: targetId }).where(eq(videoSources.videoId, fromId));
    // 观看记录：目标影片已有记录的保留目标的，没有的转过去
    await tx.execute(sql`
      update ${watchHistory} set video_id = ${targetId}
      where video_id = ${fromId}
        and not exists (select 1 from ${watchHistory} w2 where w2.user_key = "watch_history".user_key and w2.video_id = ${targetId})`);
    await tx.execute(sql`
      update ${videoPrefs} set video_id = ${targetId}
      where video_id = ${fromId}
        and not exists (select 1 from ${videoPrefs} p2 where p2.user_key = "video_prefs".user_key and p2.video_id = ${targetId})`);
    // 追剧：若用户同时追了两部剧，先把目标订阅的提醒基线与已看基线更新为两边较大值，避免重复提醒
    await tx.execute(sql`
      update ${subscriptions} as t set
        last_notified_ep = greatest(t.last_notified_ep, f.last_notified_ep),
        seen_latest_ep = greatest(t.seen_latest_ep, f.seen_latest_ep),
        finished_notified = (t.finished_notified or f.finished_notified)
      from ${subscriptions} as f
      where t.video_id = ${targetId}
        and f.video_id = ${fromId}
        and t.user_key = f.user_key`);
    // 目标影片没追的转过去，两边都追的删除 fromId 侧残留订阅
    await tx.execute(sql`
      update ${subscriptions} set video_id = ${targetId}
      where video_id = ${fromId}
        and not exists (select 1 from ${subscriptions} s2 where s2.user_key = "subscriptions".user_key and s2.video_id = ${targetId})`);
    await tx.delete(subscriptions).where(eq(subscriptions.videoId, fromId));
    // 收藏：目标影片没收藏的转过去
    await tx.execute(sql`
      update ${favorites} set video_id = ${targetId}
      where video_id = ${fromId}
        and not exists (select 1 from ${favorites} f2 where f2.user_key = "favorites".user_key and f2.video_id = ${targetId})`);
    // 观看统计：同一天两部都看过的合并时长和集数
    await tx.execute(sql`
      insert into ${watchDays} (user_key, day, video_id, seconds, episodes, completed, updated_at)
      select user_key, day, ${targetId}, seconds, episodes, completed, updated_at from ${watchDays} where video_id = ${fromId}
      on conflict (user_key, day, video_id) do update set
        seconds = "watch_days".seconds + excluded.seconds,
        episodes = array(select distinct e from unnest("watch_days".episodes || excluded.episodes) e),
        completed = "watch_days".completed + excluded.completed`);
    await tx.update(notifications).set({ videoId: targetId }).where(eq(notifications.videoId, fromId));
    await tx.update(keywordSubs).set({ matchedVideoId: targetId }).where(eq(keywordSubs.matchedVideoId, fromId));
    await tx.update(episodeUpdates).set({ videoId: targetId }).where(eq(episodeUpdates.videoId, fromId));
    await tx
      .delete(mergeCandidates)
      .where(or(eq(mergeCandidates.videoId, fromId), eq(mergeCandidates.targetId, fromId)));

    if (smartPatch) {
      await tx.update(videos).set(smartPatch).where(eq(videos.id, targetId));
    } else {
      const aliases = [
        ...new Set([...target.aliases, ...from.aliases, from.title].filter((a) => a && a !== target.title)),
      ];
      await tx.update(videos).set({ aliases }).where(eq(videos.id, targetId));
    }
    await tx.delete(videos).where(eq(videos.id, fromId));
    await recomputeLatest(tx, targetId);
  }

  /** 把一个片源拆出来成为独立影片；之后采集到这个片源也会留在新影片下 */
  async split(videoSourceId: number): Promise<number> {
    const newId = await this.db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      const [vs] = await tx.select().from(videoSources).where(eq(videoSources.id, videoSourceId));
      if (!vs) throw new VideoAdminError('片源不存在');
      const others = await tx
        .select({ id: videoSources.id })
        .from(videoSources)
        .where(and(eq(videoSources.videoId, vs.videoId), ne(videoSources.id, vs.id)));
      if (others.length === 0) throw new VideoAdminError('这部影片只有这一个片源，无需拆分');
      const [cur] = await tx.select().from(videos).where(eq(videos.id, vs.videoId));
      if (!cur) throw new VideoAdminError('影片不存在');

      const title = stripVersionSuffix(vs.remoteTitle) || vs.remoteTitle;
      const py = titlePinyin(title);
      const { id: _id, createdAt: _c, updatedAt: _u, ...meta } = cur;
      const [created] = await tx
        .insert(videos)
        .values({
          ...meta,
          title,
          titleNorm: normalizeTitle(title),
          titlePinyin: py.full,
          titleInitials: py.initials,
          aliases: [],
          remarks: vs.remarks,
        })
        .returning({ id: videos.id });
      await tx.update(videoSources).set({ videoId: created!.id }).where(eq(videoSources.id, vs.id));
      await recomputeLatest(tx, created!.id);
      await recomputeLatest(tx, cur.id);
      return created!.id;
    });
    this.emitChange();
    return newId;
  }
}
