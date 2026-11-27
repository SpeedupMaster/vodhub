import { describe, expect, it } from 'vitest';
import { clampSkip, fmtClock, parseClock } from '../src/lib/clock.ts';

describe('clock utilities', () => {
  describe('fmtClock', () => {
    it('formats seconds under one hour without leading zero on minutes', () => {
      expect(fmtClock(0)).toBe('0:00');
      expect(fmtClock(5)).toBe('0:05');
      expect(fmtClock(65.9)).toBe('1:05');
      expect(fmtClock(599)).toBe('9:59');
      expect(fmtClock(3599)).toBe('59:59');
    });

    it('formats hours with zero-padded minutes and seconds', () => {
      expect(fmtClock(3600)).toBe('1:00:00');
      expect(fmtClock(3733)).toBe('1:02:13');
      expect(fmtClock(36000)).toBe('10:00:00');
    });

    it('clamps negative and non-finite inputs to 0:00', () => {
      expect(fmtClock(-10)).toBe('0:00');
      expect(fmtClock(Number.NaN)).toBe('0:00');
      expect(fmtClock(Number.POSITIVE_INFINITY)).toBe('0:00');
    });
  });

  describe('parseClock', () => {
    it('parses empty input as 0 and pure digits as seconds', () => {
      expect(parseClock('')).toBe(0);
      expect(parseClock('   ')).toBe(0);
      expect(parseClock('90')).toBe(90);
      expect(parseClock('0')).toBe(0);
    });

    it('parses mm:ss, hh:mm:ss, and full-width Chinese colons', () => {
      expect(parseClock('1:30')).toBe(90);
      expect(parseClock('01:30')).toBe(90);
      expect(parseClock('1:02:13')).toBe(3733);
      expect(parseClock(' 2：05 ')).toBe(125);
    });

    it('returns null for malformed inputs', () => {
      expect(parseClock('abc')).toBeNull();
      expect(parseClock('-10')).toBeNull();
      expect(parseClock('1:2:3:4')).toBeNull();
      expect(parseClock('1:')).toBeNull();
      expect(parseClock(':30')).toBeNull();
      expect(parseClock('1.5')).toBeNull();
    });
  });

  describe('clampSkip', () => {
    it('caps skip duration at 45% of video duration when duration > 60s', () => {
      expect(clampSkip(100, 200)).toBe(90);
      expect(clampSkip(50, 200)).toBe(50);
      expect(clampSkip(89.6, 200)).toBe(90);
    });

    it('falls back to 3600s max when duration is unknown or <= 60s', () => {
      expect(clampSkip(120, 0)).toBe(120);
      expect(clampSkip(4000, 0)).toBe(3600);
      expect(clampSkip(120, 60)).toBe(120);
    });

    it('clamps negative or non-finite values to 0', () => {
      expect(clampSkip(-15, 1000)).toBe(0);
      expect(clampSkip(Number.NaN, 1000)).toBe(0);
    });
  });
});
