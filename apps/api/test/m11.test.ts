import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { categories, episodes, lineSpeeds, playLines, sourceCategories, sources, videos, videoSources, watchHistory } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';

const MB = 1024 * 1024;
let now = 1_800_000_000_000;
let handle: DbHandle;
let app: FastifyInstance;

async function call(method: string, url: string, opts: { cookie?: string; body?: unknown } = {}) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: opts.body as object | undefined,
    cookies: opts.cookie ? { vh_session: opts.cookie } : {},
  });
  const cookie = res.cookies.find((c) => c.name === 'vh_session')?.value as string | undefined;
  return { status: res.statusCode, body: res.body ? res.json() : null, cookie };
}

const sample = (bps: number, at: number, n = 1) => ({ bps, at, n });

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  app = await buildApp({ db: handle.db, sitePassword: '', cookieSecret: 'x'.repeat(32), cookieSecure: false, now: () => now });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('线路测速记录同步', () => {
  let owner = '';
  let alice = '';

  it('没同步过时是空的；两台设备先后上传，合并后每条线路取较新的', async () => {
    owner = (await call('POST', '/api/account/password', { body: { next: 'owner-pass-1' } })).cookie!;
    expect((await call('GET', '/api/account/line-speeds', { cookie: owner })).body).toEqual({ book: {}, clearedAt: null });

    const laptop = { '1:d': sample(4 * MB, now - 60_000, 3), '2:p': sample(1 * MB, now - 120_000) };
    const r1 = await call('POST', '/api/account/line-speeds', { cookie: owner, body: { book: laptop } });
    expect(r1.status).toBe(200);
    expect(r1.body.book).toEqual(laptop);

    now += 1000;
    const phone = { '1:d': sample(0.5 * MB, now - 300_000, 8), '3:d': sample(2 * MB, now - 1000) };
    const r2 = await call('POST', '/api/account/line-speeds', { cookie: owner, body: { book: phone } });
    expect(Object.keys(r2.body.book).sort()).toEqual(['1:d', '2:p', '3:d']);
    expect(r2.body.book['1:d'].bps).toBe(4 * MB);
    expect((await call('GET', '/api/account/line-speeds', { cookie: owner })).body.book).toEqual(r2.body.book);
  });

  it('设备时钟比服务器快时按服务器时间记', async () => {
    const r = await call('POST', '/api/account/line-speeds', { cookie: owner, body: { book: { '9:d': sample(MB, now + 86_400_000) } } });
    expect(r.body.book['9:d'].at).toBe(now);
  });

  it('清除后其他设备再传旧记录也不会回来，新记录照常合并', async () => {
    const before = (await call('GET', '/api/account/line-speeds', { cookie: owner })).body.book;
    now += 1000;
    const cleared = await call('DELETE', '/api/account/line-speeds', { cookie: owner });
    expect(cleared.body).toEqual({ book: {}, clearedAt: now });

    now += 1000;
    const stale = await call('POST', '/api/account/line-speeds', {
      cookie: owner,
      body: { book: { ...before, '5:p': sample(3 * MB, now - 10) } },
    });
    expect(Object.keys(stale.body.book)).toEqual(['5:p']);
    expect(stale.body.clearedAt).toBe(now - 1000);
  });

  it('只能看到自己的记录', async () => {
    const inv = (await call('POST', '/api/admin/invites', { cookie: owner, body: {} })).body.code;
    alice = (await call('POST', '/api/auth/register', { body: { code: inv, username: 'alice', password: 'alice-pass-1' } })).cookie!;
    expect((await call('GET', '/api/account/line-speeds', { cookie: alice })).body).toEqual({ book: {}, clearedAt: null });
    await call('POST', '/api/account/line-speeds', { cookie: alice, body: { book: { '7:d': sample(MB, now) } } });
    expect(Object.keys((await call('GET', '/api/account/line-speeds', { cookie: owner })).body.book)).toEqual(['5:p']);
  });

  it('格式不对、条目太多的拒绝；未登录 401', async () => {
    const bad = [
      { abc: sample(1, now) },
      { '1:x': sample(1, now) },
      { '1:d': sample(-1, now) },
      { '1:d': sample(1, now, 0) },
      { '1:d': { bps: 'fast', at: now, n: 1 } },
      Object.fromEntries(Array.from({ length: 401 }, (_, i) => [`${i}:d`, sample(1, now)])),
    ];
    for (const book of bad) {
      expect((await call('POST', '/api/account/line-speeds', { cookie: owner, body: { book } })).status).toBe(400);
    }
    expect((await call('GET', '/api/account/line-speeds')).status).toBe(401);
  });

  it('删除账号时一并删除', async () => {
    const list = (await call('GET', '/api/admin/users', { cookie: owner })).body;
    const key = list.users.find((u: { username: string }) => u.username === 'alice').key;
    expect((await call('DELETE', `/api/admin/users/${key}`, { cookie: owner })).status).toBe(200);
    expect(await handle.db.select().from(lineSpeeds).where(eq(lineSpeeds.userKey, key))).toHaveLength(0);
    expect(await handle.db.select().from(lineSpeeds)).toHaveLength(1);
  });
});

describe('不采集分类：移除已采集的条目', () => {
  let a = 0;
  let b = 0;
  let owner = '';
  const vid: Record<string, number> = {};

  beforeAll(async () => {
    const [tv] = await handle.db.select().from(categories).where(eq(categories.slug, 'tv'));
    a = (await handle.db.insert(sources).values({ name: '源甲', apiUrl: 'http://a.invalid/api' }).returning({ id: sources.id }))[0]!.id;
    b = (await handle.db.insert(sources).values({ name: '源乙', apiUrl: 'http://b.invalid/api' }).returning({ id: sources.id }))[0]!.id;
    await handle.db.insert(sourceCategories).values([
      { sourceId: a, remoteTypeId: 42, remoteName: 'AI漫剧', categoryId: null },
      { sourceId: a, remoteTypeId: 26, remoteName: '国产剧', categoryId: tv!.id },
    ]);
    const add = async (key: string, entries: [number, number | null][]) => {
      const [v] = await handle.db
        .insert(videos)
        .values({ title: key, titleNorm: key, categoryId: tv!.id })
        .returning({ id: videos.id });
      vid[key] = v!.id;
      for (const [sourceId, remoteTypeId] of entries) {
        const [vs] = await handle.db
          .insert(videoSources)
          .values({ videoId: v!.id, sourceId, remoteVodId: `${key}-${sourceId}`, remoteTitle: key, remoteTypeId })
          .returning({ id: videoSources.id });
        const [line] = await handle.db.insert(playLines).values({ videoSourceId: vs!.id, name: 'm3u8' }).returning({ id: playLines.id });
        await handle.db.insert(episodes).values({ lineId: line!.id, sort: 0, label: '第1集', url: `http://x.invalid/${key}.m3u8` });
      }
    };
    await add('只有甲的漫剧', [[a, 42]]);
    await add('甲乙都有', [[a, 42], [b, 26]]);
    await add('甲的国产剧', [[a, 26]]);
    await handle.db.insert(watchHistory).values({ userKey: 'owner', videoId: vid['只有甲的漫剧']!, epKey: 'n1', epLabel: '第1集', positionSec: 10, durationSec: 100 });
    owner = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } })).cookie!;
  });

  it('分类列表带已采集条数', async () => {
    const list = (await call('GET', `/api/admin/sources/${a}/categories`, { cookie: owner })).body;
    const byType = Object.fromEntries(list.map((c: { remoteTypeId: number; collected: number }) => [c.remoteTypeId, c.collected]));
    expect(byType).toEqual({ 26: 1, 42: 2 });
  });

  it('还绑定着分类的、不存在的分类不能移除', async () => {
    const bound = await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [26] } });
    expect(bound.status).toBe(400);
    expect(bound.body.error).toContain('不采集');
    expect((await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [99] } })).status).toBe(400);
    expect((await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [] } })).status).toBe(400);
  });

  it('只来自这个分类的影片整部删除，其他源也有的只去掉这个源', async () => {
    const r = await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [42] } });
    expect(r.body).toEqual({ entries: 2, videosDeleted: 1, videosKept: 1 });

    const left = await handle.db.select({ id: videos.id }).from(videos);
    const ids = new Set(left.map((v) => v.id));
    expect(ids.has(vid['只有甲的漫剧']!)).toBe(false);
    expect(ids.has(vid['甲乙都有']!)).toBe(true);
    expect(ids.has(vid['甲的国产剧']!)).toBe(true);
    // 留下的影片只剩源乙的条目；观看记录、线路、剧集随外键删除
    const kept = await handle.db.select().from(videoSources).where(eq(videoSources.videoId, vid['甲乙都有']!));
    expect(kept.map((k) => k.sourceId)).toEqual([b]);
    expect(await handle.db.select().from(watchHistory).where(eq(watchHistory.videoId, vid['只有甲的漫剧']!))).toHaveLength(0);
    expect(await handle.db.select().from(playLines)).toHaveLength(2);

    const list = (await call('GET', `/api/admin/sources/${a}/categories`, { cookie: owner })).body;
    expect(list.find((c: { remoteTypeId: number }) => c.remoteTypeId === 42).collected).toBe(0);
  });
});

describe('合并了多个版本的影片：线路展示名', () => {
  it('同一个源的国语、泰语两个条目按版本区分，详情和播放候选一致', async () => {
    const [tv] = await handle.db.select().from(categories).where(eq(categories.slug, 'tv'));
    const src = (await handle.db.insert(sources).values({ name: '源丙', apiUrl: 'http://c.invalid/api' }).returning({ id: sources.id }))[0]!.id;
    const [v] = await handle.db.insert(videos).values({ title: '多版本剧', titleNorm: '多版本剧', categoryId: tv!.id }).returning({ id: videos.id });
    for (const [rid, title] of [['1', '多版本剧国语'], ['2', '多版本剧泰语']] as const) {
      const [vs] = await handle.db
        .insert(videoSources)
        .values({ videoId: v!.id, sourceId: src, remoteVodId: rid, remoteTitle: title })
        .returning({ id: videoSources.id });
      const [line] = await handle.db.insert(playLines).values({ videoSourceId: vs!.id, name: 'cm3u8' }).returning({ id: playLines.id });
      await handle.db.insert(episodes).values({ lineId: line!.id, sort: 0, epNo: 1, label: '第1集', url: `http://x.invalid/${rid}.m3u8` });
    }
    const owner = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } })).cookie!;
    const detail = (await call('GET', `/api/videos/${v!.id}`, { cookie: owner })).body;
    expect(detail.lines.map((l: { label: string; version: string }) => [l.label, l.version])).toEqual([
      ['源丙 · 国语', '国语'],
      ['源丙 · 泰语', '泰语'],
    ]);
    const play = (await call('GET', `/api/play/${v!.id}?ep=n1`, { cookie: owner })).body;
    expect(play.candidates.map((c: { label: string }) => c.label).sort()).toEqual(['源丙 · 国语', '源丙 · 泰语']);
  });
});
