import { parsePlayData, type CategoryPurgeResult, type CollectRun, type SourceCategory, type SourceSummary, type SourceTestResult } from '@vodhub/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { SourceBusyError, type Collector } from '../collector/collector.ts';
import type { HealthService } from '../health/service.ts';
import type { Db } from '../db/client.ts';
import { collectRuns, sourceCategories, sources, videoSources, videos } from '../db/schema.ts';

export interface SourceInput {
  name: string;
  apiUrl: string;
  format: 'json' | 'xml';
  enabled: boolean;
  weight: number;
  requestIntervalMs: number;
  headers: Record<string, string>;
  adFilter: boolean;
  backupUrls: string[];
}

/** 移除分类条目时的参数问题（400） */
export class PurgeError extends Error {}

export class AdminService {
  constructor(
    private readonly db: Db,
    private readonly collector: Collector,
    private readonly health: HealthService,
  ) {}

  async listSources(): Promise<SourceSummary[]> {
    const rows = await this.db
      .select({
        s: sources,
        categoriesTotal: sql<number>`(select count(*)::int from ${sourceCategories} sc where sc.source_id = "sources"."id")`,
        categoriesMapped: sql<number>`(select count(*)::int from ${sourceCategories} sc where sc.source_id = "sources"."id" and sc.category_id is not null)`,
        videoCount: sql<number>`(select count(*)::int from ${videoSources} vs where vs.source_id = "sources"."id")`,
      })
      .from(sources)
      .orderBy(desc(sources.weight), sources.id);
    const health = await this.health.all();
    return rows.map(({ s, ...counts }) => ({
      id: s.id,
      name: s.name,
      apiUrl: s.apiUrl,
      format: s.format,
      enabled: s.enabled,
      weight: s.weight,
      requestIntervalMs: s.requestIntervalMs,
      headers: s.headers,
      adFilter: s.adFilter,
      backupUrls: s.backupUrls,
      health: health.get(s.id) ?? this.health.toPublic(undefined),
      lastCollectedAt: s.lastCollectedAt?.toISOString() ?? null,
      ...counts,
      running: this.collector.isRunning(s.id),
    }));
  }

  async createSource(input: SourceInput) {
    const [row] = await this.db.insert(sources).values(input).returning({ id: sources.id });
    return row!.id;
  }

  async updateSource(id: number, input: Partial<SourceInput>) {
    const res = await this.db.update(sources).set(input).where(eq(sources.id, id)).returning({ id: sources.id });
    return res.length > 0;
  }

  /** 删除源，并清理因此再没有任何片源的影片 */
  async deleteSource(id: number) {
    if (this.collector.isRunning(id)) throw new Error('该源正在采集中，请稍后再删除');
    const affected = await this.db.selectDistinct({ videoId: videoSources.videoId }).from(videoSources).where(eq(videoSources.sourceId, id));
    await this.db.delete(sources).where(eq(sources.id, id));
    if (affected.length > 0) {
      await this.db.delete(videos).where(
        and(
          inArray(
            videos.id,
            affected.map((a) => a.videoId),
          ),
          sql`not exists (select 1 from ${videoSources} vs where vs.video_id = ${videos.id})`,
        ),
      );
    }
  }

  async testSource(id: number): Promise<SourceTestResult> {
    const [source] = await this.db.select().from(sources).where(eq(sources.id, id));
    if (!source) throw new Error('采集源不存在');
    const client = this.collector.clientFor(source);
    const started = Date.now();
    try {
      const [cats, page] = await Promise.all([client.categories(), client.page({ pg: 1 })]);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        categories: cats.length,
        total: page.total,
        pageCount: page.pageCount,
        sample: page.list.slice(0, 5).map((v) => {
          const lines = parsePlayData(v.playFrom, v.playUrl);
          return { title: v.title, lines: lines.length, hlsLines: lines.filter((l) => l.isHls).length };
        }),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        categories: 0,
        total: 0,
        pageCount: 0,
        sample: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sourceCategories(id: number): Promise<SourceCategory[]> {
    return this.db
      .select({
        remoteTypeId: sourceCategories.remoteTypeId,
        remoteName: sourceCategories.remoteName,
        remoteParentId: sourceCategories.remoteParentId,
        categoryId: sourceCategories.categoryId,
        collected: sql<number>`(select count(*)::int from ${videoSources} vs where vs.source_id = "source_categories"."source_id" and vs.remote_type_id = "source_categories"."remote_type_id")`,
      })
      .from(sourceCategories)
      .where(eq(sourceCategories.sourceId, id))
      .orderBy(sourceCategories.remoteTypeId);
  }

  async setSourceCategories(id: number, items: { remoteTypeId: number; categoryId: number | null }[]) {
    await this.db.transaction(async (tx) => {
      for (const it of items) {
        await tx
          .update(sourceCategories)
          .set({ categoryId: it.categoryId })
          .where(and(eq(sourceCategories.sourceId, id), eq(sourceCategories.remoteTypeId, it.remoteTypeId)));
      }
    });
  }

  /**
   * 移除某些“不采集”分类下已经采集到的条目：删掉这个源的条目（线路、剧集随外键删除），
   * 删完没有任何来源的影片整部删除（观看记录、收藏等随外键删除），其他源也有的影片保留。
   * 还绑定着本站分类的不能移除：下次采集又会采回来。
   */
  async purgeCategories(id: number, remoteTypeIds: number[]): Promise<CategoryPurgeResult> {
    if (this.collector.isRunning(id)) throw new SourceBusyError();
    const types = [...new Set(remoteTypeIds)];
    const rows = await this.db
      .select({ remoteTypeId: sourceCategories.remoteTypeId, categoryId: sourceCategories.categoryId })
      .from(sourceCategories)
      .where(and(eq(sourceCategories.sourceId, id), inArray(sourceCategories.remoteTypeId, types)));
    if (rows.length !== types.length) throw new PurgeError('分类不存在');
    if (rows.some((r) => r.categoryId != null)) throw new PurgeError('只能移除设为“不采集”的分类，先保存绑定');
    return this.db.transaction(async (tx) => {
      const removed = await tx
        .delete(videoSources)
        .where(and(eq(videoSources.sourceId, id), inArray(videoSources.remoteTypeId, types)))
        .returning({ videoId: videoSources.videoId });
      const affected = [...new Set(removed.map((r) => r.videoId))];
      const deleted = affected.length
        ? await tx
            .delete(videos)
            .where(and(inArray(videos.id, affected), sql`not exists (select 1 from ${videoSources} vs where vs.video_id = ${videos.id})`))
            .returning({ id: videos.id })
        : [];
      return { entries: removed.length, videosDeleted: deleted.length, videosKept: affected.length - deleted.length };
    });
  }

  async runs(limit: number, sourceId?: number): Promise<CollectRun[]> {
    const rows = await this.db
      .select({ r: collectRuns, sourceName: sources.name })
      .from(collectRuns)
      .innerJoin(sources, eq(sources.id, collectRuns.sourceId))
      .where(sourceId ? eq(collectRuns.sourceId, sourceId) : undefined)
      .orderBy(desc(collectRuns.startedAt), desc(collectRuns.id))
      .limit(limit);
    return rows.map(({ r, sourceName }) => ({
      ...r,
      sourceName,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    }));
  }
}
