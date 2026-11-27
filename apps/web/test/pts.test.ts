import { describe, expect, it } from 'vitest';
import { findNearbyBufferedStart, isTimeBuffered, type BufferedLike } from '../src/lib/pts.ts';

function ranges(pairs: [number, number][]): BufferedLike {
  return {
    get length() {
      return pairs.length;
    },
    start(i: number) {
      return pairs[i]![0];
    },
    end(i: number) {
      return pairs[i]![1];
    },
  };
}

describe('pts buffer helpers', () => {
  describe('isTimeBuffered', () => {
    it('returns false for empty ranges', () => {
      expect(isTimeBuffered(ranges([]), 10)).toBe(false);
    });

    it('checks inclusion with start +0.15 and end -0.05 tolerance', () => {
      const r = ranges([
        [10, 20],
        [30.1, 45],
      ]);
      expect(isTimeBuffered(r, 15)).toBe(true);
      expect(isTimeBuffered(r, 9.86)).toBe(true);
      expect(isTimeBuffered(r, 9.8)).toBe(false);
      expect(isTimeBuffered(r, 19.95)).toBe(true);
      expect(isTimeBuffered(r, 19.98)).toBe(false);
      expect(isTimeBuffered(r, 25)).toBe(false);
      expect(isTimeBuffered(r, 30.0)).toBe(true);
    });
  });

  describe('findNearbyBufferedStart', () => {
    it('finds buffered start right after a small PTS discontinuity gap', () => {
      const r = ranges([
        [0, 109.9],
        [110.18, 125.0],
      ]);
      expect(findNearbyBufferedStart(r, 110.0)).toBeCloseTo(110.2, 5);
    });

    it('picks the earliest qualifying range when multiple exist', () => {
      const r = ranges([
        [112.0, 120.0],
        [110.5, 111.5],
      ]);
      expect(findNearbyBufferedStart(r, 110.0)).toBeCloseTo(110.52, 5);
    });

    it('ignores ranges further than 2.5s away or shorter than 0.1s', () => {
      const r = ranges([
        [110.2, 110.25], // sliver <= 0.1s
        [112.6, 130.0], // gap > 2.5s
      ]);
      expect(findNearbyBufferedStart(r, 110.0)).toBeNull();
    });

    it('ignores ranges starting at or before target time', () => {
      const r = ranges([
        [0, 50],
        [110.0, 120.0],
      ]);
      expect(findNearbyBufferedStart(r, 110.0)).toBeNull();
    });
  });
});
