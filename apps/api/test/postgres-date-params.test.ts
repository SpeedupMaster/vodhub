import { drizzle } from 'drizzle-orm/postgres-js';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.ts';
import { CalendarService } from '../src/services/calendar.ts';
import { SessionsService } from '../src/services/sessions.ts';

/**
 * 复现 drizzle-orm/postgres-js + postgres.js 的真实参数序列化边界：
 * drizzle-orm/postgres-js 会把 client.options.serializers['1184']（timestamptz）覆盖成透传函数 (v) => v，
 * 若业务代码在原始 sql`...` 里直接插值 JS Date（绕过列的 mapToDriverValue），
 * postgres.js 拿到未转字符串的 Date 并在 Buffer.byteLength() 处抛出 ERR_INVALID_ARG_TYPE。
 */
function createPostgresJsBoundaryDb(rowStub?: (query: string) => unknown[][]) {
  const options: {
    parsers: Record<string, (v: unknown) => unknown>;
    serializers: Record<string, (v: unknown) => unknown>;
  } = {
    parsers: {},
    serializers: {
      1184: (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)),
    },
  };

  const executed: { query: string; params: unknown[] }[] = [];

  const client = {
    options,
    unsafe(query: string, params: unknown[] = []) {
      for (const p of params) {
        if (p instanceof Date) {
          const serialized = options.serializers['1184'] ? options.serializers['1184'](p) : p;
          if (
            serialized !== null &&
            serialized !== undefined &&
            typeof serialized !== 'string' &&
            !(serialized instanceof Uint8Array)
          ) {
            // 与 postgres@4.1.1 connection.js serialize() 一致，会抛出 ERR_INVALID_ARG_TYPE
            Buffer.byteLength(serialized as never);
          }
        }
      }
      executed.push({ query, params });
      const rows = rowStub ? rowStub(query) : [];
      return {
        values: async () => rows,
      };
    },
  };

  const db = drizzle({ client: client as never }) as unknown as Db;
  return { db, executed };
}

describe('drizzle-orm/postgres-js 时间参数序列化回归', () => {
  it('CalendarService.week(scope=all, offset=0) 不向 postgres-js 传递原始 Date 对象', async () => {
    const fixedNow = Date.parse('2026-12-18T10:00:00Z');
    const { db, executed } = createPostgresJsBoundaryDb((q) => {
      // 返回一条无 TMDB 排期的未完结候选剧，确保后续规律推测查询也会执行并被检查
      if (q.includes('select "id", "air_dates", "latest_ep" from "videos"')) {
        return [[101, null, 5]];
      }
      return [];
    });
    const cal = new CalendarService(db, () => fixedNow);

    const week = await cal.week('owner', 'all', 0, 'Asia/Shanghai', ['movie']);
    expect(week.days).toHaveLength(7);
    expect(executed.some((e) => e.query.includes('from "videos"') && e.query.includes('"episode_updates"'))).toBe(true);
    for (const q of executed) {
      for (const p of q.params) expect(p).not.toBeInstanceOf(Date);
    }
  });

  it('SessionsService.list() 不向 postgres-js 传递原始 Date 对象', async () => {
    const fixedNow = Date.parse('2026-12-18T10:00:00Z');
    const { db, executed } = createPostgresJsBoundaryDb();
    const sessions = new SessionsService(db, () => fixedNow);

    const list = await sessions.list('owner', null);
    expect(list).toEqual([]);
    expect(executed).toHaveLength(1);
    for (const p of executed[0]!.params) expect(p).not.toBeInstanceOf(Date);
  });
});
