import type { StatsRange, WatchStats, WatchStatsTop, YearReview } from '@vodhub/shared';
import { addDays, isoWeekday, serverTimeZone, zonedDate } from '@vodhub/shared';
import { and, asc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { categories, videos, watchDays } from '../db/schema.ts';
import { type CardRow, cardColumns, toCard } from './video-cards.ts';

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
export function creditFor(
  prev: ProgressPrev | null,
  next: ProgressNext,
  nowMs: number,
): { seconds: number; completed: boolean } {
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

  /** 播放进度上报时调用：prev 是更新前的观看记录；可复用外部事务 dbOverride */
  async record(userKey: string, prev: ProgressPrev | null, next: ProgressNext, dbOverride: Db = this.db) {
    const now = this.now();
    const { seconds, completed } = creditFor(prev, next, now);
    if (seconds < 0.5 && !completed) return;
    const day = zonedDate(now, await this.tzOf(userKey));
    const done = completed ? 1 : 0;
    await dbOverride
      .insert(watchDays)
      .values({
        userKey,
        day,
        videoId: next.videoId,
        seconds,
        episodes: [next.epKey],
        completed: done,
        updatedAt: new Date(now),
      })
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
    const cards = await this.cards(topIds);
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
      categories: [...byCat.values()]
        .map((c) => ({ ...c, seconds: Math.round(c.seconds) }))
        .sort((a, b) => b.seconds - a.seconds),
      weekdays: weekdays.map(Math.round),
    };
  }

  /** 影片卡片（按 id 批量查） */
  private async cards(ids: number[]) {
    if (!ids.length) return new Map<number, ReturnType<typeof toCard>>();
    const rows = (await this.db.select(cardColumns).from(videos).where(inArray(videos.id, ids))) as CardRow[];
    return new Map(rows.map((c) => [c.id, toCard(c)]));
  }

  /** 年度回顾；year 不传时取今年（今年没有记录就取最近有记录的一年） */
  async year(userKey: string, year?: number): Promise<YearReview> {
    const tz = await this.tzOf(userKey);
    const thisYear = Number(zonedDate(this.now(), tz).slice(0, 4));
    const years = (
      await this.db
        .selectDistinct({ y: sql<number>`extract(year from ${watchDays.day})::int` })
        .from(watchDays)
        .where(eq(watchDays.userKey, userKey))
    )
      .map((r) => Number(r.y))
      .sort((a, b) => b - a);
    const y = year ?? (years.includes(thisYear) ? thisYear : (years[0] ?? thisYear));
    const from = `${y}-01-01`;
    const to = `${y}-12-31`;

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
      .where(and(eq(watchDays.userKey, userKey), gte(watchDays.day, from), lte(watchDays.day, to)))
      .orderBy(asc(watchDays.day), asc(watchDays.updatedAt));

    const byVideo = new Map<number, { seconds: number; eps: Set<string>; lastDay: string }>();
    const byCat = new Map<string, { slug: string | null; name: string; seconds: number }>();
    const byDay = new Map<string, number>();
    const monthly = Array.from({ length: 12 }, () => 0);
    let seconds = 0;
    let completed = 0;
    for (const r of rows) {
      seconds += r.seconds;
      completed += r.completed;
      monthly[Number(r.day.slice(5, 7)) - 1]! += r.seconds;
      byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.seconds);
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

    // 以前看过的剧：这一年之前就有记录
    const ids = [...byVideo.keys()];
    const before = ids.length
      ? new Set(
          (
            await this.db
              .selectDistinct({ id: watchDays.videoId })
              .from(watchDays)
              .where(and(eq(watchDays.userKey, userKey), lt(watchDays.day, from), inArray(watchDays.videoId, ids)))
          ).map((r) => r.id),
        )
      : new Set<number>();

    const topIds = [...byVideo.entries()]
      .sort((a, b) => b[1].seconds - a[1].seconds)
      .slice(0, 5)
      .map(([id]) => id);
    const firstId = rows[0]?.videoId;
    const cards = await this.cards(firstId != null ? [...new Set([...topIds, firstId])] : topIds);
    const top: WatchStatsTop[] = topIds
      .filter((id) => cards.has(id))
      .map((id) => {
        const v = byVideo.get(id)!;
        return { video: cards.get(id)!, seconds: Math.round(v.seconds), episodes: v.eps.size, lastDay: v.lastDay };
      });

    let busiestDay: YearReview['busiestDay'] = null;
    for (const [date, sec] of byDay) if (!busiestDay || sec > busiestDay.seconds) busiestDay = { date, seconds: sec };
    const maxMonth = Math.max(...monthly);
    const active = [...byDay.entries()].filter(([, sec]) => sec >= ACTIVE_SEC).map(([d]) => d);

    return {
      year: y,
      years,
      timezone: tz,
      totals: {
        seconds: Math.round(seconds),
        videos: byVideo.size,
        episodes: [...byVideo.values()].reduce((n, v) => n + v.eps.size, 0),
        completed,
        activeDays: active.length,
      },
      longestStreak: streaks(active, to).longest,
      monthly: monthly.map(Math.round),
      busiestDay: busiestDay ? { date: busiestDay.date, seconds: Math.round(busiestDay.seconds) } : null,
      busiestMonth: maxMonth > 0 ? monthly.indexOf(maxMonth) + 1 : null,
      top,
      categories: [...byCat.values()]
        .map((c) => ({ ...c, seconds: Math.round(c.seconds) }))
        .sort((a, b) => b.seconds - a.seconds),
      firstWatch: firstId != null && cards.has(firstId) ? { date: rows[0]!.day, video: cards.get(firstId)! } : null,
      newShows: ids.filter((id) => !before.has(id)).length,
    };
  }

  /** 导出全部观看统计（CSV，带 BOM 方便 Excel 打开） */
  async exportCsv(userKey: string): Promise<string> {
    const rows = await this.db
      .select({
        day: watchDays.day,
        videoId: watchDays.videoId,
        title: videos.title,
        cat: categories.name,
        seconds: watchDays.seconds,
        episodes: watchDays.episodes,
        completed: watchDays.completed,
      })
      .from(watchDays)
      .innerJoin(videos, eq(videos.id, watchDays.videoId))
      .leftJoin(categories, eq(categories.id, videos.categoryId))
      .where(eq(watchDays.userKey, userKey))
      .orderBy(asc(watchDays.day), asc(videos.title));
    const lines = [['日期', '影片ID', '片名', '分类', '观看分钟', '观看秒数', '看过的集', '看完集数']];
    for (const r of rows) {
      lines.push([
        r.day,
        String(r.videoId),
        r.title,
        r.cat ?? '未分类',
        (r.seconds / 60).toFixed(1),
        String(Math.round(r.seconds)),
        r.episodes.join(' '),
        String(r.completed),
      ]);
    }
    return BOM + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
}

const BOM = String.fromCharCode(0xfeff);

/** CSV 单元格：含逗号、引号、换行时加引号；以 = + - @ 开头的文本前加单引号，防止表格软件当公式执行 */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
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
