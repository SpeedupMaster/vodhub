import { normalizeTitle, parsePlayData, seasonOf, stripVersionSuffix } from '@vodhub/shared';
import { and, arrayOverlaps, eq, gte, inArray, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  categories,
  collectRuns,
  episodes,
  episodeUpdates,
  playLines,
  sourceCategories,
  sources,
  videoSources,
  videos,
} from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { LookupFn } from '../net/safe-fetch.ts';
import { cleanDoubanId, cleanMetaValue, extractPeopleSet, pickBestCategory } from '../services/video-merge-plan.ts';
import { AppleCmsClient, CmsError, type CmsVod, type FetchLike, MIN_YEAR } from './applecms.ts';
import { normalizeArea } from './area.ts';
import { guessCategory } from './category-guess.ts';
import { titlePinyin } from './pinyin.ts';

export type CollectMode = 'full' | 'incremental';
type ItemResult = 'added' | 'updated' | 'unchanged' | 'skipped';

export interface CollectOptions {
  /** 增量采集回溯的小时数 */
  hours?: number;
  /** 最多采集多少页（调试 / 测试用） */
  maxPages?: number;
  /** 进程关闭时用于提前中止采集的信号 */
  signal?: AbortSignal;
}

export interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  debug?(obj: unknown, msg?: string): void;
}

export class SourceBusyError extends AppError {
  constructor() {
    super('该采集源正在采集中', 409);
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

export { titlePinyin };

function inferFinished(vod: CmsVod): boolean {
  if (vod.isEnd != null) return vod.isEnd;
  return /完结|全\s*\d+\s*[集话期]|已完|大结局/.test(vod.remarks ?? '');
}

/** 一次采集结束：network 表示是资源站请求或返回内容出错（计入熔断），而不是本站配置问题 */
export interface CollectOutcome {
  sourceId: number;
  ok: boolean;
  network: boolean;
  error?: string;
}

export class Collector {
  private readonly running = new Set<number>();
  private readonly listeners: ((o: CollectOutcome) => void | Promise<void>)[] = [];
  private readonly changeListeners: (() => void)[] = [];

  /** 订阅采集结果（健康检测用它更新熔断器） */
  onFinish(fn: (o: CollectOutcome) => void | Promise<void>) {
    this.listeners.push(fn);
  }

  /** 订阅影片新增或更新事件（供上层清理缓存） */
  onChange(fn: () => void) {
    this.changeListeners.push(fn);
  }

  private emitChange() {
    for (const fn of this.changeListeners) {
      try {
        fn();
      } catch (err) {
        this.log.warn({ err }, '处理影片变更回调失败');
      }
    }
  }

  private async emit(o: CollectOutcome) {
    for (const fn of this.listeners) {
      try {
        await fn(o);
      } catch (err) {
        this.log.warn({ err }, '处理采集结果失败');
      }
    }
  }

  constructor(
    private readonly db: Db,
    private readonly log: Logger,
    private readonly fetchImpl?: FetchLike,
    private readonly netOpts: { allowPrivate?: boolean; lookup?: LookupFn } = {},
  ) {}

  isRunning(sourceId: number) {
    return this.running.has(sourceId);
  }

  clientFor(source: typeof sources.$inferSelect) {
    return new AppleCmsClient({
      apiUrl: source.apiUrl,
      backupUrls: source.backupUrls,
      format: source.format,
      headers: source.headers,
      fetch: this.fetchImpl,
      allowPrivate: this.netOpts.allowPrivate,
      lookup: this.netOpts.lookup,
    });
  }

  private async getSource(sourceId: number) {
    const [source] = await this.db.select().from(sources).where(eq(sources.id, sourceId));
    if (!source) throw new Error(`采集源 ${sourceId} 不存在`);
    return source;
  }

  /** 拉取资源站分类；已有的绑定保持不变，新出现的分类按名称猜一个默认绑定 */
  async refreshCategories(sourceId: number) {
    const source = await this.getSource(sourceId);
    const remote = await this.clientFor(source).categories();
    const locals = await this.db.select().from(categories);
    const bySlug = new Map(locals.map((c) => [c.slug, c.id]));
    for (const c of remote) {
      const guess = guessCategory(c.name);
      await this.db
        .insert(sourceCategories)
        .values({
          sourceId,
          remoteTypeId: c.id,
          remoteName: c.name,
          remoteParentId: c.parentId,
          categoryId: guess ? (bySlug.get(guess) ?? null) : null,
        })
        .onConflictDoUpdate({
          target: [sourceCategories.sourceId, sourceCategories.remoteTypeId],
          set: { remoteName: c.name, remoteParentId: c.parentId },
        });
    }
    return remote.length;
  }

  /**
   * 把上一个进程没跑完的采集记录标成中断。采集在 API 进程内执行（单进程部署，见 README），
   * 进程重启（部署、崩溃、开发时 tsx watch）后这些记录没人再更新，不处理会一直显示“进行中”。
   * 只能在启动时、还没开始任何采集之前调用。
   */
  async markInterrupted(): Promise<number> {
    const rows = await this.db
      .update(collectRuns)
      .set({ status: 'error', error: '服务重启，采集中断', finishedAt: new Date() })
      .where(eq(collectRuns.status, 'running'))
      .returning({ id: collectRuns.id });
    return rows.length;
  }

  /**
   * 清掉以前采进来的离谱年份（今年以后、1900 以前），改成不知道；
   * 之后哪个源给了正确的年份，合并时会补上。返回改了多少部。
   */
  async clearBadYears(now = new Date()): Promise<number> {
    const rows = await this.db
      .update(videos)
      .set({ year: null })
      .where(or(sql`${videos.year} > ${now.getFullYear()}`, sql`${videos.year} < ${MIN_YEAR}`))
      .returning({ id: videos.id });
    return rows.length;
  }

  /** 把以前按原样存的地区统一成标准写法（国产→中国大陆、港台→中国香港,中国台湾…）。返回改了多少部 */
  async normalizeAreas(): Promise<number> {
    const rows = await this.db
      .selectDistinct({ area: videos.area })
      .from(videos)
      .where(sql`${videos.area} is not null`);
    let changed = 0;
    for (const { area } of rows) {
      const norm = normalizeArea(area);
      if (norm === area) continue;
      const r = await this.db
        .update(videos)
        .set({ area: norm })
        .where(eq(videos.area, area!))
        .returning({ id: videos.id });
      changed += r.length;
    }
    return changed;
  }

  /** 开始采集，返回 runId；采集在后台进行 */
  start(sourceId: number, mode: CollectMode, opts: CollectOptions = {}): Promise<number> {
    if (this.running.has(sourceId)) return Promise.reject(new SourceBusyError());
    this.running.add(sourceId);
    return this.db
      .insert(collectRuns)
      .values({ sourceId, mode })
      .returning({ id: collectRuns.id })
      .then(([row]) => {
        const runId = row!.id;
        void this.execute(runId, sourceId, mode, opts).finally(() => this.running.delete(sourceId));
        return runId;
      })
      .catch((err) => {
        this.running.delete(sourceId);
        throw err;
      });
  }

  /** 采集并等待完成（定时任务和测试用） */
  async run(sourceId: number, mode: CollectMode, opts: CollectOptions = {}) {
    if (this.running.has(sourceId)) throw new SourceBusyError();
    this.running.add(sourceId);
    try {
      const [row] = await this.db.insert(collectRuns).values({ sourceId, mode }).returning({ id: collectRuns.id });
      await this.execute(row!.id, sourceId, mode, opts);
      const [run] = await this.db.select().from(collectRuns).where(eq(collectRuns.id, row!.id));
      return run!;
    } finally {
      this.running.delete(sourceId);
    }
  }

  private async execute(runId: number, sourceId: number, mode: CollectMode, opts: CollectOptions) {
    const stats = { pages: 0, added: 0, updated: 0, unchanged: 0, skipped: 0 };
    const flush = (extra: Partial<typeof collectRuns.$inferInsert> = {}) =>
      this.db
        .update(collectRuns)
        .set({ ...stats, ...extra })
        .where(eq(collectRuns.id, runId));

    try {
      const source = await this.getSource(sourceId);
      const [{ n }] = (await this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(sourceCategories)
        .where(eq(sourceCategories.sourceId, sourceId))) as [{ n: number }];
      if (n === 0) await this.refreshCategories(sourceId);

      const mapping = new Map<number, number>();
      for (const row of await this.db.select().from(sourceCategories).where(eq(sourceCategories.sourceId, sourceId))) {
        if (row.categoryId != null) mapping.set(row.remoteTypeId, row.categoryId);
      }
      if (mapping.size === 0) throw new Error('该源没有任何分类绑定到本站分类，请先在后台绑定分类');

      const client = this.clientFor(source);
      const hours = mode === 'incremental' ? (opts.hours ?? 24) : undefined;
      let pg = mode === 'full' ? (source.fullCursorPage ?? 1) : 1;

      let aborted = false;
      for (;;) {
        if (opts.signal?.aborted) {
          aborted = true;
          break;
        }
        const page = await client.page({ pg, hours });
        stats.pages++;
        for (const vod of page.list) {
          const categoryId = mapping.get(vod.remoteTypeId);
          if (categoryId == null) {
            stats.skipped++;
            continue;
          }
          try {
            stats[await this.upsertVod(source, vod, categoryId)]++;
          } catch (err) {
            stats.skipped++;
            this.log.warn({ err, sourceId, remoteId: vod.remoteId }, '单条影片入库失败，已跳过');
          }
        }
        const done =
          pg >= page.pageCount || page.list.length === 0 || (opts.maxPages != null && stats.pages >= opts.maxPages);
        if (mode === 'full') {
          await this.db
            .update(sources)
            .set({ fullCursorPage: done ? null : pg + 1 })
            .where(eq(sources.id, sourceId));
        }
        await flush();
        if (done) break;
        pg++;
        await sleep(source.requestIntervalMs, opts.signal);
      }

      if (aborted) {
        await flush({ status: 'error', error: '进程关闭，采集已中止', finishedAt: new Date() });
        this.log.info({ sourceId, mode, ...stats }, '采集因服务关闭已中止');
        return;
      }

      await this.db.update(sources).set({ lastCollectedAt: new Date() }).where(eq(sources.id, sourceId));
      await flush({ status: 'ok', finishedAt: new Date() });
      this.log.info({ sourceId, mode, ...stats }, '采集完成');
      await this.emit({ sourceId, ok: true, network: false });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await flush({ status: 'error', error: message, finishedAt: new Date() });
      this.log.error({ sourceId, mode, err: message }, '采集失败');
      await this.emit({ sourceId, ok: false, network: err instanceof CmsError, error: message });
    }
  }

  /**
   * 追剧专项采集：只按 ID 拉这个源里指定影片的详情并入库，不记采集记录。
   * 该源正在采集时跳过（返回 null），避免和全量 / 增量采集抢同一批数据。
   */
  async refreshVideos(
    sourceId: number,
    remoteIds: string[],
    batch = 20,
    signal?: AbortSignal,
  ): Promise<{ updated: number } | null> {
    if (remoteIds.length === 0) return { updated: 0 };
    if (this.running.has(sourceId)) return null;
    this.running.add(sourceId);
    try {
      const source = await this.getSource(sourceId);
      const mapping = new Map<number, number>();
      for (const row of await this.db.select().from(sourceCategories).where(eq(sourceCategories.sourceId, sourceId))) {
        if (row.categoryId != null) mapping.set(row.remoteTypeId, row.categoryId);
      }
      const client = this.clientFor(source);
      let updated = 0;
      for (let i = 0; i < remoteIds.length; i += batch) {
        if (signal?.aborted) break;
        if (i > 0) await sleep(source.requestIntervalMs, signal);
        if (signal?.aborted) break;
        const page = await client.page({ pg: 1, ids: remoteIds.slice(i, i + batch) });
        for (const vod of page.list) {
          const categoryId = mapping.get(vod.remoteTypeId);
          if (categoryId == null) continue;
          try {
            if ((await this.upsertVod(source, vod, categoryId)) === 'updated') updated++;
          } catch (err) {
            this.log.warn({ err, sourceId, remoteId: vod.remoteId }, '追剧采集：单条影片入库失败');
          }
        }
      }
      return { updated };
    } finally {
      this.running.delete(sourceId);
    }
  }

  /** 把一条资源站影片写入库：找到或创建“同一部剧”，原位差量更新该源的线路和选集 */
  async upsertVod(source: typeof sources.$inferSelect, vod: CmsVod, categoryId: number): Promise<ItemResult> {
    const rawLines = parsePlayData(vod.playFrom, vod.playUrl).filter((l) => l.isHls);
    if (rawLines.length === 0) return 'skipped';

    // 同名线路先去重保留首条
    const seenLineNames = new Set<string>();
    const lines: typeof rawLines = [];
    for (const line of rawLines) {
      if (seenLineNames.has(line.name)) continue;
      seenLineNames.add(line.name);
      lines.push(line);
    }

    const result = await this.db.transaction<ItemResult>(async (tx) => {
      const [existing] = await tx
        .select()
        .from(videoSources)
        .where(and(eq(videoSources.sourceId, source.id), eq(videoSources.remoteVodId, vod.remoteId)));

      if (
        existing &&
        vod.updatedAt &&
        existing.remoteUpdatedAt &&
        existing.remoteUpdatedAt.getTime() === vod.updatedAt.getTime()
      ) {
        return 'unchanged';
      }

      let videoId: number;
      let createdVideo = false;
      let attachedNewSource = false;
      let videoSourceId: number;
      const vsValues = {
        remoteTitle: vod.title,
        remoteTypeId: vod.remoteTypeId,
        remoteUpdatedAt: vod.updatedAt,
        remarks: vod.remarks,
        syncedAt: new Date(),
      };

      if (existing) {
        videoId = existing.videoId;
        videoSourceId = existing.id;
        await tx.update(videoSources).set(vsValues).where(eq(videoSources.id, existing.id));
      } else {
        const match = await this.findSameVideo(tx as unknown as Db, vod, categoryId, source.id);
        if (match) {
          videoId = match;
          attachedNewSource = true;
        } else {
          const py = titlePinyin(vod.title);
          const [row] = await tx
            .insert(videos)
            .values({
              title: stripVersionSuffix(vod.title),
              titleNorm: normalizeTitle(vod.title),
              titlePinyin: py.full,
              titleInitials: py.initials,
              aliases: vod.aliases,
              year: vod.year,
              area: cleanMetaValue(vod.area),
              lang: cleanMetaValue(vod.lang),
              categoryId,
              genres: cleanMetaValue(vod.genres),
              director: cleanMetaValue(vod.director),
              actors: cleanMetaValue(vod.actors),
              description: cleanMetaValue(vod.description),
              poster: cleanMetaValue(vod.poster),
              doubanId: cleanDoubanId(vod.doubanId),
            })
            .returning({ id: videos.id });
          videoId = row!.id;
          createdVideo = true;
        }
        const [vs] = await tx
          .insert(videoSources)
          .values({ videoId, sourceId: source.id, remoteVodId: vod.remoteId, ...vsValues })
          .returning({ id: videoSources.id });
        videoSourceId = vs!.id;
      }

      // 原位差量 Upsert：保留既有 play_lines.id 与 episodes.id，避免在播 404 与写放大
      const upsertedLines: { lineId: number; line: (typeof lines)[number] }[] = [];
      for (const [i, line] of lines.entries()) {
        const [pl] = await tx
          .insert(playLines)
          .values({ videoSourceId, name: line.name, sort: i })
          .onConflictDoUpdate({
            target: [playLines.videoSourceId, playLines.name],
            set: { sort: i },
          })
          .returning({ id: playLines.id });
        upsertedLines.push({ lineId: pl!.id, line });
      }

      // 删除本次不再存在的旧线路（级联清理对应剧集）
      const keptLineIds = upsertedLines.map((l) => l.lineId);
      await tx
        .delete(playLines)
        .where(and(eq(playLines.videoSourceId, videoSourceId), notInArray(playLines.id, keptLineIds)));

      const EP_BATCH = 500;
      for (const { lineId, line } of upsertedLines) {
        const seenSorts = new Set<number>();
        const epRows: { lineId: number; sort: number; label: string; epNo: number | null; url: string }[] = [];
        for (const e of line.episodes) {
          if (seenSorts.has(e.sort)) continue;
          seenSorts.add(e.sort);
          epRows.push({ lineId, sort: e.sort, label: e.label, epNo: e.epNo, url: e.url });
        }

        for (let offset = 0; offset < epRows.length; offset += EP_BATCH) {
          const chunk = epRows.slice(offset, offset + EP_BATCH);
          await tx
            .insert(episodes)
            .values(chunk)
            .onConflictDoUpdate({
              target: [episodes.lineId, episodes.sort],
              set: {
                label: sql`excluded.label`,
                epNo: sql`excluded.ep_no`,
                url: sql`excluded.url`,
              },
              setWhere: sql`${episodes.label} is distinct from excluded.label or ${episodes.epNo} is distinct from excluded.ep_no or ${episodes.url} is distinct from excluded.url`,
            });
        }

        if (epRows.length === 0) {
          await tx.delete(episodes).where(eq(episodes.lineId, lineId));
        } else if (epRows.every((e, idx) => e.sort === idx)) {
          await tx
            .delete(episodes)
            .where(and(eq(episodes.lineId, lineId), or(lt(episodes.sort, 0), gte(episodes.sort, epRows.length))));
        } else {
          await tx.delete(episodes).where(
            and(
              eq(episodes.lineId, lineId),
              notInArray(
                episodes.sort,
                epRows.map((e) => e.sort),
              ),
            ),
          );
        }
      }

      let incomingMaxEp = 0;
      for (const { line } of upsertedLines) {
        for (const e of line.episodes) {
          const n = e.epNo ?? e.sort + 1;
          if (n > incomingMaxEp) incomingMaxEp = n;
        }
      }

      await this.refreshAggregate(tx as unknown as Db, videoId, vod, {
        categoryId,
        sourceId: source.id,
        sourceWeight: source.weight,
        attachedNewSource,
        incomingMaxEp,
      });
      return createdVideo ? 'added' : 'updated';
    });

    if (result === 'added' || result === 'updated') this.emitChange();
    return result;
  }

  /**
   * 判断是不是已经有的同一部剧：
   *   1. 豆瓣 ID 相同；
   *   2. 同分类、规范化片名相同（或等于某部影片的别名），且年份相同 / 相差 1 年 / 有一方缺年份；
   *   3. 跨分类安全自动合并：规范化片名完全一致 + 双方年份严格相等 + 季数/豆瓣/演职员无冲突 + 非同一采集源。
   * 其余片名相似但不完全一样、年份差得多或存在冲突的条目，交给待确认合并队列处理。
   */
  private async findSameVideo(db: Db, vod: CmsVod, categoryId: number, sourceId: number): Promise<number | null> {
    const vodDouban = cleanDoubanId(vod.doubanId);
    if (vodDouban) {
      const [byDouban] = await db.select({ id: videos.id }).from(videos).where(eq(videos.doubanId, vodDouban)).limit(1);
      if (byDouban) return byDouban.id;
    }
    const norm = normalizeTitle(vod.title);
    if (!norm) return null;
    const names = [...new Set([vod.title.trim(), stripVersionSuffix(vod.title)])].filter(Boolean);
    const sameCatRows = await db
      .select({ id: videos.id, year: videos.year })
      .from(videos)
      .where(
        and(eq(videos.categoryId, categoryId), or(eq(videos.titleNorm, norm), arrayOverlaps(videos.aliases, names))),
      );
    if (sameCatRows.length > 0) {
      const exact = sameCatRows.find((r) => r.year != null && r.year === vod.year);
      if (exact) return exact.id;
      const near = sameCatRows.find((r) => r.year == null || vod.year == null || Math.abs(r.year - vod.year) <= 1);
      if (near) return near.id;
    }

    // 规则 3：跨分类严格同名 + 严格同年份 + 无冲突 + 不同源自动合并
    if (vod.year == null) return null;
    const crossRows = await db
      .select({
        id: videos.id,
        titleNorm: videos.titleNorm,
        year: videos.year,
        director: videos.director,
        actors: videos.actors,
        doubanId: videos.doubanId,
      })
      .from(videos)
      .where(and(eq(videos.titleNorm, norm), eq(videos.year, vod.year)));
    if (crossRows.length === 0) return null;

    const existingSameSrc = await db
      .select({ videoId: videoSources.videoId })
      .from(videoSources)
      .where(
        and(
          inArray(
            videoSources.videoId,
            crossRows.map((r) => r.id),
          ),
          eq(videoSources.sourceId, sourceId),
        ),
      );
    const sameSrcIds = new Set(existingSameSrc.map((r) => r.videoId));

    const vodSeason = seasonOf(norm);
    const vodPeople = new Set([...extractPeopleSet(vod.director), ...extractPeopleSet(vod.actors)]);

    for (const row of crossRows) {
      if (sameSrcIds.has(row.id)) continue;
      const rowSeason = seasonOf(row.titleNorm);
      if (vodSeason !== rowSeason) continue;
      const rowDouban = cleanDoubanId(row.doubanId);
      if (vodDouban && rowDouban && vodDouban !== rowDouban) continue;
      if (vodPeople.size > 0) {
        const rowPeople = new Set([...extractPeopleSet(row.director), ...extractPeopleSet(row.actors)]);
        if (rowPeople.size > 0 && ![...vodPeople].some((p) => rowPeople.has(p))) continue;
      }
      return row.id;
    }
    return null;
  }

  /** 重新计算这部剧的最新集数等汇总字段；最新集数变大时刷新 updatedAt（“有更新”） */
  private async refreshAggregate(
    db: Db,
    videoId: number,
    vod: CmsVod,
    attach: {
      categoryId: number;
      sourceId: number;
      sourceWeight: number;
      attachedNewSource: boolean;
      incomingMaxEp: number;
    },
  ) {
    const [agg] = (await db
      .select({ latest: sql<number | null>`max(coalesce(${episodes.epNo}, ${episodes.sort} + 1))::int` })
      .from(episodes)
      .innerJoin(playLines, eq(playLines.id, episodes.lineId))
      .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
      .where(eq(videoSources.videoId, videoId))) as [{ latest: number | null }];
    const [cur] = await db.select().from(videos).where(eq(videos.id, videoId));
    if (!cur) return;

    const latest = agg.latest ?? null;
    const grew = latest != null && (cur.latestEp == null || latest > cur.latestEp);
    const curEp = cur.latestEp ?? 0;
    const incomingMore = attach.incomingMaxEp > curEp;
    const existingMore = curEp > attach.incomingMaxEp;
    const vodFinished = inferFinished(vod);
    const nextFinished = incomingMore ? vodFinished : existingMore ? cur.isFinished : vodFinished || cur.isFinished;
    const nextRemarks = existingMore ? (cur.remarks ?? vod.remarks) : (vod.remarks ?? cur.remarks);
    const nextTotalEps =
      cur.totalEps == null && vod.totalEps == null ? null : Math.max(cur.totalEps ?? 0, vod.totalEps ?? 0);

    let nextCategoryId = cur.categoryId;
    const curTmdbMatched = (cur.tmdbStatus === 'matched' || cur.tmdbStatus === 'manual') && cur.tmdbId != null;
    if (attach.attachedNewSource && cur.categoryId !== attach.categoryId && !curTmdbMatched) {
      const [cats, [otherWeight]] = await Promise.all([
        db.select({ id: categories.id, slug: categories.slug }).from(categories),
        db
          .select({ maxWeight: sql<number>`coalesce(max(${sources.weight}), 0)::int` })
          .from(videoSources)
          .innerJoin(sources, eq(sources.id, videoSources.sourceId))
          .where(and(eq(videoSources.videoId, videoId), ne(videoSources.sourceId, attach.sourceId))),
      ]);
      const pick = pickBestCategory({
        targetCatId: cur.categoryId,
        fromCatId: attach.categoryId,
        targetTmdbType: null,
        fromTmdbType: null,
        maxLatestEp: latest,
        targetRemarks: cur.remarks,
        fromRemarks: vod.remarks,
        targetWeight: otherWeight?.maxWeight ?? 0,
        fromWeight: attach.sourceWeight,
        slugById: new Map(cats.map((c) => [c.id, c.slug])),
      });
      nextCategoryId = pick.categoryId;
    }

    await db
      .update(videos)
      .set({
        latestEp: latest,
        categoryId: nextCategoryId,
        remarks: nextRemarks,
        isFinished: nextFinished,
        totalEps: nextTotalEps,
        // 清洗占位词（如“暂无”“未知”“内详”）后互补补全，不覆盖已有有效元数据
        poster: cleanMetaValue(cur.poster) ?? cleanMetaValue(vod.poster),
        description: cleanMetaValue(cur.description) ?? cleanMetaValue(vod.description),
        director: cleanMetaValue(cur.director) ?? cleanMetaValue(vod.director),
        actors: cleanMetaValue(cur.actors) ?? cleanMetaValue(vod.actors),
        year: cur.year ?? vod.year,
        area: cleanMetaValue(cur.area) ?? cleanMetaValue(vod.area),
        lang: cleanMetaValue(cur.lang) ?? cleanMetaValue(vod.lang),
        genres: cleanMetaValue(cur.genres) ?? cleanMetaValue(vod.genres),
        doubanId: cleanDoubanId(cur.doubanId) ?? cleanDoubanId(vod.doubanId),
        ...(grew ? { updatedAt: new Date() } : {}),
      })
      .where(eq(videos.id, videoId));
    // 更新日历用：记录每次集数增长（第一次采集到不算更新）
    if (grew && cur.latestEp != null)
      await db.insert(episodeUpdates).values({ videoId, fromEp: cur.latestEp, toEp: latest });
  }
}
