import type { CalendarDay, FavoriteItem, WatchStats, WatchStatsTop } from '@vodhub/shared';
import { WEEKDAYS, durText } from './duration.ts';

export type FavoriteFolderFilter = 'all' | 'none' | number;
export type FavoriteStatusFilter = 'all' | 'unseen' | 'started' | 'following';
export type FavoriteSortKey = 'added' | 'updated' | 'title';

export function countFavoriteStatuses(items: FavoriteItem[]) {
  let started = 0;
  let following = 0;
  for (const item of items) {
    if (item.history) started += 1;
    if (item.following) following += 1;
  }
  return {
    all: items.length,
    started,
    unseen: items.length - started,
    following,
  };
}

export function filterFavorites(
  items: FavoriteItem[],
  opts: { folder: FavoriteFolderFilter; status: FavoriteStatusFilter; sort: FavoriteSortKey },
): FavoriteItem[] {
  let list = items.filter((item) => {
    if (opts.folder === 'none' && item.folderId != null) return false;
    if (typeof opts.folder === 'number' && item.folderId !== opts.folder) return false;
    if (opts.status === 'unseen' && item.history) return false;
    if (opts.status === 'started' && !item.history) return false;
    if (opts.status === 'following' && !item.following) return false;
    return true;
  });

  list = [...list];
  if (opts.sort === 'updated') {
    list.sort((a, b) => b.video.updatedAt.localeCompare(a.video.updatedAt));
  } else if (opts.sort === 'title') {
    list.sort((a, b) => a.video.title.localeCompare(b.video.title, 'zh-CN'));
  } else {
    list.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  }
  return list;
}

export function visibleCalendarDays(
  days: CalendarDay[],
  opts: { selectedDate: string | null; hideEmpty: boolean },
): CalendarDay[] {
  if (opts.selectedDate) {
    const found = days.find((d) => d.date === opts.selectedDate);
    if (found) return [found];
  }
  return opts.hideEmpty ? days.filter((d) => d.entries.length > 0) : days;
}

export function summarizeCalendarWeek(days: CalendarDay[]) {
  const today = days.find((d) => d.today);
  const totalCount = days.reduce((sum, d) => sum + d.entries.length, 0);
  if (today) {
    const freshToday = new Set(today.entries.filter((e) => e.kind === 'updated').map((e) => e.video.id)).size;
    const upcomingCount = days
      .filter((d) => d.date > today.date)
      .reduce((sum, d) => sum + d.entries.length, 0);
    return {
      hasToday: true,
      freshToday,
      upcomingCount,
      totalCount,
      headline: upcomingCount ? `本周接下来还有 ${upcomingCount} 次播出或预计更新` : '本周接下来没有排期',
    };
  }
  return {
    hasToday: false,
    freshToday: 0,
    upcomingCount: 0,
    totalCount,
    headline: totalCount ? `这一周共 ${totalCount} 条记录` : '这一周没有排期或更新',
  };
}

export const CINEMA_CAT_TOKENS = [
  'var(--cat-1)',
  'var(--cat-2)',
  'var(--cat-3)',
  'var(--cat-4)',
  'var(--cat-5)',
  'var(--cat-6)',
] as const;

export interface CategoryShareRow {
  key: string;
  name: string;
  seconds: number;
  color: string;
  share: number;
}

export function buildCategoryShares(
  categories: { slug: string | null; name: string; seconds: number }[],
): CategoryShareRow[] {
  if (!categories.length) return [];
  const total = Math.max(1, categories.reduce((sum, c) => sum + c.seconds, 0));
  const main = categories.slice(0, 5);
  const rest = categories.slice(5).reduce((sum, c) => sum + c.seconds, 0);
  const rows = main.map((c) => ({ key: c.slug ?? c.name, name: c.name, seconds: c.seconds }));
  if (rest > 0) rows.push({ key: '_rest', name: '其他', seconds: rest });
  return rows.map((c, idx) => ({
    ...c,
    color: CINEMA_CAT_TOKENS[c.key === '_rest' ? 5 : idx] ?? 'var(--cat-6)',
    share: Math.round((c.seconds / total) * 100),
  }));
}

export function topShowSharePct(itemSeconds: number, totalSeconds: number): number {
  if (totalSeconds <= 0 || itemSeconds <= 0) return 0;
  return Math.min(100, Math.round((itemSeconds / totalSeconds) * 100));
}

export function selectTopShows(
  top: WatchStatsTop[],
  opts?: { minSeconds?: number; limit?: number; expanded?: boolean },
) {
  const minSeconds = opts?.minSeconds ?? 60;
  const limit = opts?.limit ?? 5;
  const expanded = opts?.expanded ?? false;

  const substantive = top.filter((t) => t.seconds >= minSeconds);
  const pool = substantive.length > 0 ? substantive : top;
  const visible = expanded ? pool : pool.slice(0, limit);

  return {
    first: visible[0] ?? null,
    rest: visible.slice(1),
    hiddenCount: Math.max(0, pool.length - visible.length),
    totalShownPool: pool.length,
  };
}

export function buildStatsInsight(stats: WatchStats, rangeDays: number): string {
  if (stats.totals.seconds <= 0) return '这段时间还没有观看记录';
  const parts: string[] = [];
  if (rangeDays > 0) {
    parts.push(`日均 ${durText(stats.totals.seconds / rangeDays)}`);
  }
  const maxWd = Math.max(0, ...stats.weekdays);
  if (maxWd > 0) {
    const peakDay = WEEKDAYS[stats.weekdays.indexOf(maxWd)];
    if (peakDay) parts.push(`${peakDay}最常看`);
  }
  if (stats.totals.episodes > 0) {
    const rate = Math.min(100, Math.round((stats.totals.completed / stats.totals.episodes) * 100));
    parts.push(`完播率 ${rate}%`);
  }
  return parts.join(' · ');
}
