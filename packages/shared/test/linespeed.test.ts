import { describe, expect, it } from 'vitest';
import {
  preferFastest,
  pruneSpeeds,
  recordSpeed,
  SPEED_MAX_PLAUSIBLE,
  SPEED_MIN_GOOD,
  SPEED_TTL_MS,
  type SpeedBook,
  speedKey,
} from '../src/linespeed.ts';

const MB = 1024 * 1024;
const NOW = 1_800_000_000_000;

interface C {
  id: number;
  src: number;
  ok?: boolean;
}
const cands: C[] = [
  { id: 1, src: 10 },
  { id: 2, src: 20 },
  { id: 3, src: 30 },
];
const keyOf = (c: C) => speedKey(c.src, false);
const usable = (c: C) => c.ok !== false;
const ids = (r: { order: C[] }) => r.order.map((c) => c.id);

describe('线路速度记录', () => {
  it('指数加权；失败减半；过期的从头算', () => {
    let b: SpeedBook = {};
    b = recordSpeed(b, 'a', 1 * MB, NOW);
    expect(b.a).toEqual({ bps: MB, at: NOW, n: 1 });
    b = recordSpeed(b, 'a', 2 * MB, NOW + 1);
    expect(b.a!.bps).toBeCloseTo(1.3 * MB);
    b = recordSpeed(b, 'a', 3 * MB, NOW + 2, 0.7);
    expect(b.a!.bps).toBeCloseTo(1.3 * MB * 0.3 + 3 * MB * 0.7);
    const before = b.a!.bps;
    b = recordSpeed(b, 'a', 0, NOW + 3);
    expect(b.a).toMatchObject({ bps: before / 2, n: 4 });
    b = recordSpeed(b, 'a', 5 * MB, NOW + SPEED_TTL_MS + 10);
    expect(b.a).toMatchObject({ bps: 5 * MB, n: 1 });
  });

  it('清掉过期的，只留最近 200 条', () => {
    const b: SpeedBook = { old: { bps: 1, at: NOW - SPEED_TTL_MS - 1, n: 1 } };
    for (let i = 0; i < 250; i++) b[`k${i}`] = { bps: 1, at: NOW - i, n: 1 };
    const p = pruneSpeeds(b, NOW);
    expect(Object.keys(p)).toHaveLength(200);
    expect(p.old).toBeUndefined();
    expect(p.k0).toBeDefined();
    expect(p.k249).toBeUndefined();
  });

  it('键区分源和是否走代理', () => {
    expect(speedKey(7, true)).toBe('7:p');
    expect(speedKey(7, false)).toBe('7:d');
  });

  it('过滤浏览器缓存导致的虚高异常测速值，并自动清理已有污染记录', () => {
    let b: SpeedBook = recordSpeed({}, 'a', 200 * 1024, NOW);
    // 浏览器磁盘缓存命中产生的 1.2 GB/s 假速度不能污染已有记录
    b = recordSpeed(b, 'a', 1200 * MB, NOW + 1000);
    expect(b.a?.bps).toBe(200 * 1024);
    expect(b.a?.n).toBe(1);

    // 历史 localStorage 里已经污染的 379 MB/s 记录会在 pruneSpeeds 时自动丢弃
    const polluted: SpeedBook = {
      bad: { bps: 379 * MB, at: NOW, n: 3 },
      ok: { bps: 4 * MB, at: NOW, n: 2 },
    };
    const cleaned = pruneSpeeds(polluted, NOW);
    expect(cleaned.bad).toBeUndefined();
    expect(cleaned.ok?.bps).toBe(4 * MB);
    expect(SPEED_MAX_PLAUSIBLE).toBe(64 * MB);
  });
});

describe('优先用本机较快的线路', () => {
  const book = (m: Record<number, number>): SpeedBook =>
    Object.fromEntries(Object.entries(m).map(([src, bps]) => [speedKey(Number(src), false), { bps, at: NOW, n: 1 }]));

  it('明显更快的挪到第一位，其余保持原顺序', () => {
    const r = preferFastest(cands, keyOf, usable, book({ 10: 1 * MB, 30: 4 * MB }), NOW);
    expect(ids(r)).toEqual([3, 1, 2]);
    expect(r.moved?.id).toBe(3);
  });

  it('第一条没有记录时，只要最快的够快就挪', () => {
    expect(ids(preferFastest(cands, keyOf, usable, book({ 20: 2 * MB }), NOW))).toEqual([2, 1, 3]);
  });

  it('快得不多、不够快、已经是第一、没有记录：都不动', () => {
    const cases: Record<number, number>[] = [
      { 10: 1 * MB, 20: 1.2 * MB },
      { 20: SPEED_MIN_GOOD - 1 },
      { 10: 5 * MB, 20: 1 * MB },
      {},
    ];
    for (const m of cases) {
      const r = preferFastest(cands, keyOf, usable, book(m), NOW);
      expect(r.moved).toBeNull();
      expect(r.order).toBe(cands);
    }
  });

  it('不可用的线路即使测得快也不挪；第一条不可用时，可用且够快的就挪', () => {
    const list: C[] = [
      { id: 1, src: 10, ok: false },
      { id: 2, src: 20 },
      { id: 3, src: 30, ok: false },
    ];
    const r = preferFastest(list, keyOf, usable, book({ 10: 9 * MB, 20: 1 * MB, 30: 8 * MB }), NOW);
    expect(ids(r)).toEqual([2, 1, 3]);
  });

  it('过期的记录不参考', () => {
    const b = book({ 30: 4 * MB });
    b[speedKey(30, false)]!.at = NOW - SPEED_TTL_MS - 1;
    expect(preferFastest(cands, keyOf, usable, b, NOW).moved).toBeNull();
  });
});
