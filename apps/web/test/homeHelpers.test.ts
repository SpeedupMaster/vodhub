import type { UpNextItem, VideoCard } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  buildFallbackSlides,
  buildUpNextView,
  filterLatestBlocks,
  formatCompactCount,
  formatRating,
  formatRemainingLabel,
  sliceRailPage,
  sumTodayCount,
  withImgWidth,
} from '../src/lib/homeHelpers.ts';

function makeVideo(overrides: Partial<VideoCard> = {}): VideoCard {
  return {
    id: 1,
    title: '葬送的芙莉莲',
    poster: '/api/img/poster/1?v=abc',
    year: 2023,
    area: '日本',
    remarks: null,
    isFinished: false,
    latestEp: 26,
    totalEps: 28,
    categoryId: 4,
    updatedAt: '2026-12-05T10:00:00Z',
    rating: 8.9,
    ...overrides,
  };
}

describe('formatRating', () => {
  it('formats positive finite numbers to 1 decimal and rejects null/zero/invalid', () => {
    expect(formatRating(8.94)).toBe('8.9');
    expect(formatRating(9)).toBe('9.0');
    expect(formatRating(0)).toBeNull();
    expect(formatRating(-1)).toBeNull();
    expect(formatRating(null)).toBeNull();
    expect(formatRating(undefined)).toBeNull();
    expect(formatRating(Number.NaN)).toBeNull();
  });
});

describe('formatRemainingLabel', () => {
  it('returns rounded remaining minutes for active playback', () => {
    expect(formatRemainingLabel(7092, 9840)).toBe('剩 46 分钟');
    expect(formatRemainingLabel(1400, 1450)).toBe('剩 1 分钟');
    expect(formatRemainingLabel(1450, 1450)).toBeNull();
    expect(formatRemainingLabel(0, 0)).toBeNull();
  });
});

describe('buildUpNextView', () => {
  const catNames = new Map<number, string>([
    [1, '电视剧'],
    [2, '电影'],
    [4, '动漫'],
  ]);

  it('maps a followed show with fresh episodes cleanly', () => {
    const item: UpNextItem = {
      video: makeVideo(),
      backdrop: '/api/img/backdrop/1?v=xyz',
      overview: '勇者一行人打倒魔王后的新旅程。',
      following: true,
      newEps: 2,
      freshEps: 2,
      history: {
        videoId: 1,
        epKey: 'n24',
        epLabel: '第 24 集',
        lineId: 1,
        positionSec: 1380,
        durationSec: 1440,
        updatedAt: '2026-12-04T10:00:00Z',
      },
      cta: { label: '看 第 25 集', epKey: 'n25' },
      at: '2026-12-05T10:00:00Z',
    };
    const vm = buildUpNextView(item, catNames);
    expect(vm.fresh).toBe(true);
    expect(vm.kicker).toBe('追剧更新 · 新出 2 集');
    expect(vm.cornerTag).toBe('新出 2 集');
    expect(vm.ctaLabel).toBe('看 第 25 集');
    expect(vm.playTo).toBe('/play/1?ep=n25');
    expect(vm.detailTo).toBe('/v/1');
    expect(vm.hasBackdrop).toBe(true);
    expect(vm.ratingLabel).toBe('8.9');
    expect(vm.pct).toBe(92);
    expect(vm.progressLabel).toBe('已看 24 集 · 还有 2 集没看');
    expect(vm.overview).toBe('勇者一行人打倒魔王后的新旅程。');
  });

  it('maps an in-progress movie without fresh episodes using remaining time and resume CTA', () => {
    const item: UpNextItem = {
      video: makeVideo({
        id: 2,
        title: '沙丘 2',
        year: 2024,
        area: '美国',
        categoryId: 2,
        isFinished: true,
        latestEp: 1,
        totalEps: 1,
        remarks: '4K',
        rating: 8.4,
      }),
      backdrop: null,
      overview: null,
      following: false,
      newEps: 0,
      freshEps: 0,
      history: {
        videoId: 2,
        epKey: 'n1',
        epLabel: '正片',
        lineId: 3,
        positionSec: 7092,
        durationSec: 9840,
        updatedAt: '2026-12-05T08:00:00Z',
      },
      cta: { label: '继续 正片', epKey: 'n1' },
      at: '2026-12-05T08:00:00Z',
    };
    const vm = buildUpNextView(item, catNames);
    expect(vm.fresh).toBe(false);
    expect(vm.kicker).toBe('没看完');
    expect(vm.cornerTag).toBe('剩 46 分钟');
    expect(vm.ctaLabel).toBe('从 1:58:12 接着看');
    expect(vm.hasBackdrop).toBe(false);
    expect(vm.pct).toBe(72);
    expect(vm.playTo).toBe('/play/2?ep=n1');
  });

  it('computes accurate progress for an unfollowed multi-episode show after finishing episode 1 of 20', () => {
    const item: UpNextItem = {
      video: makeVideo({
        id: 3,
        title: '漫长的季节',
        year: 2023,
        area: '中国大陆',
        categoryId: 1,
        isFinished: false,
        latestEp: 20,
        totalEps: 20,
        rating: 9.4,
      }),
      backdrop: null,
      overview: null,
      following: false,
      newEps: 0,
      freshEps: 0,
      history: {
        videoId: 3,
        epKey: 'n1',
        epLabel: '第 1 集',
        lineId: 1,
        positionSec: 2650,
        durationSec: 2700,
        updatedAt: '2026-12-05T08:00:00Z',
      },
      cta: { label: '看 第 2 集', epKey: 'n2' },
      at: '2026-12-05T08:00:00Z',
    };
    const vm = buildUpNextView(item, catNames);
    expect(vm.inProgress).toBe(false);
    expect(vm.progressLabel).toBe('第 1 集 已看完');
    expect(vm.pct).toBe(5);
  });
});

describe('sliceRailPage', () => {
  const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  it('slices 12 items into 2 pages of 6 or 3 pages of 4 and clamps out-of-range page', () => {
    const p1 = sliceRailPage(nums, 0, 6);
    expect(p1).toEqual({ items: [1, 2, 3, 4, 5, 6], page: 0, totalPages: 2, hasPrev: false, hasNext: true });

    const p2 = sliceRailPage(nums, 1, 6);
    expect(p2).toEqual({ items: [7, 8, 9, 10, 11, 12], page: 1, totalPages: 2, hasPrev: true, hasNext: false });

    const clamped = sliceRailPage(nums, 99, 4);
    expect(clamped).toEqual({ items: [9, 10, 11, 12], page: 2, totalPages: 3, hasPrev: true, hasNext: false });

    const neg = sliceRailPage(nums, -3, 6);
    expect(neg.page).toBe(0);
  });

  it('handles empty arrays safely', () => {
    expect(sliceRailPage([], 0, 6)).toEqual({ items: [], page: 0, totalPages: 1, hasPrev: false, hasNext: false });
  });
});

describe('filterLatestBlocks & sumTodayCount', () => {
  const blocks = [
    { category: { id: 1, slug: 'tv', name: '电视剧' }, items: [1, 2], todayCount: 14 },
    { category: { id: 2, slug: 'movie', name: '电影' }, items: [], todayCount: 0 },
    { category: { id: 4, slug: 'anime', name: '动漫' }, items: [3], todayCount: 9 },
  ];

  it('filters non-empty blocks by category id or returns all non-empty when null', () => {
    expect(filterLatestBlocks(blocks, null).map((b) => b.category.id)).toEqual([1, 4]);
    expect(filterLatestBlocks(blocks, 4).map((b) => b.category.id)).toEqual([4]);
    expect(filterLatestBlocks(blocks, 999).map((b) => b.category.id)).toEqual([1, 4]);
    expect(sumTodayCount(blocks)).toBe(23);
  });
});

describe('withImgWidth', () => {
  it('appends or replaces width parameter on local /api/img/ URLs while leaving external/null URLs untouched', () => {
    expect(withImgWidth('/api/img/backdrop/42?v=abcd1234', 1920)).toBe('/api/img/backdrop/42?v=abcd1234&w=1920');
    expect(withImgWidth('/api/img/poster/42', 600)).toBe('/api/img/poster/42?w=600');
    expect(withImgWidth('/api/img/poster/42?v=abc&w=300', 600)).toBe('/api/img/poster/42?v=abc&w=600');
    expect(withImgWidth('https://cdn.example.com/p.jpg', 600)).toBe('https://cdn.example.com/p.jpg');
    expect(withImgWidth(null, 600)).toBeNull();
  });
});

describe('formatCompactCount', () => {
  it('formats positive counts cleanly and caps counts above 999 at 999+', () => {
    expect(formatCompactCount(0)).toBe('');
    expect(formatCompactCount(-5)).toBe('');
    expect(formatCompactCount(Number.NaN)).toBe('');
    expect(formatCompactCount(14)).toBe('14');
    expect(formatCompactCount(999)).toBe('999');
    expect(formatCompactCount(1000)).toBe('999+');
    expect(formatCompactCount(28790)).toBe('999+');
  });
});

describe('buildFallbackSlides', () => {
  const catNames = new Map<number, string>([
    [1, '电视剧'],
    [2, '电影'],
    [4, '动漫'],
  ]);

  it('builds deduplicated slides capped at 4 from featuredFallbacks', () => {
    const v1 = makeVideo({ id: 1, title: '剧集一', categoryId: 1, rating: 8.8 });
    const v2 = makeVideo({
      id: 2,
      title: '电影二',
      categoryId: 2,
      isFinished: true,
      latestEp: 1,
      totalEps: 1,
      remarks: '4K',
      rating: 8.2,
    });
    const v3 = makeVideo({ id: 3, title: '动漫三', categoryId: 4, rating: null });
    const v4 = makeVideo({ id: 4, title: '剧集四', categoryId: 1 });
    const v5 = makeVideo({ id: 5, title: '剧集五', categoryId: 1 });

    const slides = buildFallbackSlides(
      {
        featuredFallback: { video: v1, backdrop: '/api/img/backdrop/1', overview: '简介一' },
        featuredFallbacks: [
          { video: v1, backdrop: '/api/img/backdrop/1', overview: '简介一' },
          { video: v1, backdrop: '/api/img/backdrop/1', overview: '重复项' },
          { video: v2, backdrop: '/api/img/backdrop/2', overview: '简介二' },
          { video: v3, backdrop: null, overview: null },
          { video: v4, backdrop: '/api/img/backdrop/4', overview: '简介四' },
          { video: v5, backdrop: '/api/img/backdrop/5', overview: '简介五' },
        ],
        latest: [],
      },
      catNames,
    );

    expect(slides).toHaveLength(4);
    expect(slides.map((s) => s.video.id)).toEqual([1, 2, 3, 4]);
    expect(slides[0]?.metaParts).toEqual(['2023', '日本', '电视剧', '更新至第 26 集']);
    expect(slides[0]?.ratingLabel).toBe('8.8');
    expect(slides[1]?.metaParts).toEqual(['2023', '日本', '电影', '4K']);
    expect(slides[2]?.ratingLabel).toBeNull();
  });

  it('falls back to single featuredFallback or first latest video when featuredFallbacks is absent', () => {
    const v1 = makeVideo({ id: 10, title: '旧接口兜底', categoryId: 1 });
    const fromSingle = buildFallbackSlides(
      {
        featuredFallback: { video: v1, backdrop: '/api/img/backdrop/10', overview: '单条简介' },
        latest: [],
      },
      catNames,
    );
    expect(fromSingle).toHaveLength(1);
    expect(fromSingle[0]?.video.id).toBe(10);

    const v2 = makeVideo({ id: 20, title: '最新片库兜底', categoryId: 2 });
    const fromLatest = buildFallbackSlides(
      {
        featuredFallback: null,
        latest: [{ category: { id: 2, slug: 'movie', name: '电影' }, items: [v2], todayCount: 3 }],
      },
      catNames,
    );
    expect(fromLatest).toHaveLength(1);
    expect(fromLatest[0]?.video.id).toBe(20);
    expect(fromLatest[0]?.backdrop).toBeNull();
  });
});
