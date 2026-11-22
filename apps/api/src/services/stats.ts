import type { StatsRange, WatchStats } from '@vodhub/shared';
import { addDays, isoWeekday, serverTimeZone, zonedDate } from '@vodhub/shared';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { categories, videos, watchDays } from '../db/schema.ts';
import { cardColumns, toCard, type CardRow } from './catalog.ts';

/** 两次上报间隔超过这个时间就不按间隔推算（暂停很久、换了设备等） */
export const MAX_GAP_SEC = 300;
/** 进度前进量最多按 2 倍速算，超过的视为拖动进度条 */
export const MAX_RATE = 2;
const SLACK_SEC = 5;
/** 没有可参考的上一次上报时，最多记这么多（播放页每 15 秒上报一次） */
export const FRESH_CAP_SEC = 20;
/** 一集看到 90% 算看完 */
const DONE_RATIO = 0.9;
/** 一天看满 1 分钟才算“看过” */
const ACTIVE_SEC = 60;
const TOP_N = 10;

export interface ProgressPrev {
  epKey: string;
  positionSec: number;
  updatedAt: Date;
}

export interface ProgressNext {
  videoId: number;
  epKey: string;
  positionSec: number;
  durationSec: number;
}

/** 这次上报应计入的观看秒数和是否看完一集（纯函数，便于测试） */
export function creditFor(prev: ProgressPrev | null, next: ProgressNext, nowMs: number): { seconds: number; completed: boolean } {
  const sameEp = prev?.epKey === next.epKey;
  const delta = sameEp ? next.positionSec - prev!.positionSec : next.positionSec;
  if (!(delta > 0)) return { seconds: 0, completed: false };
  const elapsed = prev ? (nowMs - prev.updatedAt.getTime()) / 1000 : Infinity;
  const cap = elapsed >= 0 && elapsed <= MAX_GAP_SEC ? elapsed * MAX_RATE + SLACK_SEC : FRESH_CAP_SEC;
  const seconds = Math.min(delta, cap);
  const dur = next.durationSec;
  const done = dur >= 60 && next.positionSec >= dur * DONE_RATIO && (!sameEp || prev!.positionSec < dur * DONE_RATIO);
  return { seconds, completed: done && seconds > 0 };
}

export class StatsService {
  constructor(
    private readonly db: Db,
    private readonly tzOf: (userKey: string) => Promise<string> = async () => serverTimeZone(),
    readonly now: () => number = Date.now,
  ) {}

  /** 播放进度上报时调用：prev 是更新前的观看记录 */
  async record(userKey: string, prev: ProgressPrev | null, next: ProgressNext) {
    const now = this.now();
    const { seconds, completed } = creditFor(prev, next, now);
    if (seconds < 0.5 && !completed) return;
    const day = zonedDate(now, await this.tzOf(userKey));
    const done = completed ? 1 : 0;
    await this.db
      .insert(watchDays)
      .values({ userKey, day, videoId: next.videoId, seconds, episodes: [next.epKey], completed: done, updatedAt: new Date(now) })
      .onConflictDoUpdate({
        target: [watchDays.userKey, watchDays.day, watchDays.videoId],
        set: {
          seconds: sql`${watchDays.seconds} + ${seconds}`,
          episodes: sql`case when ${next.epKey}::text = any(${watchDays.episodes}) then ${watchDays.episodes} else array_append(${watchDays.episodes}, ${next.epKey}::text) end`,
          completed: sql`${watchDays.completed} + ${done}`,
          updatedAt: new Date(now),
        },
      });
  }

  async clear(userKey: string) {
    await this.db.delete(watchDays).where(eq(watchDays.userKey, userKey));
  }

  async summary(userKey: string, range: StatsRange): Promise<WatchStats> {
    const tz = await this.tzOf(userKey);
    const today = zonedDate(this.now(), tz);
    const start = range > 0 ? addDays(today, -(range - 1)) : null;

    // 每天合计（全部记录）：连续天数、活跃天数、每日图表都从这里算
    const perDay = await this.db
      .select({ day: watchDays.day, s: sql<number>`sum(${watchDays.seconds})::float8` })
      .from(watchDays)
      .where(eq(watchDays.userKey, userKey))
      .groupBy(watchDays.day)
      .orderBy(watchDays.day);
    const dayMap = new Map(perDay.map((d) => [d.day, Number(d.s)]));
    const inRange = (d: string) => !start || d >= start;

    // 范围内的明细，按影片和分类汇总
    const rows = await this.db
      .select({
        day: watchDays.day,
        videoId: watchDays.videoId,
        seconds: watchDays.seconds,
        episodes: watchDays.episodes,
        completed: watchDays.completed,
        catSlug: categories.slug,
        catName: categories.name,
      })
      .from(watchDays)
      .innerJoin(videos, eq(videos.id, watchDays.videoId))
      .leftJoin(categories, eq(categories.id, videos.categoryId))
      .where(and(eq(watchDays.userKey, userKey), start ? gte(watchDays.day, start) : undefined));

    const byVideo = new Map<number, { seconds: number; eps: Set<string>; lastDay: string }>();
    const byCat = new Map<string, { slug: string | null; name: string; seconds: number }>();
    let seconds = 0;
    let completed = 0;
    for (const r of rows) {
      seconds += r.seconds;
      completed += r.completed;
      const v = byVideo.get(r.videoId) ?? { seconds: 0, eps: new Set<string>(), lastDay: r.day };
      v.seconds += r.seconds;
      for (const e of r.episodes) v.eps.add(e);
      if (r.day > v.lastDay) v.lastDay = r.day;
      byVideo.set(r.videoId, v);
      const ck = r.catSlug ?? '';
      const c = byCat.get(ck) ?? { slug: r.catSlug, name: r.catName ?? '未分类', seconds: 0 };
      c.seconds += r.seconds;
      byCat.set(ck, c);
    }
    const episodes = [...byVideo.values()].reduce((n, v) => n + v.eps.size, 0);

    const topIds = [...byVideo.entries()]
      .sort((a, b) => b[1].seconds - a[1].seconds)
      .slice(0, TOP_N)
      .map(([id]) => id);
    const cards = topIds.length
      ? new Map(((await this.db.select(cardColumns).from(videos).where(inArray(videos.id, topIds))) as CardRow[]).map((c) => [c.id, toCard(c)]))
      : new Map();
    const top = topIds
      .filter((id) => cards.has(id))
      .map((id) => {
        const v = byVideo.get(id)!;
        return { video: cards.get(id)!, seconds: Math.round(v.seconds), episodes: v.eps.size, lastDay: v.lastDay };
      });

    // 每日：范围内逐日补零；“全部”取最近 365 天
    const span = range > 0 ? range : 365;
    const daily = Array.from({ length: span }, (_, i) => {
      const date = addDays(today, i - span + 1);
      return { date, seconds: Math.round(dayMap.get(date) ?? 0) };
    });

    const weekdays = [0, 0, 0, 0, 0, 0, 0];
    let activeDays = 0;
    for (const [d, s] of dayMap) {
      if (!inRange(d)) continue;
      weekdays[isoWeekday(d) - 1]! += s;
      if (s >= ACTIVE_SEC) activeDays++;
    }

    return {
      range,
      timezone: tz,
      today,
      since: perDay[0]?.day ?? null,
      totals: { seconds: Math.round(seconds), videos: byVideo.size, episodes, completed, activeDays },
      streak: streaks(
        perDay.filter((d) => Number(d.s) >= ACTIVE_SEC).map((d) => d.day),
        today,
      ),
      daily,
      top,
      categories: [...byCat.values()].map((c) => ({ ...c, seconds: Math.round(c.seconds) })).sort((a, b) => b.seconds - a.seconds),
      weekdays: weekdays.map(Math.round),
    };
  }
}

/** 连续观看天数：今天还没看时，从昨天往前数也算“当前连续” */
export function streaks(activeDays: string[], today: string): { current: number; longest: number } {
  const set = new Set(activeDays);
  let longest = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of [...set].sort()) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  let cur = set.has(today) ? today : addDays(today, -1);
  let current = 0;
  while (set.has(cur)) {
    current++;
    cur = addDays(cur, -1);
  }
  return { current, longest };
}
