import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { episodes, playLines, sources, subscriptions, videoSources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

let handle: DbHandle;
let app: FastifyInstance;
let shortVideoId: number;
let varietyVideoId: number;
let mixedVideoId: number;
let longVideoId: number;
let unfollowedVideoId: number;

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

  const [src] = await handle.db
    .insert(sources)
    .values({ name: '测试源', apiUrl: 'http://test.local/api.php/provide/vod/', enabled: true, weight: 80 })
    .returning();

  // 1. 12-ep short series (latestEp = 8)
  const [vShort] = await handle.db
    .insert(videos)
    .values({ title: '独一无二的浪漫', titleNorm: '独一无二的浪漫', latestEp: 8, totalEps: 12, isFinished: false })
    .returning();
  shortVideoId = vShort!.id;
  const [vsShort] = await handle.db
    .insert(videoSources)
    .values({ videoId: shortVideoId, sourceId: src!.id, remoteVodId: '101', remoteTitle: '独一无二的浪漫' })
    .returning();
  const [lineShort] = await handle.db
    .insert(playLines)
    .values({ videoSourceId: vsShort!.id, name: '主线路', sort: 0 })
    .returning();
  await handle.db.insert(episodes).values(
    Array.from({ length: 8 }, (_, idx) => ({
      lineId: lineShort!.id,
      sort: idx,
      label: `第${String(idx + 1).padStart(2, '0')}集`,
      epNo: idx + 1,
      url: `http://test.local/short/${idx + 1}.m3u8`,
    })),
  );

  // 2. Non-numbered variety show (epNo = null, sort = 0..2)
  const [vVar] = await handle.db
    .insert(videos)
    .values({ title: '周末综艺', titleNorm: '周末综艺', latestEp: 3, totalEps: null, isFinished: false })
    .returning();
  varietyVideoId = vVar!.id;
  const [vsVar] = await handle.db
    .insert(videoSources)
    .values({ videoId: varietyVideoId, sourceId: src!.id, remoteVodId: '102', remoteTitle: '周末综艺' })
    .returning();
  const [lineVar] = await handle.db
    .insert(playLines)
    .values({ videoSourceId: vsVar!.id, name: '综艺线', sort: 0 })
    .returning();
  await handle.db.insert(episodes).values([
    { lineId: lineVar!.id, sort: 0, label: '20261124期', epNo: null, url: 'http://test.local/var/1.m3u8' },
    { lineId: lineVar!.id, sort: 1, label: '20261201期', epNo: null, url: 'http://test.local/var/2.m3u8' },
    { lineId: lineVar!.id, sort: 2, label: '20261208期', epNo: null, url: 'http://test.local/var/3.m3u8' },
  ]);

  // 2b. Mixed trailer (epNo: null, sort: 0) before Episode 1 (epNo: 1, sort: 1)
  const [vMix] = await handle.db
    .insert(videos)
    .values({ title: '带预告的剧', titleNorm: '带预告的剧', latestEp: 3, totalEps: 3, isFinished: false })
    .returning();
  mixedVideoId = vMix!.id;
  const [vsMix] = await handle.db
    .insert(videoSources)
    .values({ videoId: mixedVideoId, sourceId: src!.id, remoteVodId: '102b', remoteTitle: '带预告的剧' })
    .returning();
  const [lineMix] = await handle.db
    .insert(playLines)
    .values({ videoSourceId: vsMix!.id, name: '混排线', sort: 0 })
    .returning();
  await handle.db.insert(episodes).values([
    { lineId: lineMix!.id, sort: 0, label: '先导预告', epNo: null, url: 'http://test.local/mix/trailer.m3u8' },
    { lineId: lineMix!.id, sort: 1, label: '第01集', epNo: 1, url: 'http://test.local/mix/1.m3u8' },
    { lineId: lineMix!.id, sort: 2, label: '第02集', epNo: 2, url: 'http://test.local/mix/2.m3u8' },
  ]);

  // 3. Long-running show (latestEp = 288, no episode rows for ep 25 -> fallback)
  const [vLong] = await handle.db
    .insert(videos)
    .values({ title: '完美世界', titleNorm: '完美世界', latestEp: 288, totalEps: null, isFinished: false })
    .returning();
  longVideoId = vLong!.id;

  // 4. Unfollowed show
  const [vUnf] = await handle.db
    .insert(videos)
    .values({ title: '未追剧测试', titleNorm: '未追剧测试', latestEp: 10, totalEps: 10, isFinished: true })
    .returning();
  unfollowedVideoId = vUnf!.id;

  // Follow first 3 shows; simulate freshEps = 2 on shortVideoId
  await app.inject({ method: 'PUT', url: `/api/follows/${shortVideoId}`, payload: {} });
  await app.inject({ method: 'PUT', url: `/api/follows/${varietyVideoId}`, payload: {} });
  await app.inject({ method: 'PUT', url: `/api/follows/${mixedVideoId}`, payload: {} });
  await app.inject({ method: 'PUT', url: `/api/follows/${longVideoId}`, payload: {} });
  await handle.db.update(subscriptions).set({ seenLatestEp: 6 }).where(eq(subscriptions.videoId, shortVideoId));
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

const putSeen = async (videoId: number, payload: unknown) => {
  const res = await app.inject({ method: 'PUT', url: `/api/follows/${videoId}/seen`, payload: payload as never });
  return { status: res.statusCode, body: res.json() };
};

describe('PUT /api/follows/:id/seen', () => {
  it('marks episode as watched, syncs watchHistory, clears freshEps, and returns updated FollowItem', async () => {
    const r = await putSeen(shortVideoId, { ep: 3 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 3,
      newEps: 5,
      freshEps: 0,
      group: 'new',
      history: { epKey: 'n3', epLabel: '第03集' },
      cta: { label: '看 第 4 集', epKey: 'n4' },
    });

    const histRes = await app.inject({ method: 'GET', url: '/api/history' });
    const hist = histRes.json().find((h: { videoId: number }) => h.videoId === shortVideoId);
    expect(hist).toMatchObject({
      videoId: shortVideoId,
      epKey: 'n3',
      epLabel: '第03集',
      positionSec: 1,
      durationSec: 1,
    });
  });

  it('transitions show to caught when marking latestEp', async () => {
    const r = await putSeen(shortVideoId, { ep: 8 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 8,
      newEps: 0,
      freshEps: 0,
      group: 'caught',
      cta: null,
    });
  });

  it('clears watchHistory and resets to unwatched when ep === 0', async () => {
    const r = await putSeen(shortVideoId, { ep: 0 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 0,
      newEps: 8,
      group: 'new',
      history: null,
      cta: { label: '开始看', epKey: null },
    });

    const histRes = await app.inject({ method: 'GET', url: '/api/history' });
    const hist = histRes.json().find((h: { videoId: number }) => h.videoId === shortVideoId);
    expect(hist).toBeUndefined();
  });

  it('resolves sort-based epKey and real label for non-numbered episodes', async () => {
    const r = await putSeen(varietyVideoId, { ep: 2 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 2,
      newEps: 1,
      history: { epKey: 's1', epLabel: '20261201期' },
      cta: { label: '看下一集', epKey: 's2' },
    });
  });

  it('prioritizes numbered epNo over non-numbered trailer at sort 0 when marking ep 1', async () => {
    const r = await putSeen(mixedVideoId, { ep: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 1,
      newEps: 2,
      history: { epKey: 'n1', epLabel: '第01集' },
      cta: { label: '看 第 2 集', epKey: 'n2' },
    });
  });

  it('falls back to n{ep} when episode detail rows are absent', async () => {
    const r = await putSeen(longVideoId, { ep: 25 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      seenEp: 25,
      newEps: 263,
      history: { epKey: 'n25', epLabel: '第25集' },
      cta: { label: '看 第 26 集', epKey: 'n26' },
    });
  });

  it('rejects ep > latestEp, negative ep, and unfollowed videos', async () => {
    expect((await putSeen(shortVideoId, { ep: 9 })).status).toBe(400);
    expect((await putSeen(shortVideoId, { ep: -1 })).status).toBe(400);
    expect((await putSeen(unfollowedVideoId, { ep: 1 })).status).toBe(400);
  });
});
