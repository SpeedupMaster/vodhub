import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import {
  categories,
  episodes,
  playLines,
  sourceCategories,
  sources,
  videoSources,
  videos,
  watchHistory,
} from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';

const now = 1_800_000_000_000;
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

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  app = await buildApp({
    db: handle.db,
    sitePassword: '',
    cookieSecret: 'x'.repeat(32),
    cookieSecure: false,
    now: () => now,
  });
  await call('POST', '/api/account/password', { body: { next: 'owner-pass-1' } });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('不采集分类：移除已采集的条目', () => {
  let a = 0;
  let b = 0;
  let owner = '';
  const vid: Record<string, number> = {};

  beforeAll(async () => {
    const [tv] = await handle.db.select().from(categories).where(eq(categories.slug, 'tv'));
    a = (
      await handle.db
        .insert(sources)
        .values({ name: '源甲', apiUrl: 'http://a.invalid/api' })
        .returning({ id: sources.id })
    )[0]!.id;
    b = (
      await handle.db
        .insert(sources)
        .values({ name: '源乙', apiUrl: 'http://b.invalid/api' })
        .returning({ id: sources.id })
    )[0]!.id;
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
        const [line] = await handle.db
          .insert(playLines)
          .values({ videoSourceId: vs!.id, name: 'm3u8' })
          .returning({ id: playLines.id });
        await handle.db
          .insert(episodes)
          .values({ lineId: line!.id, sort: 0, label: '第1集', url: `http://x.invalid/${key}.m3u8` });
      }
    };
    await add('只有甲的漫剧', [[a, 42]]);
    await add('甲乙都有', [
      [a, 42],
      [b, 26],
    ]);
    await add('甲的国产剧', [[a, 26]]);
    await handle.db.insert(watchHistory).values({
      userKey: 'owner',
      videoId: vid['只有甲的漫剧']!,
      epKey: 'n1',
      epLabel: '第1集',
      positionSec: 10,
      durationSec: 100,
    });
    owner = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } })).cookie!;
  });

  it('分类列表带已采集条数', async () => {
    const list = (await call('GET', `/api/admin/sources/${a}/categories`, { cookie: owner })).body;
    const byType = Object.fromEntries(
      list.map((c: { remoteTypeId: number; collected: number }) => [c.remoteTypeId, c.collected]),
    );
    expect(byType).toEqual({ 26: 1, 42: 2 });
  });

  it('还绑定着分类的、不存在的分类不能移除', async () => {
    const bound = await call('POST', `/api/admin/sources/${a}/categories/purge`, {
      cookie: owner,
      body: { remoteTypeIds: [26] },
    });
    expect(bound.status).toBe(400);
    expect(bound.body.error).toContain('不采集');
    expect(
      (await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [99] } }))
        .status,
    ).toBe(400);
    expect(
      (await call('POST', `/api/admin/sources/${a}/categories/purge`, { cookie: owner, body: { remoteTypeIds: [] } }))
        .status,
    ).toBe(400);
  });

  it('只来自这个分类的影片整部删除，其他源也有的只去掉这个源', async () => {
    const r = await call('POST', `/api/admin/sources/${a}/categories/purge`, {
      cookie: owner,
      body: { remoteTypeIds: [42] },
    });
    expect(r.body).toEqual({ entries: 2, videosDeleted: 1, videosKept: 1 });

    const left = await handle.db.select({ id: videos.id }).from(videos);
    const ids = new Set(left.map((v) => v.id));
    expect(ids.has(vid['只有甲的漫剧']!)).toBe(false);
    expect(ids.has(vid['甲乙都有']!)).toBe(true);
    expect(ids.has(vid['甲的国产剧']!)).toBe(true);
    // 留下的影片只剩源乙的条目；观看记录、线路、剧集随外键删除
    const kept = await handle.db.select().from(videoSources).where(eq(videoSources.videoId, vid['甲乙都有']!));
    expect(kept.map((k) => k.sourceId)).toEqual([b]);
    expect(
      await handle.db.select().from(watchHistory).where(eq(watchHistory.videoId, vid['只有甲的漫剧']!)),
    ).toHaveLength(0);
    expect(await handle.db.select().from(playLines)).toHaveLength(2);

    const list = (await call('GET', `/api/admin/sources/${a}/categories`, { cookie: owner })).body;
    expect(list.find((c: { remoteTypeId: number }) => c.remoteTypeId === 42).collected).toBe(0);
  });
});

describe('合并了多个版本的影片：线路展示名', () => {
  it('同一个源的国语、泰语两个条目按版本区分，详情和播放候选一致', async () => {
    const [tv] = await handle.db.select().from(categories).where(eq(categories.slug, 'tv'));
    const src = (
      await handle.db
        .insert(sources)
        .values({ name: '源丙', apiUrl: 'http://c.invalid/api' })
        .returning({ id: sources.id })
    )[0]!.id;
    const [v] = await handle.db
      .insert(videos)
      .values({ title: '多版本剧', titleNorm: '多版本剧', categoryId: tv!.id })
      .returning({ id: videos.id });
    for (const [rid, title] of [
      ['1', '多版本剧国语'],
      ['2', '多版本剧泰语'],
    ] as const) {
      const [vs] = await handle.db
        .insert(videoSources)
        .values({ videoId: v!.id, sourceId: src, remoteVodId: rid, remoteTitle: title })
        .returning({ id: videoSources.id });
      const [line] = await handle.db
        .insert(playLines)
        .values({ videoSourceId: vs!.id, name: 'cm3u8' })
        .returning({ id: playLines.id });
      await handle.db
        .insert(episodes)
        .values({ lineId: line!.id, sort: 0, epNo: 1, label: '第1集', url: `http://x.invalid/${rid}.m3u8` });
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
