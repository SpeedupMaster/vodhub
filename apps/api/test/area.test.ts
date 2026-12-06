import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { areaTokens, normalizeArea } from '../src/collector/area.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { topAreas } from '../src/services/catalog.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

describe('地区写法统一', () => {
  it('国产、大陆、内地都算中国大陆；港台拆成两个', () => {
    expect(areaTokens('国产')).toEqual(['中国大陆']);
    expect(areaTokens('大陆')).toEqual(['中国大陆']);
    expect(areaTokens('内地')).toEqual(['中国大陆']);
    expect(areaTokens('港台')).toEqual(['中国香港', '中国台湾']);
    expect(areaTokens('香港')).toEqual(['中国香港']);
  });
  it('各种分隔符都能拆开，去重并保留顺序', () => {
    expect(areaTokens('加拿大 / 爱尔兰')).toEqual(['加拿大', '爱尔兰']);
    expect(areaTokens('法国,波兰，比利时、葡萄牙')).toEqual(['法国', '波兰', '比利时', '葡萄牙']);
    expect(areaTokens('大陆,中国大陆,国产')).toEqual(['中国大陆']);
    expect(areaTokens('沙特阿拉')).toEqual(['沙特阿拉伯']);
    expect(areaTokens('韩国语')).toEqual(['韩国']);
  });
  it('其他、未知之类的丢掉，什么都不剩就是 null', () => {
    expect(areaTokens('其他')).toEqual([]);
    expect(normalizeArea('美国,其他')).toBe('美国');
    expect(normalizeArea('未知')).toBeNull();
    expect(normalizeArea('')).toBeNull();
    expect(normalizeArea(null)).toBeNull();
    expect(normalizeArea('英国 / 美国')).toBe('英国,美国');
  });
});

describe('地区筛选项', () => {
  it('多国合拍拆开计数，按数量取前几个', () => {
    const rows = [
      { area: '美国', n: 5 },
      { area: '英国,美国', n: 3 },
      { area: '法国,波兰,比利时,葡萄牙', n: 1 },
      { area: '英国', n: 1 },
      { area: null, n: 9 },
    ];
    expect(topAreas(rows, 2)).toEqual(['美国', '英国']);
    expect(topAreas(rows, 20)).not.toContain('法国,波兰,比利时,葡萄牙');
  });
});

describe('统一已入库的地区', () => {
  let handle: DbHandle;
  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
  });
  afterAll(() => handle.close());

  it('旧写法改成标准写法，已经标准的不动；再跑一次没有可改的', async () => {
    const rows = await handle.db
      .insert(videos)
      .values([
        { title: '甲', titleNorm: '甲', area: '国产' },
        { title: '乙', titleNorm: '乙', area: '中国大陆' },
        { title: '丙', titleNorm: '丙', area: '加拿大 / 爱尔兰' },
        { title: '丁', titleNorm: '丁', area: '其他' },
        { title: '戊', titleNorm: '戊', area: null },
      ])
      .returning({ id: videos.id });
    const collector = new Collector(handle.db, quiet);

    expect(await collector.normalizeAreas()).toBe(3);
    const after = await handle.db
      .select({ title: videos.title, area: videos.area })
      .from(videos)
      .where(
        inArray(
          videos.id,
          rows.map((r) => r.id),
        ),
      );
    expect(Object.fromEntries(after.map((r) => [r.title, r.area]))).toEqual({
      甲: '中国大陆',
      乙: '中国大陆',
      丙: '加拿大,爱尔兰',
      丁: null,
      戊: null,
    });
    expect(await collector.normalizeAreas()).toBe(0);
  });
});
