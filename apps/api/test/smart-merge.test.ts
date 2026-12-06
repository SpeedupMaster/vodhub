import type { MergeBatchResult, MergeCandidateList, MergeScanResult } from '@vodhub/shared';
import { normalizeTitle } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { CmsVod } from '../src/collector/applecms.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, mergeCandidates, sources, videoSources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { MERGE_SUGGEST_SCORE, scorePair } from '../src/services/merges.ts';
import {
  classifyMergeSafety,
  cleanDoubanId,
  cleanMetaValue,
  extractPeopleSet,
  type MergeableVideo,
  mergeDelimitedList,
  pickBestCategory,
  pickBestTitle,
  planMergedMetadata,
} from '../src/services/video-merge-plan.ts';

function makeVideo(overrides: Partial<MergeableVideo> = {}): MergeableVideo {
  return {
    id: 1,
    title: '测试影片',
    aliases: [],
    year: 2024,
    area: '中国大陆',
    lang: '国语',
    categoryId: 1,
    genres: '剧情',
    director: null,
    actors: null,
    description: null,
    poster: null,
    remarks: null,
    isFinished: false,
    totalEps: null,
    latestEp: 1,
    doubanId: null,
    tmdbStatus: null,
    tmdbId: null,
    tmdbType: null,
    tmdbSeason: null,
    tmdbTitle: null,
    tmdbSyncedAt: null,
    rating: null,
    tmdbPoster: null,
    backdrop: null,
    tmdbOverview: null,
    tmdbCast: null,
    airDates: null,
    ...overrides,
  };
}

describe('cleanMetaValue & cleanDoubanId & extractPeopleSet', () => {
  it('filters placeholder strings and trims valid values', () => {
    for (const bad of [
      '',
      '   ',
      '暂无',
      '未知',
      '内详',
      '不详',
      '其他',
      '其它',
      '无',
      '佚名',
      '群星',
      'N/A',
      'none',
      'Unknown',
      '-',
      '—',
      '/',
    ]) {
      expect(cleanMetaValue(bad)).toBeNull();
    }
    expect(cleanMetaValue('  Jo Hyo-jin,Im Hyung-taek  ')).toBe('Jo Hyo-jin,Im Hyung-taek');
  });

  it('validates doubanId to >=5 digits only', () => {
    expect(cleanDoubanId('10509888')).toBe('10509888');
    expect(cleanDoubanId(' 10509888 ')).toBe('10509888');
    expect(cleanDoubanId('0')).toBeNull();
    expect(cleanDoubanId('1234')).toBeNull();
    expect(cleanDoubanId('暂无')).toBeNull();
  });

  it('extracts deduplicated people tokens while stripping placeholders', () => {
    const s = extractPeopleSet('暂无, 李光洙 / 河东勋、未知、刘在石');
    expect([...s]).toEqual(['李光洙', '河东勋', '刘在石']);
  });
});

describe('pickBestTitle', () => {
  it('prefers cleaner title without trailing year clutter (Running Man2022 -> Running Man)', () => {
    const res = pickBestTitle(
      makeVideo({ title: 'Running Man2022', year: 2010 }),
      makeVideo({ id: 2, title: 'Running Man', year: 2010 }),
    );
    expect(res.title).toBe('Running Man');
    expect(res.from).toBe('video');
  });

  it('does not strip legitimate dash-year titles like 苗寨秘事—1935', () => {
    const res = pickBestTitle(
      makeVideo({ title: '苗寨秘事—1935', year: 2026 }),
      makeVideo({ id: 2, title: '苗寨秘事—1935', year: 2026 }),
    );
    expect(res.title).toBe('苗寨秘事—1935');
    expect(res.from).toBe('same');
  });

  it('prefers TMDB-matched side title when only one side is matched', () => {
    const res = pickBestTitle(
      makeVideo({ title: '葬送的芙莉莲HD', tmdbStatus: null }),
      makeVideo({ id: 2, title: '葬送的芙莉莲', tmdbStatus: 'matched', tmdbTitle: '葬送的芙莉莲' }),
    );
    expect(res.title).toBe('葬送的芙莉莲');
    expect(res.from).toBe('video');
  });
});

describe('pickBestCategory', () => {
  const slugById = new Map<number, string>([
    [1, 'tv'],
    [2, 'movie'],
    [3, 'variety'],
    [4, 'anime'],
  ]);

  it('prefers non-movie when combined latestEp > 1', () => {
    const res = pickBestCategory({
      targetCatId: 2,
      fromCatId: 1,
      targetTmdbType: null,
      fromTmdbType: null,
      maxLatestEp: 24,
      targetRemarks: 'HD',
      fromRemarks: '更新至24集',
      targetWeight: 100,
      fromWeight: 10,
      slugById,
    });
    expect(res.categoryId).toBe(1);
    expect(res.from).toBe('video');
  });

  it('prefers movie for single-episode film remarks (HD/正片) over tv', () => {
    const res = pickBestCategory({
      targetCatId: 1,
      fromCatId: 2,
      targetTmdbType: null,
      fromTmdbType: null,
      maxLatestEp: 1,
      targetRemarks: 'HD国语',
      fromRemarks: 'HD',
      targetWeight: 10,
      fromWeight: 10,
      slugById,
    });
    expect(res.categoryId).toBe(2);
    expect(res.from).toBe('video');
  });

  it('breaks single-episode neutral ties by source weight, then keeps target', () => {
    const res = pickBestCategory({
      targetCatId: 2,
      fromCatId: 1,
      targetTmdbType: null,
      fromTmdbType: null,
      maxLatestEp: 1,
      targetRemarks: null,
      fromRemarks: null,
      targetWeight: 50,
      fromWeight: 10,
      slugById,
    });
    expect(res.categoryId).toBe(2);
    expect(res.from).toBe('target');
  });

  it('trusts TMDB type over heuristics when one side is matched', () => {
    const res = pickBestCategory({
      targetCatId: 1,
      fromCatId: 2,
      targetTmdbType: null,
      fromTmdbType: 'movie',
      maxLatestEp: 1,
      targetRemarks: '全1集',
      fromRemarks: null,
      targetWeight: 100,
      fromWeight: 1,
      slugById,
    });
    expect(res.categoryId).toBe(2);
    expect(res.from).toBe('video');
  });
});

describe('mergeDelimitedList', () => {
  it('merges complementary lists without duplicates or placeholders and respects cap', () => {
    expect(mergeDelimitedList('暂无', 'Jo Hyo-jin,Im Hyung-taek', 6)).toEqual({
      value: 'Jo Hyo-jin,Im Hyung-taek',
      from: 'video',
    });
    expect(mergeDelimitedList('刘在石,李光洙', '李光洙,河东勋,未知,金钟国', 4)).toEqual({
      value: '刘在石,李光洙,河东勋,金钟国',
      from: 'merged',
    });
  });
});

describe('planMergedMetadata — real screenshot cases & TMDB atomicity', () => {
  const slugById = new Map<number, string>([
    [1, 'tv'],
    [2, 'movie'],
    [3, 'variety'],
    [4, 'anime'],
  ]);
  const nameById = new Map<number, string>([
    [1, '电视剧'],
    [2, '电影'],
    [3, '综艺'],
    [4, '动漫'],
  ]);

  it('fuses Running Man2022 (#47) + Running Man (#4172) into clean title, director, doubanId, merged cast', () => {
    const target = makeVideo({
      id: 47,
      title: 'Running Man2022',
      year: 2010,
      categoryId: 3,
      area: '韩国',
      director: '暂无',
      actors: '宋仲基,李光洙,金钟国',
      latestEp: 240,
      doubanId: null,
    });
    const from = makeVideo({
      id: 4172,
      title: 'Running Man',
      year: 2010,
      categoryId: 3,
      area: '韩国',
      director: 'Jo Hyo-jin,Im Hyung-taek,Kim Ju-hyung',
      actors: '刘在石,李光洙,河东勋,金钟国',
      latestEp: 143,
      doubanId: '10509888',
    });

    const plan = planMergedMetadata(target, from, {
      slugById,
      nameById,
      targetWeight: 10,
      fromWeight: 10,
    });

    expect(plan.patch.title).toBe('Running Man');
    expect(plan.patch.aliases).toContain('Running Man2022');
    expect(plan.patch.aliases).not.toContain('Running Man');
    expect(plan.patch.director).toBe('Jo Hyo-jin,Im Hyung-taek,Kim Ju-hyung');
    expect(plan.patch.doubanId).toBe('10509888');
    expect(plan.patch.actors).toBe('宋仲基,李光洙,金钟国,刘在石,河东勋');
    expect(plan.preview.fields.title).toBe('video');
    expect(plan.preview.fields.director).toBe('video');
    expect(plan.preview.fields.doubanId).toBe('video');
    expect(plan.preview.fields.actors).toBe('merged');
  });

  it('copies TMDB bundle atomically from secondary side when target is unmatched, and never mixes two bundles', () => {
    const syncedAt = new Date('2026-12-01T00:00:00Z');
    const target = makeVideo({ id: 10, tmdbStatus: null, tmdbId: null, rating: null, backdrop: null });
    const from = makeVideo({
      id: 20,
      tmdbStatus: 'matched',
      tmdbId: 999,
      tmdbType: 'tv',
      tmdbSeason: 1,
      tmdbTitle: '标准片名',
      tmdbSyncedAt: syncedAt,
      rating: 8.8,
      tmdbPoster: '/p.jpg',
      backdrop: '/b.jpg',
      tmdbOverview: 'TMDB 简介',
      tmdbCast: '张三,李四',
      airDates: [{ ep: 1, date: '2026-01-01' }],
    });

    const plan = planMergedMetadata(target, from, { slugById, nameById, targetWeight: 10, fromWeight: 10 });
    expect(plan.patch.tmdbStatus).toBe('matched');
    expect(plan.patch.tmdbId).toBe(999);
    expect(plan.patch.rating).toBe(8.8);
    expect(plan.patch.backdrop).toBe('/b.jpg');
    expect(plan.patch.airDates).toEqual([{ ep: 1, date: '2026-01-01' }]);
  });
});

describe('classifyMergeSafety', () => {
  it('marks same-title same-year cross-category (81%) and crew-overlap (83%) as safe', () => {
    const s1 = classifyMergeSafety({
      score: 0.81,
      reasons: ['片名去后缀后一致', '年份一致', '缺少导演主演信息', '分类不同'],
      target: makeVideo({ title: '苗寨秘事—1935', year: 2026, categoryId: 2 }),
      video: makeVideo({ id: 2, title: '苗寨秘事—1935', year: 2026, categoryId: 1 }),
    });
    expect(s1.safe).toBe(true);
    expect(s1.cautionReasons).toEqual([]);

    const s2 = classifyMergeSafety({
      score: 0.83,
      reasons: ['片名部分匹配', '年份一致', '导演或主演有交集（李光洙、河东勋）'],
      target: makeVideo({ title: 'Running Man2022', year: 2010 }),
      video: makeVideo({ id: 2, title: 'Running Man', year: 2010 }),
    });
    expect(s2.safe).toBe(true);
  });

  it('vetoes season conflict, crew conflict, year diff >= 2, and differing TMDB IDs', () => {
    expect(
      classifyMergeSafety({
        score: 0.85,
        reasons: ['片名去后缀后一致', '年份一致', '疑似不同季'],
        target: makeVideo({ year: 2024 }),
        video: makeVideo({ id: 2, year: 2024 }),
      }).safe,
    ).toBe(false);

    expect(
      classifyMergeSafety({
        score: 0.72,
        reasons: ['片名去后缀后一致', '年份一致', '导演和主演都没有交集'],
        target: makeVideo({ year: 2024 }),
        video: makeVideo({ id: 2, year: 2024 }),
      }).safe,
    ).toBe(false);

    expect(
      classifyMergeSafety({
        score: 0.8,
        reasons: ['片名去后缀后一致', '年份相差 2 年'],
        target: makeVideo({ year: 2024 }),
        video: makeVideo({ id: 2, year: 2022 }),
      }).safe,
    ).toBe(false);

    expect(
      classifyMergeSafety({
        score: 0.9,
        reasons: ['片名去后缀后一致', '年份一致'],
        target: makeVideo({ year: 2024, tmdbStatus: 'matched', tmdbId: 100 }),
        video: makeVideo({ id: 2, year: 2024, tmdbStatus: 'matched', tmdbId: 200 }),
      }).safe,
    ).toBe(false);
  });
});

describe('Admin merge API integration — live rescore, smart fusion & batch resolve', () => {
  const quiet: Logger = { info() {}, warn() {}, error() {} };
  let handle: DbHandle;
  let app: FastifyInstance;
  let catBySlug: Map<string, number>;
  let srcA: number;
  let srcB: number;
  let srcC: number;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const collector = new Collector(handle.db, quiet);
    app = await buildApp({
      db: handle.db,
      collector,
      sitePassword: '',
      cookieSecret: 'x'.repeat(32),
      cookieSecure: false,
    });
    await app.ready();

    const cats = await handle.db.select().from(categories);
    catBySlug = new Map(cats.map((c) => [c.slug, c.id]));

    const insertedSources = await handle.db
      .insert(sources)
      .values([
        { name: '魔都专线源', apiUrl: 'http://modu.test/api', format: 'json', enabled: true, weight: 80 },
        { name: 'ikun极速源', apiUrl: 'http://ikun.test/api', format: 'json', enabled: true, weight: 40 },
        { name: '量子源', apiUrl: 'http://lz.test/api', format: 'json', enabled: true, weight: 20 },
      ])
      .returning();
    srcA = insertedSources[0]!.id;
    srcB = insertedSources[1]!.id;
    srcC = insertedSources[2]!.id;
  });

  afterAll(async () => {
    await app?.close();
    await handle?.close();
  });

  it('live-rescores backlog items, previews complementary fusion, and merges Running Man2022 + Running Man cleanly', async () => {
    const [rmTarget] = await handle.db
      .insert(videos)
      .values({
        title: 'Running Man2022',
        titleNorm: 'runningman2022',
        year: 2010,
        area: '韩国',
        categoryId: catBySlug.get('variety'),
        director: '暂无',
        actors: '宋仲基,李光洙,金钟国',
        latestEp: 240,
        doubanId: null,
      })
      .returning();
    const [rmFrom] = await handle.db
      .insert(videos)
      .values({
        title: 'Running Man',
        titleNorm: 'runningman',
        year: 2010,
        area: '韩国',
        categoryId: catBySlug.get('variety'),
        director: 'Jo Hyo-jin,Im Hyung-taek',
        actors: '刘在石,李光洙,河东勋',
        latestEp: 143,
        doubanId: '10509888',
      })
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: rmTarget!.id, sourceId: srcB, remoteVodId: 'rm-1', remoteTitle: 'Running Man2022' },
      { videoId: rmFrom!.id, sourceId: srcA, remoteVodId: 'rm-2', remoteTitle: 'Running Man' },
    ]);

    // Insert with stale legacy reasons to verify live rescoring in list()
    const [cand] = await handle.db
      .insert(mergeCandidates)
      .values({
        videoId: rmFrom!.id,
        targetId: rmTarget!.id,
        score: 0.72,
        reasons: ['片名部分匹配', '年份一致', '导演和主演都没有交集'],
      })
      .returning();

    const listRes = await app.inject({ method: 'GET', url: '/api/admin/merges?limit=200' });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json<MergeCandidateList>();
    const item = listBody.items.find((i) => i.id === cand!.id);
    expect(item).toBeTruthy();
    expect(item?.safe).toBe(true);
    expect(item?.score).toBeGreaterThanOrEqual(0.8);
    expect(item?.preview.title).toBe('Running Man');
    expect(item?.preview.director).toBe('Jo Hyo-jin,Im Hyung-taek');
    expect(item?.preview.doubanId).toBe('10509888');
    expect(item?.preview.fields.director).toBe('video');
    expect(item?.preview.fields.doubanId).toBe('video');

    const resolveRes = await app.inject({
      method: 'POST',
      url: `/api/admin/merges/${cand!.id}`,
      payload: { action: 'merge', keep: 'target', mode: 'smart' },
    });
    expect(resolveRes.statusCode).toBe(200);

    const [merged] = await handle.db.select().from(videos).where(eq(videos.id, rmTarget!.id));
    expect(merged?.title).toBe('Running Man');
    expect(merged?.aliases).toContain('Running Man2022');
    expect(merged?.director).toBe('Jo Hyo-jin,Im Hyung-taek');
    expect(merged?.doubanId).toBe('10509888');
    expect(merged?.actors).toContain('刘在石');
    expect(merged?.actors).toContain('宋仲基');
  });

  it('batch-merges safe cross-category candidates and gracefully skips cascading invalidated rows', async () => {
    const [m1] = await handle.db
      .insert(videos)
      .values({
        title: '苗寨秘事—1935',
        titleNorm: '苗寨秘事1935',
        year: 2026,
        area: '中国大陆',
        categoryId: catBySlug.get('movie'),
        remarks: 'HD',
        latestEp: 1,
      })
      .returning();
    const [m2] = await handle.db
      .insert(videos)
      .values({
        title: '苗寨秘事—1935',
        titleNorm: '苗寨秘事1935',
        year: 2026,
        area: '中国大陆',
        categoryId: catBySlug.get('tv'),
        remarks: 'HD',
        latestEp: 1,
      })
      .returning();
    const [m3] = await handle.db
      .insert(videos)
      .values({
        title: '苗寨秘事—1935',
        titleNorm: '苗寨秘事1935',
        year: 2026,
        area: '中国大陆',
        categoryId: catBySlug.get('tv'),
        remarks: 'HD',
        latestEp: 1,
      })
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: m1!.id, sourceId: srcA, remoteVodId: 'mz-1', remoteTitle: '苗寨秘事—1935' },
      { videoId: m2!.id, sourceId: srcB, remoteVodId: 'mz-2', remoteTitle: '苗寨秘事—1935' },
      { videoId: m3!.id, sourceId: srcC, remoteVodId: 'mz-3', remoteTitle: '苗寨秘事—1935' },
    ]);

    const cands = await handle.db
      .insert(mergeCandidates)
      .values([
        { videoId: m2!.id, targetId: m1!.id, score: 0.81, reasons: ['片名去后缀后一致', '年份一致', '分类不同'] },
        // Cascade candidate referencing m2 (which gets deleted by the first candidate above!)
        { videoId: m3!.id, targetId: m2!.id, score: 0.81, reasons: ['片名去后缀后一致', '年份一致'] },
      ])
      .returning();

    const batchRes = await app.inject({
      method: 'POST',
      url: '/api/admin/merges/batch',
      payload: { ids: cands.map((c) => c.id), action: 'merge', mode: 'smart' },
    });
    expect(batchRes.statusCode).toBe(200);
    const body = batchRes.json<MergeBatchResult>();
    expect(body.ok).toBe(true);
    expect(body.merged).toBe(1);
    expect(body.skipped).toBe(1);
    expect(body.failed).toEqual([]);

    const [kept] = await handle.db.select().from(videos).where(eq(videos.id, m1!.id));
    expect(kept?.categoryId).toBe(catBySlug.get('movie'));
  });
});

describe('Collector — cross-category safe auto-merge & placeholder complement', () => {
  const quiet: Logger = { info() {}, warn() {}, error() {} };
  let handle: DbHandle;
  let collector: Collector;
  let catBySlug: Map<string, number>;
  let srcA: typeof sources.$inferSelect;
  let srcB: typeof sources.$inferSelect;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    collector = new Collector(handle.db, quiet);
    const cats = await handle.db.select().from(categories);
    catBySlug = new Map(cats.map((c) => [c.slug, c.id]));
    const rows = await handle.db
      .insert(sources)
      .values([
        { name: '魔都源', apiUrl: 'http://m.test/api', format: 'json', enabled: true, weight: 80 },
        { name: 'ikun源', apiUrl: 'http://i.test/api', format: 'json', enabled: true, weight: 40 },
      ])
      .returning();
    srcA = rows[0]!;
    srcB = rows[1]!;
  });

  afterAll(async () => {
    await handle?.close();
  });

  const vod = (overrides: Partial<CmsVod>): CmsVod => ({
    remoteId: 'r1',
    remoteTypeId: 1,
    typeName: '电影',
    title: '苗寨秘事—1935',
    aliases: [],
    year: 2026,
    area: '中国大陆',
    lang: '国语',
    genres: null,
    director: null,
    actors: null,
    description: null,
    poster: null,
    remarks: 'HD',
    isEnd: true,
    totalEps: 1,
    doubanId: null,
    playFrom: 'm3u8',
    playUrl: '正片$http://cdn.test/1.m3u8',
    updatedAt: new Date('2026-12-06T00:00:00Z'),
    ...overrides,
  });

  it('auto-merges cross-category exact-title exact-year videos and replaces 暂无 placeholders', async () => {
    await collector.upsertVod(
      srcA,
      vod({ remoteId: 'mz-a', director: '暂无', doubanId: null }),
      catBySlug.get('movie')!,
    );
    await collector.upsertVod(
      srcB,
      vod({ remoteId: 'mz-b', director: '王导', doubanId: '12345678' }),
      catBySlug.get('tv')!,
    );

    const all = await handle.db.select().from(videos).where(eq(videos.titleNorm, '苗寨秘事1935'));
    expect(all).toHaveLength(1);
    expect(all[0]?.director).toBe('王导');
    expect(all[0]?.doubanId).toBe('12345678');
    expect(all[0]?.categoryId).toBe(catBySlug.get('movie'));
  });

  it('upgrades category from movie to tv when cross-category source brings multiple episodes', async () => {
    await collector.upsertVod(
      srcA,
      vod({ remoteId: 'ag-a', title: '双面特工', year: 2025, remarks: 'HD', totalEps: 1 }),
      catBySlug.get('movie')!,
    );
    await collector.upsertVod(
      srcB,
      vod({
        remoteId: 'ag-b',
        title: '双面特工',
        year: 2025,
        remarks: '更新至12集',
        isEnd: false,
        totalEps: 24,
        playUrl: Array.from({ length: 12 }, (_, idx) => `第${idx + 1}集$http://cdn.test/ep${idx + 1}.m3u8`).join('#'),
      }),
      catBySlug.get('tv')!,
    );

    const all = await handle.db.select().from(videos).where(eq(videos.titleNorm, '双面特工'));
    expect(all).toHaveLength(1);
    expect(all[0]?.categoryId).toBe(catBySlug.get('tv'));
    expect(all[0]?.latestEp).toBe(12);
  });

  it('does NOT cross-category auto-merge when year differs, year is missing, crew conflicts, or from same source', async () => {
    // Different years
    await collector.upsertVod(srcA, vod({ remoteId: 'dy-a', title: '光影迷城', year: 2025 }), catBySlug.get('movie')!);
    await collector.upsertVod(srcB, vod({ remoteId: 'dy-b', title: '光影迷城', year: 2024 }), catBySlug.get('tv')!);
    expect((await handle.db.select().from(videos).where(eq(videos.titleNorm, '光影迷城'))).length).toBe(2);

    // Missing year
    await collector.upsertVod(srcA, vod({ remoteId: 'ny-a', title: '无年影片', year: null }), catBySlug.get('movie')!);
    await collector.upsertVod(srcB, vod({ remoteId: 'ny-b', title: '无年影片', year: 2025 }), catBySlug.get('tv')!);
    expect((await handle.db.select().from(videos).where(eq(videos.titleNorm, '无年影片'))).length).toBe(2);

    // Crew conflict
    await collector.upsertVod(
      srcA,
      vod({ remoteId: 'cc-a', title: '同名异剧', year: 2025, actors: '张三,李四' }),
      catBySlug.get('movie')!,
    );
    await collector.upsertVod(
      srcB,
      vod({ remoteId: 'cc-b', title: '同名异剧', year: 2025, actors: '王五,赵六' }),
      catBySlug.get('tv')!,
    );
    expect((await handle.db.select().from(videos).where(eq(videos.titleNorm, '同名异剧'))).length).toBe(2);

    // Same source
    await collector.upsertVod(srcA, vod({ remoteId: 'ss-a', title: '同源双条', year: 2025 }), catBySlug.get('movie')!);
    await collector.upsertVod(srcA, vod({ remoteId: 'ss-b', title: '同源双条', year: 2025 }), catBySlug.get('tv')!);
    expect((await handle.db.select().from(videos).where(eq(videos.titleNorm, '同源双条'))).length).toBe(2);
  });
});

describe('Review fixes — symmetric isFinished, collector aggregate protection, and star-topology batch re-check', () => {
  const quiet: Logger = { info() {}, warn() {}, error() {} };
  const slugById = new Map<number, string>([
    [1, 'tv'],
    [2, 'movie'],
    [3, 'variety'],
    [4, 'anime'],
  ]);
  const nameById = new Map<number, string>([
    [1, '电视剧'],
    [2, '电影'],
    [3, '综艺'],
    [4, '动漫'],
  ]);

  it('planMergedMetadata keeps isFinished=false when target has strictly more episodes and is ongoing while from is lagging/finished', () => {
    const target = makeVideo({ id: 1, latestEp: 24, isFinished: false, remarks: '更新至24集' });
    const from = makeVideo({ id: 2, latestEp: 12, isFinished: true, remarks: '全12集' });
    const plan = planMergedMetadata(target, from, { slugById, nameById, targetWeight: 10, fromWeight: 10 });
    expect(plan.patch.isFinished).toBe(false);
  });

  it('Collector.refreshAggregate preserves ongoing status, remarks, and totalEps in BOTH cross-category arrival orders', async () => {
    const handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const collector = new Collector(handle.db, quiet);
    const cats = await handle.db.select().from(categories);
    const catBySlug = new Map(cats.map((c) => [c.slug, c.id]));
    const [srcA, srcB] = await handle.db
      .insert(sources)
      .values([
        { name: '源A', apiUrl: 'http://a.test/api', format: 'json', enabled: true, weight: 50 },
        { name: '源B', apiUrl: 'http://b.test/api', format: 'json', enabled: true, weight: 50 },
      ])
      .returning();

    const makeSeriesVod = (remoteId: string, title: string): CmsVod => ({
      remoteId,
      remoteTypeId: 1,
      typeName: '电视剧',
      title,
      aliases: [],
      year: 2025,
      area: '中国大陆',
      lang: '国语',
      genres: null,
      director: null,
      actors: null,
      description: null,
      poster: null,
      remarks: '更新至12集',
      isEnd: false,
      totalEps: 24,
      doubanId: null,
      playFrom: 'm3u8',
      playUrl: Array.from(
        { length: 12 },
        (_, idx) => `第${idx + 1}集$http://cdn.test/${remoteId}-${idx + 1}.m3u8`,
      ).join('#'),
      updatedAt: new Date('2026-12-06T00:00:00Z'),
    });
    const makeMovieVod = (remoteId: string, title: string): CmsVod => ({
      remoteId,
      remoteTypeId: 2,
      typeName: '电影',
      title,
      aliases: [],
      year: 2025,
      area: '中国大陆',
      lang: '国语',
      genres: null,
      director: null,
      actors: null,
      description: null,
      poster: null,
      remarks: 'HD',
      isEnd: true,
      totalEps: 1,
      doubanId: null,
      playFrom: 'm3u8',
      playUrl: `正片$http://cdn.test/${remoteId}-1.m3u8`,
      updatedAt: new Date('2026-12-06T00:00:00Z'),
    });

    // Order 1: 1-ep movie first, 12-ep ongoing tv second
    await collector.upsertVod(srcA!, makeMovieVod('ord1-m', '顺序甲'), catBySlug.get('movie')!);
    await collector.upsertVod(srcB!, makeSeriesVod('ord1-t', '顺序甲'), catBySlug.get('tv')!);
    const [v1] = await handle.db.select().from(videos).where(eq(videos.titleNorm, '顺序甲'));
    expect(v1?.isFinished).toBe(false);
    expect(v1?.totalEps).toBe(24);
    expect(v1?.remarks).toBe('更新至12集');

    // Order 2: 12-ep ongoing tv first, 1-ep movie second
    await collector.upsertVod(srcA!, makeSeriesVod('ord2-t', '顺序乙'), catBySlug.get('tv')!);
    await collector.upsertVod(srcB!, makeMovieVod('ord2-m', '顺序乙'), catBySlug.get('movie')!);
    const [v2] = await handle.db.select().from(videos).where(eq(videos.titleNorm, '顺序乙'));
    expect(v2?.isFinished).toBe(false);
    expect(v2?.totalEps).toBe(24);
    expect(v2?.remarks).toBe('更新至12集');

    await handle.close();
  });

  it('resolveBatch re-validates star-topology target conflicts after earlier merge mutates target', async () => {
    const handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const collector = new Collector(handle.db, quiet);
    const app = await buildApp({
      db: handle.db,
      collector,
      sitePassword: '',
      cookieSecret: 'x'.repeat(32),
      cookieSecure: false,
    });
    await app.ready();

    const cats = await handle.db.select().from(categories);
    const tvCat = cats.find((c) => c.slug === 'tv')!.id;
    const [s1, s2, s3] = await handle.db
      .insert(sources)
      .values([
        { name: 'S1', apiUrl: 'http://s1.test/api', format: 'json', enabled: true, weight: 10 },
        { name: 'S2', apiUrl: 'http://s2.test/api', format: 'json', enabled: true, weight: 10 },
        { name: 'S3', apiUrl: 'http://s3.test/api', format: 'json', enabled: true, weight: 10 },
      ])
      .returning();

    // #1 initially lacks year & doubanId; #2 has douban 11111 (2010); #3 has douban 22222 (2024)
    const [v1, v2, v3] = await handle.db
      .insert(videos)
      .values([
        { title: '星形剧', titleNorm: '星形剧', year: null, doubanId: null, categoryId: tvCat },
        { title: '星形剧', titleNorm: '星形剧', year: 2010, doubanId: '11111', categoryId: tvCat },
        { title: '星形剧', titleNorm: '星形剧', year: 2024, doubanId: '22222', categoryId: tvCat },
      ])
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: v1!.id, sourceId: s1!.id, remoteVodId: '1', remoteTitle: '星形剧' },
      { videoId: v2!.id, sourceId: s2!.id, remoteVodId: '2', remoteTitle: '星形剧' },
      { videoId: v3!.id, sourceId: s3!.id, remoteVodId: '3', remoteTitle: '星形剧' },
    ]);

    const cands = await handle.db
      .insert(mergeCandidates)
      .values([
        { videoId: v2!.id, targetId: v1!.id, score: 0.86, reasons: ['片名去后缀后一致', '缺少年份'] },
        { videoId: v3!.id, targetId: v1!.id, score: 0.86, reasons: ['片名去后缀后一致', '缺少年份'] },
      ])
      .returning();

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/merges/batch',
      payload: { ids: cands.map((c) => c.id), action: 'merge', mode: 'smart' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<MergeBatchResult>();
    expect(body.merged).toBe(1);
    expect(body.skipped).toBe(1);

    // #3 must NOT have been merged into #1 because #1 acquired doubanId=11111 & year=2010 from #2
    const remaining = await handle.db.select().from(videos).where(eq(videos.id, v3!.id));
    expect(remaining).toHaveLength(1);

    await app.close();
    await handle.close();
  });
});

describe('Refined merge scoring, safety classification & stale pruning', () => {
  const quiet: Logger = { info() {}, warn() {}, error() {} };

  const pairRow = (overrides: {
    id: number;
    title: string;
    year?: number | null;
    categoryId?: number | null;
    director?: string | null;
    actors?: string | null;
    doubanId?: string | null;
    latestEp?: number | null;
    tmdbStatus?: 'manual' | 'matched' | 'none' | null;
    tmdbId?: number | null;
  }) => ({
    id: overrides.id,
    title: overrides.title,
    titleNorm: normalizeTitle(overrides.title),
    titlePinyin: '',
    year: overrides.year ?? null,
    categoryId: overrides.categoryId ?? 1,
    director: overrides.director ?? null,
    actors: overrides.actors ?? null,
    doubanId: overrides.doubanId ?? null,
    latestEp: overrides.latestEp ?? null,
    tmdbStatus: overrides.tmdbStatus ?? null,
    tmdbId: overrides.tmdbId ?? null,
  });

  it('splits space-separated CJK actor lists while keeping English multi-word names intact', () => {
    expect([...extractPeopleSet('林思意 李宜娟 仁龙 胡轩齐')]).toEqual(['林思意', '李宜娟', '仁龙', '胡轩齐']);
    expect([...extractPeopleSet('TXT  崔然竣  姜太显')]).toEqual(['TXT', '崔然竣', '姜太显']);
    expect([...extractPeopleSet('Jo Hyo-jin, Im Hyung-taek')]).toEqual(['Jo Hyo-jin', 'Im Hyung-taek']);
  });

  it('scores trailing-year, Season-1, and medium-suffix duplicates high and marks them safe', () => {
    // 1. 恶念2026 vs 恶念 (same year, cross category, space-separated actors overlap)
    const a1 = pairRow({
      id: 1,
      title: '恶念2026',
      year: 2026,
      categoryId: 1,
      director: '范江流',
      actors: '林思意 李宜娟 仁龙',
      latestEp: 1,
    });
    const b1 = pairRow({
      id: 2,
      title: '恶念',
      year: 2026,
      categoryId: 2,
      director: '范江流',
      actors: '林思意,李宜娟,胡轩齐',
      latestEp: 1,
    });
    const s1 = scorePair(b1, a1)!;
    expect(s1.score).toBeGreaterThanOrEqual(0.85);
    expect(
      classifyMergeSafety({ score: s1.score, reasons: s1.reasons, target: makeVideo(a1), video: makeVideo(b1) }).safe,
    ).toBe(true);

    // 2. 秘密日记2026 vs 秘密日记 (same year, same category, no crew on one side)
    const a2 = pairRow({ id: 3, title: '秘密日记2026', year: 2026, categoryId: 1, latestEp: 20 });
    const b2 = pairRow({ id: 4, title: '秘密日记', year: 2026, categoryId: 1, actors: '谭盐盐,陈名豪', latestEp: 20 });
    const s2 = scorePair(b2, a2)!;
    expect(s2.score).toBeGreaterThanOrEqual(0.85);
    expect(
      classifyMergeSafety({ score: s2.score, reasons: s2.reasons, target: makeVideo(a2), video: makeVideo(b2) }).safe,
    ).toBe(true);

    // 3. 四海潮味 vs 四海潮味第1季 (Season 1 implicit equivalence)
    const a3 = pairRow({ id: 5, title: '四海潮味', year: 2026, categoryId: 2, latestEp: 9 });
    const b3 = pairRow({ id: 6, title: '四海潮味第1季', year: 2026, categoryId: 2, latestEp: 9 });
    const s3 = scorePair(b3, a3)!;
    expect(s3.score).toBeGreaterThanOrEqual(0.85);
    expect(
      classifyMergeSafety({ score: s3.score, reasons: s3.reasons, target: makeVideo(a3), video: makeVideo(b3) }).safe,
    ).toBe(true);

    // 4. 鲲吞天下 vs 鲲吞天下动态漫 (same category anime, same year, 170 eps)
    const a4 = pairRow({ id: 7, title: '鲲吞天下', year: 2024, categoryId: 4, latestEp: 170 });
    const b4 = pairRow({ id: 8, title: '鲲吞天下动态漫', year: 2024, categoryId: 4, latestEp: 170 });
    const s4 = scorePair(b4, a4)!;
    expect(s4.score).toBeGreaterThanOrEqual(0.82);
    expect(
      classifyMergeSafety({ score: s4.score, reasons: s4.reasons, target: makeVideo(a4), video: makeVideo(b4) }).safe,
    ).toBe(true);

    // 5. Different trailing years (请回答1988 vs 请回答1994) must NOT be treated as trailing-year equivalent
    const a5 = pairRow({ id: 9, title: '请回答1988', year: 2015, categoryId: 1 });
    const b5 = pairRow({ id: 10, title: '请回答1994', year: 2013, categoryId: 1 });
    const s5 = scorePair(b5, a5)!;
    expect(s5.reasons).not.toContain('片名去末尾年份后一致');
  });

  it('allows safe batch merge for long-running shows with year drift <= 5 when corroborated by matching high episodes or crew overlap', () => {
    // 开局一座山 动态漫: 2025 vs 2022, same anime category, both 54 eps
    const a1 = pairRow({ id: 11, title: '开局一座山 动态漫', year: 2025, categoryId: 4, latestEp: 54 });
    const b1 = pairRow({
      id: 12,
      title: '开局一座山 动态漫',
      year: 2022,
      categoryId: 4,
      director: '王巍',
      latestEp: 54,
    });
    const s1 = scorePair(b1, a1)!;
    expect(s1.score).toBeGreaterThanOrEqual(0.8);
    expect(
      classifyMergeSafety({ score: s1.score, reasons: s1.reasons, target: makeVideo(a1), video: makeVideo(b1) }).safe,
    ).toBe(true);

    // 超人回来了 (2013) vs 超人回来了2015 (2015): same variety category + crew overlap
    const a2 = pairRow({
      id: 13,
      title: '超人回来了',
      year: 2013,
      categoryId: 3,
      actors: '秋成勋,张铉诚',
      latestEp: 135,
    });
    const b2 = pairRow({
      id: 14,
      title: '超人回来了2015',
      year: 2015,
      categoryId: 3,
      actors: '宋一国,张铉诚',
      latestEp: 45,
    });
    const s2 = scorePair(b2, a2)!;
    expect(s2.score).toBeGreaterThanOrEqual(0.8);
    expect(
      classifyMergeSafety({ score: s2.score, reasons: s2.reasons, target: makeVideo(a2), video: makeVideo(b2) }).safe,
    ).toBe(true);

    // 机器女友 (2025 vs 2015, ep=1, diff category) must stay unsafe
    const a3 = pairRow({ id: 15, title: '机器女友', year: 2025, categoryId: 1, latestEp: 1 });
    const b3 = pairRow({ id: 16, title: '机器女友', year: 2015, categoryId: 2, latestEp: 1 });
    const s3 = scorePair(b3, a3)!;
    expect(
      classifyMergeSafety({ score: s3.score, reasons: s3.reasons, target: makeVideo(a3), video: makeVideo(b3) }).safe,
    ).toBe(false);
  });

  it('rejects short-title substring noise like 夫人/替身/重返青春 against unrelated long drama titles', () => {
    const cases: [string, string][] = [
      ['夫人', '夫人一身反骨，大叔乖乖屈服'],
      ['替身', '替身扛我跑路了'],
      ['掌心', '掌心小仙妃：凶兽他又在撒娇了'],
      ['重返青春', '人到中年，系统让我重返青春'],
    ];
    for (const [shortT, longT] of cases) {
      const a = pairRow({ id: 20, title: shortT, year: 2025, categoryId: 1 });
      const b = pairRow({ id: 21, title: longT, year: 2026, categoryId: 1 });
      const s = scorePair(b, a)!;
      expect(s.score, `${shortT} vs ${longT}`).toBeLessThan(MERGE_SUGGEST_SCORE);
    }
  });

  it('exposes visual metadata & dual-direction previews in list() and prunes stale/noise pending rows on scan()', async () => {
    const handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const collector = new Collector(handle.db, quiet);
    const app = await buildApp({
      db: handle.db,
      collector,
      sitePassword: '',
      cookieSecret: 'x'.repeat(32),
      cookieSecure: false,
    });
    await app.ready();

    const cats = await handle.db.select().from(categories);
    const animeCat = cats.find((c) => c.slug === 'anime')!.id;
    const tvCat = cats.find((c) => c.slug === 'tv')!.id;
    const [src1, src2] = await handle.db
      .insert(sources)
      .values([
        { name: '源甲', apiUrl: 'http://s1.test/api', format: 'json', enabled: true, weight: 50 },
        { name: '源乙', apiUrl: 'http://s2.test/api', format: 'json', enabled: true, weight: 50 },
      ])
      .returning();

    const [vKeep, vFrom, vShort, vLong, vSameA, vSameB] = await handle.db
      .insert(videos)
      .values([
        {
          title: '开局一座山 动态漫',
          titleNorm: normalizeTitle('开局一座山 动态漫'),
          year: 2025,
          categoryId: animeCat,
          latestEp: 54,
          poster: 'https://img.test/a.jpg',
          description: '<p>开局一座山简介A</p>',
          remarks: '更新至54集',
          isFinished: false,
        },
        {
          title: '开局一座山 动态漫',
          titleNorm: normalizeTitle('开局一座山 动态漫'),
          year: 2022,
          categoryId: animeCat,
          latestEp: 54,
          director: '王巍',
          doubanId: '35791920',
          poster: 'https://img.test/b.jpg',
          description: '开局一座山完整简介B',
          remarks: '全54集',
          isFinished: true,
        },
        { title: '夫人', titleNorm: '夫人', year: 2025, categoryId: tvCat, latestEp: 24 },
        {
          title: '夫人一身反骨，大叔乖乖屈服',
          titleNorm: '夫人一身反骨大叔乖乖屈服',
          year: 2026,
          categoryId: tvCat,
          latestEp: 60,
        },
        { title: '同源重合剧A', titleNorm: '同源重合剧a', year: 2025, categoryId: tvCat },
        { title: '同源重合剧A', titleNorm: '同源重合剧a', year: 2025, categoryId: tvCat },
      ])
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: vKeep!.id, sourceId: src1!.id, remoteVodId: 'k1', remoteTitle: '开局一座山 动态漫' },
      { videoId: vFrom!.id, sourceId: src2!.id, remoteVodId: 'k2', remoteTitle: '开局一座山 动态漫' },
      { videoId: vShort!.id, sourceId: src1!.id, remoteVodId: 'n1', remoteTitle: '夫人' },
      { videoId: vLong!.id, sourceId: src2!.id, remoteVodId: 'n2', remoteTitle: '夫人一身反骨，大叔乖乖屈服' },
      // Both vSameA and vSameB share src1!
      { videoId: vSameA!.id, sourceId: src1!.id, remoteVodId: 'sa1', remoteTitle: '同源重合剧A' },
      { videoId: vSameB!.id, sourceId: src1!.id, remoteVodId: 'sa2', remoteTitle: '同源重合剧A' },
    ]);

    const [candGood, candNoise, candSameSrc] = await handle.db
      .insert(mergeCandidates)
      .values([
        { videoId: vFrom!.id, targetId: vKeep!.id, score: 0.7, reasons: ['片名去后缀后一致'] },
        { videoId: vLong!.id, targetId: vShort!.id, score: 0.62, reasons: ['片名部分匹配'] },
        { videoId: vSameB!.id, targetId: vSameA!.id, score: 0.9, reasons: ['片名去后缀后一致'] },
      ])
      .returning();

    const listRes = await app.inject({ method: 'GET', url: '/api/admin/merges?limit=200' });
    const listBody = listRes.json<MergeCandidateList>();
    const good = listBody.items.find((i) => i.id === candGood!.id)!;
    const noise = listBody.items.find((i) => i.id === candNoise!.id)!;
    const sameSrc = listBody.items.find((i) => i.id === candSameSrc!.id)!;

    // Safe item sorted first, has poster/description/remarks and both preview directions
    expect(listBody.items[0]!.id).toBe(candGood!.id);
    expect(good.safe).toBe(true);
    expect(good.stale).toBe(false);
    expect(good.target.poster).toMatch(/^\/api\/img\/poster\/\d+\?v=/);
    expect(good.target.description).toBe('开局一座山简介A');
    expect(good.video.remarks).toBe('全54集');
    expect(good.preview.year).toBe(2025);
    expect(good.previewKeepVideo.year).toBe(2022);
    expect(noise.stale).toBe(true);
    expect(sameSrc.stale).toBe(true);

    // Calling scan() prunes the 2 stale candidates and reports cleaned >= 2
    const scanRes = await app.inject({ method: 'POST', url: '/api/admin/merges/scan' });
    expect(scanRes.statusCode).toBe(200);
    const scanBody = scanRes.json<MergeScanResult>();
    expect(scanBody.cleaned).toBeGreaterThanOrEqual(2);

    const afterList = (
      await app.inject({ method: 'GET', url: '/api/admin/merges?limit=200' })
    ).json<MergeCandidateList>();
    expect(afterList.items.map((i) => i.id)).toContain(candGood!.id);
    expect(afterList.items.map((i) => i.id)).not.toContain(candNoise!.id);
    expect(afterList.items.map((i) => i.id)).not.toContain(candSameSrc!.id);

    await app.close();
    await handle.close();
  });

  it('auto-merges safe candidates when autoMergeSafe is enabled while keeping manual-review homonyms untouched', async () => {
    const handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const collector = new Collector(handle.db, quiet);
    const app = await buildApp({
      db: handle.db,
      collector,
      sitePassword: '',
      cookieSecret: 'x'.repeat(32),
      cookieSecure: false,
    });
    await app.ready();

    const cats = await handle.db.select().from(categories);
    const tvCat = cats.find((c) => c.slug === 'tv')!.id;
    const movieCat = cats.find((c) => c.slug === 'movie')!.id;
    const animeCat = cats.find((c) => c.slug === 'anime')!.id;
    const [src1, src2] = await handle.db
      .insert(sources)
      .values([
        { name: '源一', apiUrl: 'http://a1.test/api', format: 'json', enabled: true, weight: 50 },
        { name: '源二', apiUrl: 'http://a2.test/api', format: 'json', enabled: true, weight: 50 },
      ])
      .returning();

    const [en1, en2, kt1, kt2, jq1, jq2] = await handle.db
      .insert(videos)
      .values([
        {
          title: '恶念2026',
          titleNorm: normalizeTitle('恶念2026'),
          year: 2026,
          categoryId: tvCat,
          director: '范江流',
          actors: '林思意 李宜娟',
          remarks: '正片',
          latestEp: 1,
        },
        {
          title: '恶念',
          titleNorm: normalizeTitle('恶念'),
          year: 2026,
          categoryId: movieCat,
          director: '范江流',
          actors: '林思意,李宜娟',
          remarks: '正片',
          latestEp: 1,
        },
        { title: '鲲吞天下', titleNorm: normalizeTitle('鲲吞天下'), year: 2024, categoryId: animeCat, latestEp: 170 },
        {
          title: '鲲吞天下动态漫',
          titleNorm: normalizeTitle('鲲吞天下动态漫'),
          year: 2024,
          categoryId: animeCat,
          director: '十只羊',
          latestEp: 170,
        },
        { title: '机器女友', titleNorm: normalizeTitle('机器女友'), year: 2025, categoryId: tvCat, latestEp: 1 },
        { title: '机器女友', titleNorm: normalizeTitle('机器女友'), year: 2015, categoryId: movieCat, latestEp: 1 },
      ])
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: en1!.id, sourceId: src1!.id, remoteVodId: 'e1', remoteTitle: '恶念2026' },
      { videoId: en2!.id, sourceId: src2!.id, remoteVodId: 'e2', remoteTitle: '恶念' },
      { videoId: kt1!.id, sourceId: src1!.id, remoteVodId: 'k1', remoteTitle: '鲲吞天下' },
      { videoId: kt2!.id, sourceId: src2!.id, remoteVodId: 'k2', remoteTitle: '鲲吞天下动态漫' },
      { videoId: jq1!.id, sourceId: src1!.id, remoteVodId: 'j1', remoteTitle: '机器女友' },
      { videoId: jq2!.id, sourceId: src2!.id, remoteVodId: 'j2', remoteTitle: '机器女友' },
    ]);

    await handle.db.insert(mergeCandidates).values([
      { videoId: en2!.id, targetId: en1!.id, score: 0.88, reasons: ['片名去末尾年份后一致'] },
      { videoId: kt2!.id, targetId: kt1!.id, score: 0.85, reasons: ['片名去形态后缀后一致'] },
      { videoId: jq2!.id, targetId: jq1!.id, score: 0.63, reasons: ['片名去后缀后一致'] },
    ]);

    // Default setting should be enabled (true)
    const initial = (
      await app.inject({ method: 'GET', url: '/api/admin/merges?limit=200' })
    ).json<MergeCandidateList>();
    expect(initial.autoMergeSafe).toBe(true);
    expect(initial.items).toHaveLength(3);

    // Disable autoMergeSafe -> scan({ autoMerge: true }) must NOT auto-merge
    const offRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/merges/settings',
      payload: { autoMergeSafe: false },
    });
    expect(offRes.statusCode).toBe(200);
    expect(offRes.json<{ autoMergeSafe: boolean }>().autoMergeSafe).toBe(false);

    const scanOff = (
      await app.inject({ method: 'POST', url: '/api/admin/merges/scan', payload: { autoMerge: true } })
    ).json<MergeScanResult>();
    expect(scanOff.autoMerged).toBe(0);

    // Re-enable autoMergeSafe -> scan({ autoMerge: true }) auto-merges the 2 safe items and leaves 机器女友 pending
    const onRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/merges/settings',
      payload: { autoMergeSafe: true },
    });
    expect(onRes.statusCode).toBe(200);
    expect(onRes.json<{ autoMergeSafe: boolean }>().autoMergeSafe).toBe(true);

    const scanOn = (
      await app.inject({ method: 'POST', url: '/api/admin/merges/scan', payload: { autoMerge: true } })
    ).json<MergeScanResult>();
    expect(scanOn.autoMerged).toBe(2);

    const after = (await app.inject({ method: 'GET', url: '/api/admin/merges?limit=200' })).json<MergeCandidateList>();
    expect(after.items).toHaveLength(1);
    expect(after.items[0]!.target.title).toBe('机器女友');

    // Verify smart fusion applied to 恶念2026 + 恶念 -> 恶念 (电影) and 鲲吞天下 got director 十只羊
    const [fusedEn] = await handle.db.select().from(videos).where(eq(videos.id, en1!.id));
    expect(fusedEn?.title).toBe('恶念');
    expect(fusedEn?.categoryId).toBe(movieCat);
    const [fusedKt] = await handle.db.select().from(videos).where(eq(videos.id, kt1!.id));
    expect(fusedKt?.director).toBe('十只羊');

    await app.close();
    await handle.close();
  });
});
