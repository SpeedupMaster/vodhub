import { describe, expect, it } from 'vitest';
import {
  addDays,
  deviceLabel,
  isoWeekday,
  isTimeZone,
  serverTimeZone,
  tzOffsetMs,
  zonedDate,
  zonedHm,
  zonedMinutes,
  zonedParts,
  zonedTimeToUtc,
} from '../src/index.ts';

describe('tz helpers', () => {
  it('validates IANA timezones and returns non-empty serverTimeZone', () => {
    expect(isTimeZone('Asia/Shanghai')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('America/New_York')).toBe(true);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone('Invalid/Zone')).toBe(false);
    expect(isTimeZone('A'.repeat(65))).toBe(false);
    expect(serverTimeZone().length).toBeGreaterThan(0);
  });

  it('converts timestamps across UTC midnight boundaries accurately', () => {
    // 2026-06-15 16:30:00 UTC -> Asia/Shanghai is 2026-06-16 00:30, America/New_York (EDT -4) is 2026-06-15 12:30
    const ms = Date.UTC(2026, 5, 15, 16, 30, 45);
    expect(zonedDate(ms, 'Asia/Shanghai')).toBe('2026-06-16');
    expect(zonedHm(ms, 'Asia/Shanghai')).toBe('00:30');
    expect(zonedMinutes(ms, 'Asia/Shanghai')).toBe(30);
    expect(zonedParts(ms, 'Asia/Shanghai')).toEqual({
      year: 2026,
      month: 6,
      day: 16,
      hour: 0,
      minute: 30,
      second: 45,
    });

    expect(zonedDate(ms, 'America/New_York')).toBe('2026-06-15');
    expect(zonedHm(ms, 'America/New_York')).toBe('12:30');
    expect(tzOffsetMs(ms, 'Asia/Shanghai')).toBe(8 * 3600_000);
    expect(tzOffsetMs(ms, 'America/New_York')).toBe(-4 * 3600_000);
  });

  it('round-trips zonedTimeToUtc including US DST transitions', () => {
    // Normal Shanghai date: 2026-11-20 20:00 +08:00 = 2026-11-20 12:00 UTC
    const sh = zonedTimeToUtc('2026-11-20', 20 * 60, 'Asia/Shanghai');
    expect(sh).toBe(Date.UTC(2026, 10, 20, 12, 0));
    expect(zonedDate(sh, 'Asia/Shanghai')).toBe('2026-11-20');
    expect(zonedHm(sh, 'Asia/Shanghai')).toBe('20:00');

    // US Eastern winter (EST -5): 2026-01-15 09:30 -> 14:30 UTC
    const nyWinter = zonedTimeToUtc('2026-01-15', 9 * 60 + 30, 'America/New_York');
    expect(nyWinter).toBe(Date.UTC(2026, 0, 15, 14, 30));

    // US Eastern summer (EDT -4): 2026-07-15 09:30 -> 13:30 UTC
    const nySummer = zonedTimeToUtc('2026-07-15', 9 * 60 + 30, 'America/New_York');
    expect(nySummer).toBe(Date.UTC(2026, 6, 15, 13, 30));

    // Spring-forward gap (2026-03-08 02:30 does not exist in America/New_York; jumps to 03:30 EDT = 07:30 UTC)
    const nyGap = zonedTimeToUtc('2026-03-08', 2 * 60 + 30, 'America/New_York');
    expect(zonedDate(nyGap, 'America/New_York')).toBe('2026-03-08');
    expect(zonedMinutes(nyGap, 'America/New_York')).toBeGreaterThanOrEqual(3 * 60);
  });

  it('handles addDays rollovers and isoWeekday', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29'); // leap year
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(isoWeekday('2026-11-23')).toBe(1); // Monday
    expect(isoWeekday('2026-11-29')).toBe(7); // Sunday
  });
});

describe('deviceLabel', () => {
  it('identifies common browser and OS combinations', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome · Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('Edge · Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari · iPhone');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      ),
    ).toBe('Safari · macOS');
    expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0')).toBe(
      'Firefox · Linux',
    );
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) MicroMessenger/8.0.50')).toBe('微信 · Android');
    expect(deviceLabel('curl/8.7.1')).toBe('curl');
    expect(deviceLabel('')).toBe('未知设备');
  });
});
