import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validYear } from '../src/collector/applecms.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };
const now = new Date('2026-11-23T12:00:00');

describe('资源站年份校验', () => {
  it('今年及以前的正常年份保留', () => {
    expect(validYear('2026', now)).toBe(2026);
    expect(validYear(1997, now)).toBe(1997);
    expect(validYear('2024年', now)).toBe(2024);
  });
  it('未来年份、0、空值、乱填的都当作不知道', () => {
    expect(validYear('2027', now)).toBeNull();
    expect(validYear(2030, now)).toBeNull();
    expect(validYear('0', now)).toBeNull();
    expect(validYear('1800', now)).toBeNull();
    expect(validYear('', now)).toBeNull();
    expect(validYear(undefined, now)).toBeNull();
    expect(validYear('未知', now)).toBeNull();
  });
});

describe('清掉已入库的离谱年份', () => {
  let handle: DbHandle;
  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
  });
  afterAll(() => handle.close());

  it('未来年份和 1900 以前的改成空，其他不动；再跑一次没有可改的', async () => {
    const rows = await handle.db
      .insert(videos)
      .values([
        { title: '甲', titleNorm: '甲', year: 2030 },
        { title: '乙', titleNorm: '乙', year: 2027 },
        { title: '丙', titleNorm: '丙', year: 2026 },
        { title: '丁', titleNorm: '丁', year: 1 },
        { title: '戊', titleNorm: '戊', year: null },
      ])
      .returning({ id: videos.id, title: videos.title });
    const collector = new Collector(handle.db, quiet);

    expect(await collector.clearBadYears(now)).toBe(3);
    const after = await handle.db
      .select({ title: videos.title, year: videos.year })
      .from(videos)
      .where(
        inArray(
          videos.id,
          rows.map((r) => r.id),
        ),
      );
    const byTitle = Object.fromEntries(after.map((r) => [r.title, r.year]));
    expect(byTitle).toEqual({ 甲: null, 乙: null, 丙: 2026, 丁: null, 戊: null });

    expect(await collector.clearBadYears(now)).toBe(0);
    const [c] = await handle.db.select({ year: videos.year }).from(videos).where(eq(videos.id, rows[2]!.id));
    expect(c!.year).toBe(2026);
  });
});
