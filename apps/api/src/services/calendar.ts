import type { CalendarDay, CalendarEntry, CalendarWeek, VideoCard } from '@vodhub/shared';
import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { episodeUpdates, subscriptions, videos } from '../db/schema.ts';
import { cardColumns, localDate, toCard } from './catalog.ts';

const DAY = 86400_000;
/** “全站”视图每天最多列多少部 */
const ALL_PER_DAY = 60;
/** 推测更新规律时回看几周 */
const PATTERN_WEEKS = 4;

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** 本地时间某周的周一 0 点 */
function mondayOf(now: Date, offset: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const wd = (d.getDay() + 6) % 7; // 周一 = 0
  d.setDate(d.getDate() - wd + offset * 7);
  return d;
}

/**
 * 更新日历：
 * - 过去和今天：本站实际采集到新集的记录（episode_updates）；
 * - 今天和未来：TMDB 的分集播出日（只列比当前更新集数大的），没有 TMDB 数据时按最近 4 周的更新规律推测（同一个星期几出现 ≥ 2 次）。
 */
export class CalendarService {
  constructor(
    private db: Db,
    private now: () => number = Date.now,
  ) {}

  async week(userKey: string, scope: 'following' | 'all', offset: number): Promise<CalendarWeek> {
    const now = new Date(this.now());
    const start = mondayOf(now, offset);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    const today = localDate(now);
    const days: CalendarDay[] = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      const date = localDate(d);
      return { date, weekday: i + 1, today: date === today, entries: [] };
    });
    const dayOf = (date: string) => days.find((d) => d.date === date);

    const followed = new Set(
      (await this.db.select({ id: subscriptions.videoId }).from(subscriptions).where(eq(subscriptions.userKey, userKey))).map((r) => r.id),
    );
    if (scope === 'following' && followed.size === 0) return { scope, offset, days };
    const inScope = scope === 'following' ? inArray(episodeUpdates.videoId, [...followed]) : undefined;

    // 1. 已更新：每部剧每天合并成一条（取当天最大集数、最后更新时间）
    const updates = await this.db
      .select({
        videoId: episodeUpdates.videoId,
        day: sql<string>`to_char(${episodeUpdates.at} at time zone ${tzName()}, 'YYYY-MM-DD')`,
        ep: sql<number>`max(${episodeUpdates.toEp})::int`,
        at: sql<Date>`max(${episodeUpdates.at})`,
      })
      .from(episodeUpdates)
      .where(and(gte(episodeUpdates.at, start), lt(episodeUpdates.at, end), inScope))
      .groupBy(episodeUpdates.videoId, sql`2`)
      .orderBy(desc(sql`4`));

    const perDay = new Map<string, number>();
    const picked: typeof updates = [];
    // 全站视图：追的剧优先，其余按时间，每天最多 ALL_PER_DAY 部
    const sorted = scope === 'all' ? [...updates].sort((a, b) => Number(followed.has(b.videoId)) - Number(followed.has(a.videoId))) : updates;
    for (const u of sorted) {
      const n = perDay.get(u.day) ?? 0;
      if (scope === 'all' && n >= ALL_PER_DAY) continue;
      perDay.set(u.day, n + 1);
      picked.push(u);
    }

    // 2. 未来播出：TMDB 排期 + 规律推测，只看未完结的剧
    const future = days.filter((d) => d.date >= today);
    const candidates = future.length
      ? await this.db
          .select({ id: videos.id, airDates: videos.airDates, latestEp: videos.latestEp })
          .from(videos)
          .where(
            and(
              eq(videos.isFinished, false),
              scope === 'following'
                ? inArray(videos.id, [...followed])
                : sql`(${videos.airDates} is not null or ${videos.id} in (select ${episodeUpdates.videoId} from ${episodeUpdates} where ${episodeUpdates.at} >= ${new Date(now.getTime() - PATTERN_WEEKS * 7 * DAY)}))`,
            ),
          )
      : [];

    const planned: { videoId: number; date: string; kind: 'aired' | 'expected'; ep: number | null }[] = [];
    const noSchedule: typeof candidates = [];
    for (const v of candidates) {
      if (v.airDates?.length) {
        for (const a of v.airDates) {
          if (a.date < today || (v.latestEp != null && a.ep <= v.latestEp)) continue;
          if (dayOf(a.date)) planned.push({ videoId: v.id, date: a.date, kind: 'aired', ep: a.ep });
        }
      } else noSchedule.push(v);
    }
    if (noSchedule.length) {
      const since = new Date(now.getTime() - PATTERN_WEEKS * 7 * DAY);
      const hist = await this.db
        .select({
          videoId: episodeUpdates.videoId,
          wd: sql<number>`extract(isodow from ${episodeUpdates.at} at time zone ${tzName()})::int`,
          n: sql<number>`count(distinct date_trunc('day', ${episodeUpdates.at} at time zone ${tzName()}))::int`,
        })
        .from(episodeUpdates)
        .where(and(gte(episodeUpdates.at, since), inArray(episodeUpdates.videoId, noSchedule.map((v) => v.id))))
        .groupBy(episodeUpdates.videoId, sql`2`);
      const updatedToday = new Set(picked.filter((u) => u.day === today).map((u) => u.videoId));
      for (const h of hist) {
        if (h.n < 2) continue;
        for (const d of future) {
          if (d.weekday !== h.wd) continue;
          if (d.date === today && updatedToday.has(h.videoId)) continue;
          planned.push({ videoId: h.videoId, date: d.date, kind: 'expected', ep: null });
        }
      }
    }
    // 全站视图下推测条目太多时只保留追的剧和 TMDB 排期
    const plannedKept =
      scope === 'all' && planned.length > ALL_PER_DAY * 7 ? planned.filter((p) => p.kind === 'aired' || followed.has(p.videoId)) : planned;

    // 3. 补上卡片信息
    const ids = [...new Set([...picked.map((u) => u.videoId), ...plannedKept.map((p) => p.videoId)])];
    const cards = new Map<number, VideoCard>();
    if (ids.length) {
      const rows = await this.db.select(cardColumns).from(videos).where(and(inArray(videos.id, ids), isNotNull(videos.id)));
      for (const r of rows) cards.set(r.id, toCard(r));
    }
    for (const u of picked) {
      const card = cards.get(u.videoId);
      const d = dayOf(u.day);
      if (!card || !d) continue;
      d.entries.push({ video: card, kind: 'updated', ep: u.ep, time: hhmm(new Date(u.at)), following: followed.has(u.videoId) });
    }
    for (const p of plannedKept) {
      const card = cards.get(p.videoId);
      const d = dayOf(p.date);
      if (!card || !d) continue;
      // 今天已经更新过的剧不再显示“今天播出”
      if (d.entries.some((e) => e.video.id === p.videoId)) continue;
      d.entries.push({ video: card, kind: p.kind, ep: p.ep, time: null, following: followed.has(p.videoId) });
    }
    const rank: Record<CalendarEntry['kind'], number> = { updated: 0, aired: 1, expected: 2 };
    for (const d of days) {
      d.entries.sort(
        (a, b) =>
          Number(b.following) - Number(a.following) ||
          rank[a.kind] - rank[b.kind] ||
          (b.time ?? '').localeCompare(a.time ?? '') ||
          a.video.title.localeCompare(b.video.title, 'zh-CN'),
      );
    }
    return { scope, offset, days };
  }
}

/** 服务器本地时区名（数据库按它把时间换成本地日期） */
function tzName() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
