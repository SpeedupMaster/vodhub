import type { CalendarDay, FavoriteItem, VideoCard, WatchStats, WatchStatsTop } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  buildCategoryShares,
  buildStatsInsight,
  countFavoriteStatuses,
  filterFavorites,
  selectTopShows,
  summarizeCalendarWeek,
  topShowSharePct,
  visibleCalendarDays,
} from '../src/lib/myPages.ts';

function video(id: number, title: string, updatedAt = '2026-12-01T10:00:00Z'): VideoCard {
  return {
    id,
    title,
    poster: null,
    year: 2026,
    area: '中国大陆',
    remarks: null,
    isFinished: false,
    latestEp: 12,
    totalEps: 12,
    categoryId: 1,
    updatedAt,
  };
}

function fav(partial: Partial<FavoriteItem> & { id: number; title: string }): FavoriteItem {
  return {
    video: video(partial.id, partial.title, partial.video?.updatedAt),
    addedAt: partial.addedAt ?? '2026-12-01T08:00:00Z',
    history: partial.history ?? null,
    following: partial.following ?? false,
    folderId: partial.folderId ?? null,
    note: partial.note ?? '',
  };
}

describe('myPages — favorites helpers', () => {
  const sample: FavoriteItem[] = [
    fav({
      id: 1,
      title: '漫长的季节',
      folderId: 10,
      addedAt: '2026-12-02T01:00:00Z',
      history: { epLabel: '第9集', positionSec: 600, durationSec: 2400, updatedAt: '2026-12-02T01:00:00Z' },
    }),
    fav({ id: 2, title: '沙丘 2', folderId: 20, addedAt: '2026-12-01T01:00:00Z', following: false }),
    fav({
      id: 3,
      title: '独一无二的浪漫',
      folderId: 10,
      addedAt: '2026-12-03T01:00:00Z',
      following: true,
      video: video(3, '独一无二的浪漫', '2026-12-04T00:00:00Z'),
    }),
    fav({
      id: 4,
      title: '唐朝诡事录',
      folderId: null,
      addedAt: '2026-11-30T01:00:00Z',
      following: true,
      history: { epLabel: '第26集', positionSec: 1200, durationSec: 2400, updatedAt: '2026-11-30T01:00:00Z' },
    }),
  ];

  it('counts all, unseen, started, and following statuses accurately', () => {
    expect(countFavoriteStatuses(sample)).toEqual({
      all: 4,
      unseen: 2,
      started: 2,
      following: 2,
    });
  });

  it('filters by folder (all / none / id), status (including following), and sorts without mutating input', () => {
    const originalIds = sample.map((i) => i.video.id);

    expect(filterFavorites(sample, { folder: 'none', status: 'all', sort: 'added' }).map((i) => i.video.id)).toEqual([
      4,
    ]);
    expect(filterFavorites(sample, { folder: 10, status: 'following', sort: 'added' }).map((i) => i.video.id)).toEqual([
      3,
    ]);
    expect(filterFavorites(sample, { folder: 'all', status: 'started', sort: 'added' }).map((i) => i.video.id)).toEqual(
      [1, 4],
    );
    expect(filterFavorites(sample, { folder: 'all', status: 'all', sort: 'updated' })[0]?.video.id).toBe(3);

    expect(sample.map((i) => i.video.id)).toEqual(originalIds);
  });
});

describe('myPages — calendar helpers', () => {
  const days: CalendarDay[] = [
    {
      date: '2026-11-30',
      weekday: 1,
      today: false,
      entries: [{ kind: 'updated', video: video(1, 'A'), ep: 8, time: '05:25', following: true }],
    },
    { date: '2026-12-01', weekday: 2, today: false, entries: [] },
    {
      date: '2026-12-02',
      weekday: 3,
      today: true,
      entries: [{ kind: 'updated', video: video(2, 'B'), ep: 13, time: '08:10', following: true }],
    },
    { date: '2026-12-03', weekday: 4, today: false, entries: [] },
    {
      date: '2026-12-04',
      weekday: 5,
      today: false,
      entries: [{ kind: 'expected', video: video(3, 'C'), ep: 289, time: null, following: true }],
    },
  ];

  it('hides empty days in full-week mode when hideEmpty is true, but keeps selected empty day when focused', () => {
    expect(visibleCalendarDays(days, { selectedDate: null, hideEmpty: true }).map((d) => d.date)).toEqual([
      '2026-11-30',
      '2026-12-02',
      '2026-12-04',
    ]);
    expect(visibleCalendarDays(days, { selectedDate: null, hideEmpty: false }).map((d) => d.date)).toHaveLength(5);
    expect(visibleCalendarDays(days, { selectedDate: '2026-12-01', hideEmpty: true }).map((d) => d.date)).toEqual([
      '2026-12-01',
    ]);
  });

  it('summarizes current week fresh count and upcoming entries', () => {
    const s = summarizeCalendarWeek(days);
    expect(s.hasToday).toBe(true);
    expect(s.freshToday).toBe(1);
    expect(s.upcomingCount).toBe(1);
  });
});

describe('myPages — stats helpers', () => {
  const baseStats: WatchStats = {
    range: 30,
    timezone: 'Asia/Shanghai',
    today: '2026-12-02',
    since: '2026-01-01',
    totals: { seconds: 48.5 * 3600, videos: 12, episodes: 64, completed: 56, activeDays: 22 },
    streak: { current: 7, longest: 14 },
    daily: [],
    top: [],
    categories: [
      { slug: 'anime', name: '动漫', seconds: 4200 },
      { slug: 'tv', name: '电视剧', seconds: 2800 },
      { slug: 'movie', name: '电影', seconds: 1500 },
      { slug: 'doc', name: '纪录片', seconds: 600 },
      { slug: 'variety', name: '综艺', seconds: 500 },
      { slug: 'short', name: '短剧', seconds: 400 },
    ],
    weekdays: [400, 300, 500, 450, 900, 1200, 950],
  };

  it('builds a cinema insight string with daily avg, peak weekday, and completion rate', () => {
    const text = buildStatsInsight(baseStats, 30);
    expect(text).toContain('日均');
    expect(text).toContain('周六最常看');
    expect(text).toContain('完播率 88%');
  });

  it('handles zero-activity stats gracefully without NaN or broken segments', () => {
    const empty: WatchStats = {
      ...baseStats,
      totals: { seconds: 0, videos: 0, episodes: 0, completed: 0, activeDays: 0 },
      weekdays: [0, 0, 0, 0, 0, 0, 0],
    };
    expect(buildStatsInsight(empty, 30)).toBe('这段时间还没有观看记录');
    expect(topShowSharePct(100, 0)).toBe(0);
  });

  it('maps categories into top 5 + rest using harmonized cinema chart CSS tokens', () => {
    const cats = buildCategoryShares(baseStats.categories);
    expect(cats).toHaveLength(6);
    expect(cats[0]).toMatchObject({ name: '动漫', color: 'var(--cat-1)', share: 42 });
    expect(cats[5]).toMatchObject({ key: '_rest', name: '其他', color: 'var(--cat-6)', share: 4 });
  });

  it('calculates top show duration share percentage clamped 0..100', () => {
    expect(topShowSharePct(14.2 * 3600, 48.5 * 3600)).toBe(29);
    expect(topShowSharePct(500, 100)).toBe(100);
  });

  it('filters <60s preview noise and caps default top shows to 5 with expandable remainder', () => {
    const top: WatchStatsTop[] = [
      { video: video(1, 'S1'), seconds: 3960, episodes: 4, lastDay: '2026-11-24' },
      { video: video(2, 'S2'), seconds: 1980, episodes: 1, lastDay: '2026-11-24' },
      { video: video(3, 'S3'), seconds: 240, episodes: 3, lastDay: '2026-11-24' },
      { video: video(4, 'S4'), seconds: 90, episodes: 1, lastDay: '2026-11-24' },
      { video: video(5, 'S5'), seconds: 70, episodes: 1, lastDay: '2026-11-24' },
      { video: video(6, 'S6'), seconds: 65, episodes: 1, lastDay: '2026-11-24' },
      { video: video(7, 'Noise1'), seconds: 25, episodes: 2, lastDay: '2026-11-24' },
      { video: video(8, 'Noise2'), seconds: 10, episodes: 1, lastDay: '2026-11-24' },
    ];

    const collapsed = selectTopShows(top);
    expect(collapsed.first?.video.id).toBe(1);
    expect(collapsed.rest.map((x) => x.video.id)).toEqual([2, 3, 4, 5]);
    expect(collapsed.hiddenCount).toBe(1);
    expect(collapsed.totalShownPool).toBe(6);

    const expanded = selectTopShows(top, { expanded: true });
    expect(expanded.rest.map((x) => x.video.id)).toEqual([2, 3, 4, 5, 6]);
    expect(expanded.hiddenCount).toBe(0);

    // Fallback when every entry is under 60s: still show them instead of blank
    const onlyShort = selectTopShows(top.slice(6));
    expect(onlyShort.first?.video.id).toBe(7);
    expect(onlyShort.rest.map((x) => x.video.id)).toEqual([8]);
  });
});
