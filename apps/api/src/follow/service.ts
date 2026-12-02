import { episodeKey, escapeLike, normalizeTitle, type FollowItem, type FollowingData, type HistoryEntry, type KeywordSub } from '@vodhub/shared';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, sql } from 'drizzle-orm';
import type { FetchLike } from '../collector/applecms.ts';
import type { Collector, Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { AppError } from '../errors.ts';
import { episodes, keywordSubs, playLines, sources, subscriptions, videoSources, videos, watchHistory } from '../db/schema.ts';
import { playlistPlayable } from '../health/play-probe.ts';
import type { HealthService } from '../health/service.ts';
import type { NotifyService } from '../notify/service.ts';
import { cardColumns, hasEnabledSource, toCard, type CardRow } from '../services/catalog.ts';

/** 最新集数变化后等这么久再提醒：合并多个源先后更新、一次更新多集的情况 */
export const DEBOUNCE_MIN = 10;
/** 新集一直拉不到 m3u8 时，最多推迟这么久，之后照常提醒 */
export const PLAYABLE_GRACE_HOURS = 6;
const MIN = 60_000;

export class FollowError extends AppError {}

export interface FollowDeps {
  fetch?: FetchLike;
  /** 是否允许出站校验访问内网/保留地址 */
  allowPrivate?: boolean;
  now?: () => number;
  log?: Logger;
}

type History = typeof watchHistory.$inferSelect;

/** 从观看记录推算已看完的集数：这一集看了九成以上（或只剩 2 分钟）算看完 */
export function seenFromHistory(h: Pick<History, 'epKey' | 'positionSec' | 'durationSec'> | null): { seen: number; current: number; done: boolean; kind: 'n' | 's' } | null {
  if (!h) return null;
  const m = /^([ns])(\d+)$/.exec(h.epKey);
  if (!m) return null;
  const kind = m[1] as 'n' | 's';
  const current = kind === 'n' ? Number(m[2]) : Number(m[2]) + 1;
  const done = h.durationSec > 0 && (h.positionSec / h.durationSec >= 0.9 || h.durationSec - h.positionSec <= 120);
  return { seen: done ? current : current - 1, current, done, kind };
}

/** 追剧列表的分组和主按钮 */
export function classify(
  v: { latestEp: number | null; isFinished: boolean },
  h: Pick<History, 'epKey' | 'epLabel' | 'positionSec' | 'durationSec'> | null,
): Pick<FollowItem, 'group' | 'seenEp' | 'newEps' | 'cta'> {
  const latest = v.latestEp ?? 0;
  const s = seenFromHistory(h);
  const seenEp = Math.min(s?.seen ?? 0, latest);
  const newEps = Math.max(0, latest - seenEp);
  const group: FollowItem['group'] = newEps === 0 ? 'caught' : v.isFinished ? 'finished' : 'new';
  let cta: FollowItem['cta'] = null;
  if (newEps > 0) {
    if (!h || !s) cta = { label: '开始看', epKey: null };
    else if (!s.done) cta = { label: `继续 ${h.epLabel}`, epKey: h.epKey };
    else if (s.kind === 'n') cta = { label: `看 第 ${s.current + 1} 集`, epKey: `n${s.current + 1}` };
    else cta = { label: '看下一集', epKey: `s${s.current}` };
  }
  return { group, seenEp, newEps, cta };
}

const GROUP_ORDER = { new: 0, finished: 1, caught: 2 } as const;

/**
 * 追剧：订阅、预约（关键词）、追剧专项采集和更新比对。
 * 新集提醒流程：最新集数变大 → 等 10 分钟合并多源更新 → 确认新集能拉到 m3u8 → 写站内信并推送 → 记下已提醒到第几集。
 */
export class FollowService {
  private readonly fetchImpl: FetchLike;
  private readonly nowFn: () => number;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Db,
    private readonly collector: Collector,
    private readonly health: HealthService,
    private readonly notify: NotifyService,
    private readonly deps: FollowDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? globalThis.fetch;
    this.nowFn = deps.now ?? Date.now;
  }

  // ---------------------------------------------------------------- 订阅

  async follow(userKey: string, videoId: number) {
    const [v] = await this.db.select().from(videos).where(eq(videos.id, videoId));
    if (!v) throw new FollowError('影片不存在');
    // 以当前进度为基线：只提醒之后的新集；已完结的剧不再发完结提醒
    await this.db
      .insert(subscriptions)
      .values({ userKey, videoId, lastNotifiedEp: v.latestEp, seenLatestEp: v.latestEp, finishedNotified: v.isFinished })
      .onConflictDoNothing();
    return this.status(userKey, videoId);
  }

  async unfollow(userKey: string, videoId: number) {
    await this.db.delete(subscriptions).where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, videoId)));
  }

  async setNotify(userKey: string, videoId: number, notify: boolean) {
    const [row] = await this.db
      .update(subscriptions)
      .set({ notify })
      .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, videoId)))
      .returning();
    if (!row) throw new FollowError('还没有追这部剧');
    return { notify: row.notify };
  }

  async status(userKey: string, videoId: number): Promise<{ notify: boolean } | null> {
    const [row] = await this.db
      .select({ notify: subscriptions.notify })
      .from(subscriptions)
      .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, videoId)));
    return row ?? null;
  }

  private toFollowItem(sub: typeof subscriptions.$inferSelect, v: CardRow, h: History | null): FollowItem {
    const c = classify(v, h);
    const latest = v.latestEp ?? 0;
    return {
      video: toCard(v),
      notify: sub.notify,
      ...c,
      freshEps: Math.min(c.newEps, Math.max(0, latest - (sub.seenLatestEp ?? latest))),
      history: h ? { epKey: h.epKey, epLabel: h.epLabel } : null,
      followedAt: sub.createdAt.toISOString(),
    };
  }

  async getItem(userKey: string, videoId: number): Promise<FollowItem | null> {
    const [row] = await this.db
      .select({ sub: subscriptions, v: cardColumns, h: watchHistory })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .leftJoin(watchHistory, and(eq(watchHistory.userKey, subscriptions.userKey), eq(watchHistory.videoId, subscriptions.videoId)))
      .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, videoId)));
    return row ? this.toFollowItem(row.sub, row.v as CardRow, row.h) : null;
  }

  async markSeen(
    userKey: string,
    videoId: number,
    ep: number,
    historyStore: {
      saveHistory: (userKey: string, h: Omit<HistoryEntry, 'updatedAt'>) => Promise<void>;
      deleteHistory: (userKey: string, videoId: number) => Promise<void>;
    },
  ): Promise<FollowItem> {
    const [row] = await this.db
      .select({ latestEp: videos.latestEp })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .where(and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, videoId)));
    if (!row) throw new FollowError('还没有追这部剧');
    const latest = row.latestEp ?? 0;
    if (ep < 0 || !Number.isInteger(ep)) throw new FollowError('集数必须是非负整数');
    if (ep > latest) throw new FollowError('不能标记尚未更新的集数');

    if (ep === 0) {
      await historyStore.deleteHistory(userKey, videoId);
    } else {
      const [epRow] = await this.episodeRows(videoId, ep);
      const epKey = epRow ? episodeKey(epRow) : `n${ep}`;
      const epLabel = epRow ? epRow.label : `第${String(ep).padStart(2, '0')}集`;
      const lineId = epRow ? epRow.lineId : null;
      await historyStore.saveHistory(userKey, { videoId, epKey, epLabel, lineId, positionSec: 1, durationSec: 1 });
    }
    const updated = await this.getItem(userKey, videoId);
    if (!updated) throw new FollowError('还没有追这部剧');
    return updated;
  }

  async list(userKey: string): Promise<FollowingData> {
    const rows = await this.db
      .select({ sub: subscriptions, v: cardColumns, h: watchHistory })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .leftJoin(watchHistory, and(eq(watchHistory.userKey, subscriptions.userKey), eq(watchHistory.videoId, subscriptions.videoId)))
      .where(eq(subscriptions.userKey, userKey))
      .orderBy(desc(videos.updatedAt));
    const items: FollowItem[] = rows.map(({ sub, v, h }) => this.toFollowItem(sub, v as CardRow, h));
    // 分组内上次看过以后有更新的排前面，其余按更新时间
    items.sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || Number(b.freshEps > 0) - Number(a.freshEps > 0));
    return { items, keywords: await this.keywords(userKey) };
  }

  /** 首页“追剧有更新” */
  async homeUpdates(userKey: string, limit = 12): Promise<FollowItem[]> {
    const { items } = await this.list(userKey);
    return items.filter((i) => i.group === 'new').slice(0, limit);
  }

  // ---------------------------------------------------------------- 预约（关键词）

  async keywords(userKey: string): Promise<KeywordSub[]> {
    const rows = await this.db
      .select({ k: keywordSubs, title: videos.title })
      .from(keywordSubs)
      .leftJoin(videos, eq(videos.id, keywordSubs.matchedVideoId))
      .where(eq(keywordSubs.userKey, userKey))
      .orderBy(desc(keywordSubs.createdAt));
    return rows.map(({ k, title }) => ({
      id: k.id,
      keyword: k.keyword,
      createdAt: k.createdAt.toISOString(),
      matched: k.matchedVideoId && k.matchedAt ? { id: k.matchedVideoId, title: title ?? '', at: k.matchedAt.toISOString() } : null,
    }));
  }

  private async findMatch(keywordNorm: string, after?: Date) {
    const conds = [hasEnabledSource, ilike(videos.titleNorm, `%${escapeLike(keywordNorm)}%`)];
    if (after) conds.push(gt(videos.createdAt, after));
    const [v] = await this.db
      .select({ id: videos.id, title: videos.title, latestEp: videos.latestEp })
      .from(videos)
      .where(and(...conds))
      .orderBy(asc(videos.createdAt))
      .limit(1);
    return v ?? null;
  }

  async addKeyword(userKey: string, raw: string): Promise<KeywordSub[]> {
    const keyword = raw.trim();
    if (!keyword || keyword.length > 40) throw new FollowError('关键词需要 1–40 个字');
    const keywordNorm = normalizeTitle(keyword) || keyword.toLowerCase();
    const existing = await this.findMatch(keywordNorm);
    if (existing) throw new FollowError(`已经收录了《${existing.title}》，直接追剧就行`);
    await this.db.insert(keywordSubs).values({ userKey, keyword, keywordNorm }).onConflictDoNothing();
    return this.keywords(userKey);
  }

  async removeKeyword(userKey: string, id: number) {
    await this.db.delete(keywordSubs).where(and(eq(keywordSubs.userKey, userKey), eq(keywordSubs.id, id)));
    return this.keywords(userKey);
  }

  // ---------------------------------------------------------------- 追剧专项采集

  /**
   * 只采集被追的、未完结的剧：按源分组，用 ids 参数拉详情。
   * 熔断中的源跳过（比对时取其余源的最大集数），正在全量 / 增量采集的源也跳过。
   */
  async refresh(): Promise<string> {
    const rows = await this.db
      .selectDistinct({ sourceId: videoSources.sourceId, remoteId: videoSources.remoteVodId })
      .from(videoSources)
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .innerJoin(videos, eq(videos.id, videoSources.videoId))
      .where(
        and(
          eq(sources.enabled, true),
          eq(videos.isFinished, false),
          inArray(videoSources.videoId, this.db.selectDistinct({ id: subscriptions.videoId }).from(subscriptions)),
        ),
      );
    const bySource = new Map<number, string[]>();
    for (const r of rows) bySource.set(r.sourceId, [...(bySource.get(r.sourceId) ?? []), r.remoteId]);

    let done = 0;
    let skipped = 0;
    let failed = 0;
    for (const [sourceId, ids] of bySource) {
      if (!(await this.health.allowed(sourceId))) {
        skipped++;
        continue;
      }
      try {
        const r = await this.collector.refreshVideos(sourceId, ids);
        if (r) done++;
        else skipped++;
      } catch (err) {
        failed++;
        this.deps.log?.warn({ err, sourceId }, '追剧采集失败');
      }
    }
    if (bySource.size === 0) return '没有需要采集的追剧';
    return `追剧采集 ${done} 个源${failed ? `，失败 ${failed}` : ''}${skipped ? `，跳过 ${skipped}` : ''}`;
  }

  // ---------------------------------------------------------------- 更新比对

  /** 比对所有订阅，发新集 / 完结 / 上线提醒。串行执行，避免重复提醒 */
  check(): Promise<{ episodes: number; finished: number; online: number; deferred: number }> {
    const run = this.chain.then(() => this.doCheck());
    this.chain = run.catch(() => {});
    return run;
  }

  private async doCheck() {
    const now = this.nowFn();
    const settled = new Date(now - DEBOUNCE_MIN * MIN);
    const stats = { episodes: 0, finished: 0, online: 0, deferred: 0 };

    // 1. 新集
    const pending = await this.db
      .select({ sub: subscriptions, v: videos })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .where(sql`${videos.latestEp} > coalesce(${subscriptions.lastNotifiedEp}, 0)`);
    const playable = new Map<number, boolean>();
    for (const { sub, v } of pending) {
      const latest = v.latestEp!;
      if (v.updatedAt > settled) continue; // 还在防抖窗口里
      const mark = () =>
        this.db
          .update(subscriptions)
          .set({ lastNotifiedEp: latest })
          .where(and(eq(subscriptions.id, sub.id), sql`coalesce(${subscriptions.lastNotifiedEp}, 0) < ${latest}`));
      if (!sub.notify) {
        await mark();
        continue;
      }
      if (!playable.has(v.id)) playable.set(v.id, await this.episodePlayable(v.id, latest));
      if (!playable.get(v.id) && now - v.updatedAt.getTime() < PLAYABLE_GRACE_HOURS * 60 * MIN) {
        stats.deferred++;
        continue;
      }
      const from = Math.min((sub.lastNotifiedEp ?? 0) + 1, latest);
      const count = latest - from + 1;
      const total = v.totalEps ? `（共 ${v.totalEps} 集）` : '';
      const key = (await this.keyFor(v.id, from)) ?? `n${from}`;
      await mark();
      await this.notify.notify({
        userKey: sub.userKey,
        kind: 'episode',
        title: count > 1 ? `《${v.title}》一次更新 ${count} 集，至第 ${latest} 集${total}` : `《${v.title}》更新至第 ${latest} 集${total}`,
        body: count > 1 ? `第 ${from}–${latest} 集可以看了` : `第 ${latest} 集可以看了`,
        href: `/play/${v.id}?ep=${key}`,
        videoId: v.id,
      });
      stats.episodes++;
    }

    // 2. 完结
    const finished = await this.db
      .select({ sub: subscriptions, v: videos })
      .from(subscriptions)
      .innerJoin(videos, eq(videos.id, subscriptions.videoId))
      .where(and(eq(videos.isFinished, true), eq(subscriptions.finishedNotified, false)));
    for (const { sub, v } of finished) {
      if (v.updatedAt > settled) continue;
      await this.db.update(subscriptions).set({ finishedNotified: true }).where(eq(subscriptions.id, sub.id));
      if (!sub.notify || !(await this.notify.prefs(sub.userKey)).finishedAlert) continue;
      await this.notify.notify({
        userKey: sub.userKey,
        kind: 'finished',
        title: `《${v.title}》已完结${v.latestEp ? `，共 ${v.latestEp} 集` : ''}`,
        body: '已完结，可以一口气看完了',
        href: `/v/${v.id}`,
        videoId: v.id,
      });
      stats.finished++;
    }

    // 3. 预约上线
    const kws = await this.db.select().from(keywordSubs).where(isNull(keywordSubs.matchedVideoId));
    for (const k of kws) {
      const v = await this.findMatch(k.keywordNorm, k.createdAt);
      if (!v) continue;
      await this.db
        .update(keywordSubs)
        .set({ matchedVideoId: v.id, matchedAt: new Date(now) })
        .where(eq(keywordSubs.id, k.id));
      await this.follow(k.userKey, v.id);
      if (!(await this.notify.prefs(k.userKey)).onlineAlert) continue;
      await this.notify.notify({
        userKey: k.userKey,
        kind: 'online',
        title: `《${v.title}》已上线`,
        body: `预约的“${k.keyword}”已收录${v.latestEp ? `，更新至第 ${v.latestEp} 集` : ''}，已自动追剧`,
        href: `/v/${v.id}`,
        videoId: v.id,
      });
      stats.online++;
    }
    return stats;
  }

  /** 第 epNo 集的所有地址（启用中的源） */
  private async episodeRows(videoId: number, epNo: number) {
    return this.db
      .select({ url: episodes.url, epNo: episodes.epNo, sort: episodes.sort, label: episodes.label, lineId: episodes.lineId, headers: sources.headers })
      .from(episodes)
      .innerJoin(playLines, eq(playLines.id, episodes.lineId))
      .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .where(and(eq(videoSources.videoId, videoId), eq(sources.enabled, true), sql`coalesce(${episodes.epNo}, ${episodes.sort} + 1) = ${epNo}`))
      .orderBy(sql`(${episodes.epNo} is null) asc`, desc(sources.weight), asc(sources.id), asc(videoSources.id), asc(playLines.sort), asc(episodes.sort));
  }

  private async keyFor(videoId: number, epNo: number) {
    const [e] = await this.episodeRows(videoId, epNo);
    return e ? episodeKey(e) : null;
  }

  /** 可播放校验：新集在任一线路上能拉到 m3u8 且有分片（最多试 3 条） */
  private async episodePlayable(videoId: number, epNo: number) {
    const rows = await this.episodeRows(videoId, epNo);
    const probeOpts = this.deps.allowPrivate != null ? { allowPrivate: this.deps.allowPrivate } : {};
    for (const r of rows.slice(0, 3)) {
      if (await playlistPlayable(this.fetchImpl, r.url, r.headers, probeOpts)) return true;
    }
    return false;
  }
}
