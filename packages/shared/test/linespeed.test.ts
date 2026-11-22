import { describe, expect, it } from 'vitest';
import { mergeSpeeds, preferFastest, pruneSpeeds, recordSpeed, SPEED_MIN_GOOD, SPEED_TTL_MS, speedKey, type SpeedBook } from '../src/linespeed.ts';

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
    const cases: Record<number, number>[] = [{ 10: 1 * MB, 20: 1.2 * MB }, { 20: SPEED_MIN_GOOD - 1 }, { 10: 5 * MB, 20: 1 * MB }, {}];
    for (const m of cases) {
      const r = preferFastest(cands, keyOf, usable, book(m), NOW);
      expect(r.moved).toBeNull();
      expect(r.order).toBe(cands);
    }
  });

  it('不可用的线路即使测得快也不挪；第一条不可用时，可用且够快的就挪', () => {
    const list: C[] = [{ id: 1, src: 10, ok: false }, { id: 2, src: 20 }, { id: 3, src: 30, ok: false }];
    const r = preferFastest(list, keyOf, usable, book({ 10: 9 * MB, 20: 1 * MB, 30: 8 * MB }), NOW);
    expect(ids(r)).toEqual([2, 1, 3]);
  });

  it('过期的记录不参考', () => {
    const b = book({ 30: 4 * MB });
    b[speedKey(30, false)]!.at = NOW - SPEED_TTL_MS - 1;
    expect(preferFastest(cands, keyOf, usable, b, NOW).moved).toBeNull();
  });
});

describe('mergeSpeeds（多设备同步）', () => {
  const s = (bps: number, at: number, n = 1) => ({ bps, at, n });

  it('同一条线路取较新的一次，两边各自独有的都保留', () => {
    const laptop: SpeedBook = { '1:d': s(4 * MB, NOW - 1000, 3), '2:p': s(1 * MB, NOW - 5000) };
    const phone: SpeedBook = { '1:d': s(0.5 * MB, NOW - 2000, 9), '3:d': s(2 * MB, NOW - 100) };
    const m = mergeSpeeds(laptop, phone, NOW);
    expect(m['1:d']).toEqual(laptop['1:d']);
    expect(m['2:p']).toEqual(laptop['2:p']);
    expect(m['3:d']).toEqual(phone['3:d']);
  });

  it('交换律、幂等；时间相同取样本多的', () => {
    const a: SpeedBook = { '1:d': s(1 * MB, NOW - 10, 2), '2:d': s(3 * MB, NOW - 20) };
    const b: SpeedBook = { '1:d': s(2 * MB, NOW - 10, 5), '4:p': s(1 * MB, NOW - 30) };
    const ab = mergeSpeeds(a, b, NOW);
    expect(ab).toEqual(mergeSpeeds(b, a, NOW));
    expect(mergeSpeeds(ab, b, NOW)).toEqual(ab);
    expect(ab['1:d']!.n).toBe(5);
  });

  it('清除时间之前的记录丢掉，过期的也丢掉', () => {
    const a: SpeedBook = { '1:d': s(1 * MB, NOW - 100), '2:d': s(1 * MB, NOW - 10), '3:d': s(1 * MB, NOW - SPEED_TTL_MS - 1) };
    expect(Object.keys(mergeSpeeds(a, {}, NOW, NOW - 50))).toEqual(['2:d']);
  });

  it('合起来超过上限时只留最近的 200 条', () => {
    const a: SpeedBook = {};
    const b: SpeedBook = {};
    for (let i = 0; i < 150; i++) {
      a[`${i}:d`] = s(MB, NOW - i * 2);
      b[`${i}:p`] = s(MB, NOW - i * 2 - 1);
    }
    const m = mergeSpeeds(a, b, NOW);
    expect(Object.keys(m)).toHaveLength(200);
    expect(m['0:d']).toBeTruthy();
    expect(m['149:d']).toBeUndefined();
  });
});
