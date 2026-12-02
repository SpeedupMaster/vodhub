import { describe, expect, it } from 'vitest';
import {
  initialWindowStart,
  latestWindowStart,
  nextSeenTarget,
  shiftWindowStart,
  windowCells,
  windowRanges,
} from '../src/lib/followWindow.ts';

describe('followWindow', () => {
  it('anchors initial window cleanly for short, mid-way, caught-up, and 288-ep shows', () => {
    expect(initialWindowStart(1, 8, 12, 12)).toBe(1);
    expect(initialWindowStart(0, 12, 12, 12)).toBe(1);
    expect(initialWindowStart(1, 288, 288, 12)).toBe(1);
    expect(initialWindowStart(26, 40, 40, 12)).toBe(25);
    expect(initialWindowStart(28, 28, 28, 12)).toBe(17);
    expect(initialWindowStart(288, 288, 288, 12)).toBe(277);
  });

  it('shifts window within bounds and jumps to latest segment', () => {
    expect(shiftWindowStart(1, -1, 288, 12)).toBe(1);
    expect(shiftWindowStart(1, 1, 288, 12)).toBe(13);
    expect(shiftWindowStart(270, 1, 288, 12)).toBe(277);
    expect(latestWindowStart(288, 288, 12)).toBe(277);
    expect(latestWindowStart(8, 12, 12)).toBe(1);
  });

  it('derives four-state cells (seen, fresh, aired, future) accurately', () => {
    const cells = windowCells({ start: 1, pageSize: 12, seenEp: 1, latestEp: 8, freshEps: 2, total: 12 });
    expect(cells.map((c) => c.state)).toEqual([
      'seen',
      'aired',
      'aired',
      'aired',
      'aired',
      'aired',
      'fresh',
      'fresh',
      'future',
      'future',
      'future',
      'future',
    ]);
    expect(cells[0]?.ep).toBe(1);
    expect(cells[11]?.ep).toBe(12);
  });

  it('handles click target including undo on second click of last seen episode and rejects future', () => {
    expect(nextSeenTarget(5, 1, 8)).toBe(5);
    expect(nextSeenTarget(1, 1, 8)).toBe(0);
    expect(nextSeenTarget(5, 5, 8)).toBe(4);
    expect(nextSeenTarget(9, 1, 8)).toBeNull();
  });

  it('builds mobile jump ranges without flooding for 288-ep series', () => {
    const ranges = windowRanges(288, 15, 1);
    expect(ranges.length).toBeLessThanOrEqual(5);
    expect(ranges[0]).toEqual({ start: 1, end: 15, label: '1–15' });
    expect(ranges[ranges.length - 1]).toEqual({ start: 274, end: 288, label: '最新 274–288' });
  });
});
