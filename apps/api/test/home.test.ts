import type { HomeData } from '@vodhub/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, sources, videoSources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { stripOverviewHtml } from '../src/services/catalog.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

let handle: DbHandle;
let app: FastifyInstance;
let tvCatId: number;
let movieCatId: number;
let animeCatId: number;
let sourceId: number;
let videoWithTmdbId: number;
let videoWithHtmlDescId: number;
let movieWithBackdropId: number;
let animeWithBackdropId: number;
let extraTvWithBackdropId: number;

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
  tvCatId = cats.find((c) => c.slug === 'tv')!.id;
  movieCatId = cats.find((c) => c.slug === 'movie')!.id;
  animeCatId = cats.find((c) => c.slug === 'anime')!.id;

  const [src] = await handle.db
    .insert(sources)
    .values({ name: 'HomeTestSource', apiUrl: 'http://home.test/api', format: 'json', enabled: true })
    .returning();
  sourceId = src!.id;

  const [v1] = await handle.db
    .insert(videos)
    .values({
      title: '葬送的芙莉莲',
      titleNorm: '葬送的芙莉莲',
      year: 2023,
      area: '日本',
      categoryId: tvCatId,
      isFinished: false,
      latestEp: 26,
      totalEps: 28,
      rating: 8.9,
      backdrop: 'https://image.tmdb.org/t/p/w1280/frieren.jpg',
      tmdbOverview: '  勇者一行人打倒魔王后，精灵魔法使踏上新的旅程。  ',
      description: '<p>资源站旧简介</p>',
      updatedAt: new Date('2026-12-05T10:00:00Z'),
    })
    .returning();
  videoWithTmdbId = v1!.id;

  const [v2] = await handle.db
    .insert(videos)
    .values({
      title: '唐朝诡事录之西行',
      titleNorm: '唐朝诡事录之西行',
      year: 2024,
      area: '中国大陆',
      categoryId: tvCatId,
      isFinished: false,
      latestEp: 36,
      totalEps: 40,
      rating: 8.6,
      backdrop: null,
      tmdbOverview: null,
      description: '<p>盛唐长安&nbsp;风云再起，<br/>卢凌风与苏无名&quot;西行&quot;破案。</p>',
      updatedAt: new Date('2026-12-05T09:00:00Z'),
    })
    .returning();
  videoWithHtmlDescId = v2!.id;

  const [v3] = await handle.db
    .insert(videos)
    .values({
      title: '沙丘 2',
      titleNorm: '沙丘2',
      year: 2024,
      area: '美国',
      categoryId: movieCatId,
      isFinished: true,
      latestEp: 1,
      totalEps: 1,
      rating: 8.4,
      backdrop: 'https://image.tmdb.org/t/p/w1280/dune2.jpg',
      tmdbOverview: '保罗与弗雷曼人展开反击。',
      updatedAt: new Date('2026-12-05T08:00:00Z'),
    })
    .returning();
  movieWithBackdropId = v3!.id;

  const [v4] = await handle.db
    .insert(videos)
    .values({
      title: '迷宫饭',
      titleNorm: '迷宫饭',
      year: 2024,
      area: '日本',
      categoryId: animeCatId,
      isFinished: true,
      latestEp: 24,
      totalEps: 24,
      rating: 8.7,
      backdrop: 'https://image.tmdb.org/t/p/w1280/dungeon.jpg',
      tmdbOverview: '在迷宫里烹饪魔物的冒险故事。',
      updatedAt: new Date('2026-12-05T07:00:00Z'),
    })
    .returning();
  animeWithBackdropId = v4!.id;

  const [v5] = await handle.db
    .insert(videos)
    .values({
      title: '漫长的季节',
      titleNorm: '漫长的季节',
      year: 2023,
      area: '中国大陆',
      categoryId: tvCatId,
      isFinished: true,
      latestEp: 12,
      totalEps: 12,
      rating: 9.4,
      backdrop: 'https://image.tmdb.org/t/p/w1280/longseason.jpg',
      tmdbOverview: '跨越二十年的桦林往事。',
      updatedAt: new Date('2026-12-05T06:00:00Z'),
    })
    .returning();
  extraTvWithBackdropId = v5!.id;

  await handle.db.insert(videoSources).values([
    { videoId: videoWithTmdbId, sourceId, remoteVodId: 'v1', remoteTitle: '葬送的芙莉莲' },
    { videoId: videoWithHtmlDescId, sourceId, remoteVodId: 'v2', remoteTitle: '唐朝诡事录之西行' },
    { videoId: movieWithBackdropId, sourceId, remoteVodId: 'v3', remoteTitle: '沙丘 2' },
    { videoId: animeWithBackdropId, sourceId, remoteVodId: 'v4', remoteTitle: '迷宫饭' },
    { videoId: extraTvWithBackdropId, sourceId, remoteVodId: 'v5', remoteTitle: '漫长的季节' },
  ]);
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('stripOverviewHtml', () => {
  it('strips HTML tags, decodes common entities, and collapses whitespace', () => {
    expect(stripOverviewHtml('<p>盛唐长安&nbsp;风云再起，<br/>卢凌风&quot;西行&quot;&amp;破案。</p>')).toBe(
      '盛唐长安 风云再起， 卢凌风"西行"&破案。',
    );
    expect(stripOverviewHtml('   <p><br/></p>  ')).toBeNull();
    expect(stripOverviewHtml(null)).toBeNull();
    expect(stripOverviewHtml('')).toBeNull();
  });
});

describe('GET /api/home enrichment', () => {
  it('returns VideoCard.rating and featuredFallback when upNext is empty', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/home' });
    expect(res.statusCode).toBe(200);
    const body = res.json<HomeData>();

    expect(body.upNext).toHaveLength(0);
    const tvBlock = body.latest.find((b) => b.category.id === tvCatId);
    expect(tvBlock?.items[0]?.rating).toBeCloseTo(8.9, 1);
    expect(tvBlock?.items[1]?.rating).toBeCloseTo(8.6, 1);

    expect(body.featuredFallback).toBeTruthy();
    expect(body.featuredFallback?.video.id).toBe(videoWithTmdbId);
    expect(body.featuredFallback?.video.rating).toBeCloseTo(8.9, 1);
    expect(body.featuredFallback?.backdrop).toMatch(/^\/api\/img\/backdrop\//);
    expect(body.featuredFallback?.overview).toBe('勇者一行人打倒魔王后，精灵魔法使踏上新的旅程。');

    expect(body.featuredFallbacks).toHaveLength(4);
    expect(body.featuredFallbacks?.map((f) => f.video.id)).toEqual([
      videoWithTmdbId,
      movieWithBackdropId,
      animeWithBackdropId,
      extraTvWithBackdropId,
    ]);
    expect(body.featuredFallbacks?.[0]).toEqual(body.featuredFallback);
    expect(body.featuredFallbacks?.every((f) => Boolean(f.backdrop))).toBe(true);
  });

  it('returns cleaned overview on upNext (tmdbOverview preferred, HTML description stripped) and omits featuredFallback', async () => {
    expect(
      (await app.inject({ method: 'PUT', url: `/api/follows/${videoWithTmdbId}`, payload: { notify: true } }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'PUT', url: `/api/follows/${videoWithHtmlDescId}`, payload: { notify: true } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/history',
          payload: {
            videoId: videoWithHtmlDescId,
            epKey: 'n18',
            epLabel: '第 18 集',
            lineId: null,
            positionSec: 1450,
            durationSec: 2690,
          },
        })
      ).statusCode,
    ).toBe(200);

    const res = await app.inject({ method: 'GET', url: '/api/home' });
    expect(res.statusCode).toBe(200);
    const body = res.json<HomeData>();

    expect(body.featuredFallback).toBeNull();
    expect(body.featuredFallbacks).toEqual([]);
    expect(body.upNext).toHaveLength(2);

    const tang = body.upNext.find((i) => i.video.id === videoWithHtmlDescId);
    expect(tang?.video.rating).toBeCloseTo(8.6, 1);
    expect(tang?.backdrop).toBeNull();
    expect(tang?.overview).toBe('盛唐长安 风云再起， 卢凌风与苏无名"西行"破案。');

    const frieren = body.upNext.find((i) => i.video.id === videoWithTmdbId);
    expect(frieren?.video.rating).toBeCloseTo(8.9, 1);
    expect(frieren?.backdrop).toMatch(/^\/api\/img\/backdrop\//);
    expect(frieren?.overview).toBe('勇者一行人打倒魔王后，精灵魔法使踏上新的旅程。');
  });
});
