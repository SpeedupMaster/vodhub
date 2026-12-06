import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adSegmentKey, analyzeAds, baseTitle, parsePlaylist, seasonOf, titleSimilarity, normalizeTitle, type MediaPlaylist } from '@vodhub/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FingerprintService } from '../src/ads/fingerprints.ts';
import { titlePinyin } from '../src/collector/collector.ts';
import { buildApp } from '../src/app.ts';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { categories, episodeUpdates, mergeCandidates, sources, videoSources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { isPrivateAddress } from '../src/meta/images.ts';
import { scorePair } from '../src/services/merges.ts';
import { SettingsService } from '../src/services/settings.ts';
import { adPlaylist } from './fixtures/cms.ts';

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex',
);

let clockOffset = 0;
const now = () => Date.now() + clockOffset;
const DAY = 86400_000;
const ymd = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 图片请求记录 */
const imgHits: string[] = [];
const imgFetch = async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  imgHits.push(url.href);
  if (url.host === 'img.test' && url.pathname === '/redirect.png') return new Response(null, { status: 302, headers: { location: 'http://inner.test/x.png' } });
  if (url.host === 'img.test' && url.pathname.endsWith('.png')) {
    // 防盗链：没带源的 Referer 就 403
    if (new Headers(init?.headers).get('referer') !== 'http://s1.test/') return new Response('forbidden', { status: 403 });
    return new Response(PNG, { headers: { 'content-type': 'application/octet-stream' } });
  }
  if (url.host === 'image.tmdb.org') return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  if (url.host === 'html.test') return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
  return new Response('not found', { status: 404 });
};
const lookup = async (host: string) => [{ address: host === 'inner.test' ? '192.168.1.10' : '93.184.216.34' }];

/** 假 TMDB：key 为 good 才通过 */
const futureDate = ymd(Date.now() + 3 * DAY);
const tmdbCalls: string[] = [];
const tmdbFetch = async (input: string) => {
  const url = new URL(input);
  tmdbCalls.push(url.pathname + url.search);
  if (url.searchParams.get('api_key') !== 'good') return new Response('{}', { status: 401 });
  const p = url.pathname.replace(/^\/3/, '');
  if (p === '/configuration') return Response.json({ images: {} });
  if (p === '/search/tv') {
    const q = url.searchParams.get('query');
    if (q === '长河') return Response.json({ results: [{ id: 501, name: '长河', first_air_date: '2026-10-01' }, { id: 502, name: '长河往事', first_air_date: '2010-01-01' }] });
    return Response.json({ results: [] });
  }
  if (p === '/tv/501')
    return Response.json({
      name: '长河',
      poster_path: '/show.jpg',
      backdrop_path: '/bd.jpg',
      vote_average: 8.24,
      vote_count: 120,
      overview: '一条河的故事',
      seasons: [{ season_number: 1, air_date: '2026-10-01' }],
      credits: { cast: [{ name: '演员甲' }, { name: '演员乙' }] },
    });
  if (p === '/tv/501/season/1')
    return Response.json({
      poster_path: '/s1.jpg',
      overview: '',
      episodes: [
        { episode_number: 1, air_date: '2026-10-01' },
        { episode_number: 2, air_date: '2026-10-08' },
        { episode_number: 3, air_date: futureDate },
      ],
    });
  return new Response('{}', { status: 404 });
};

let handle: DbHandle;
let app: FastifyInstance;
let imgDir: string;
let backupDir: string;
let sourceId: number;
let source2Id: number;
let tvId: number;

const json = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, payload: payload as never });
  return { status: res.statusCode, body: res.body ? res.json() : null };
};

async function addVideo(v: Partial<typeof videos.$inferInsert> & { title: string }, src = sourceId) {
  const [row] = await handle.db
    .insert(videos)
    .values({ titleNorm: normalizeTitle(v.title), titlePinyin: titlePinyin(v.title).full, categoryId: tvId, ...v })
    .returning({ id: videos.id });
  await handle.db.insert(videoSources).values({ videoId: row!.id, sourceId: src, remoteVodId: `r${row!.id}`, remoteTitle: v.title });
  return row!.id;
}

beforeAll(async () => {
  imgDir = mkdtempSync(join(tmpdir(), 'vodhub-img-'));
  backupDir = mkdtempSync(join(tmpdir(), 'vodhub-bak-'));
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  const [s1] = await handle.db
    .insert(sources)
    .values({ name: '源一', apiUrl: 'http://s1.test/api.php', headers: { referer: 'http://s1.test/' } })
    .returning({ id: sources.id });
  const [s2] = await handle.db.insert(sources).values({ name: '源二', apiUrl: 'http://s2.test/api.php' }).returning({ id: sources.id });
  sourceId = s1!.id;
  source2Id = s2!.id;
  const [tv] = await handle.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
  tvId = tv!.id;
  app = await buildApp({
    db: handle.db,
    sitePassword: '',
    cookieSecret: 'x'.repeat(32),
    cookieSecure: false,
    now,
    tmdbFetch,
    tmdbDelayMs: 0,
    images: { dir: imgDir, maxMb: 16, enabled: true, fetch: imgFetch, lookup },
    backup: { driver: handle, dir: backupDir, keep: 2, hour: 0 },
  });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
  rmSync(imgDir, { recursive: true, force: true });
  rmSync(backupDir, { recursive: true, force: true });
});

describe('片名工具', () => {
  it('编辑距离相似度、季数、去季名', () => {
    expect(titleSimilarity('空城纪事', '空城记事')).toBeGreaterThanOrEqual(0.75);
    expect(titleSimilarity('长河', '大海')).toBeLessThan(0.5);
    expect(seasonOf(normalizeTitle('庆余年第二季'))).toBe(2);
    expect(seasonOf(normalizeTitle('庆余年2'))).toBe(2);
    expect(seasonOf(normalizeTitle('庆余年'))).toBeNull();
    expect(baseTitle('庆余年 第二季 国语版')).toBe('庆余年');
  });

  it('合并评分：豆瓣 ID 不同 / 季数不同直接排除', () => {
    const base = { id: 1, title: '长河', titleNorm: '长河', titlePinyin: 'changhe', year: 2026, categoryId: 1, director: null, actors: '张三', doubanId: null };
    expect(scorePair({ ...base, id: 2, doubanId: '1234567' }, { ...base, doubanId: '7654321' })).toBeNull();
    expect(scorePair({ ...base, id: 2, title: '长河第2季', titleNorm: normalizeTitle('长河第2季') }, { ...base, title: '长河第3季', titleNorm: normalizeTitle('长河第3季') })).toBeNull();
    expect(scorePair({ ...base, id: 2, doubanId: '1234567' }, { ...base, title: '别的名字', doubanId: '1234567' })!.score).toBe(1);
    expect(scorePair({ ...base, id: 2 }, base)!.score).toBeGreaterThan(0.9);
  });

  it('图片代理拒绝内网地址', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1', '100.64.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe('R6 广告指纹库', () => {
  const playlist = () => parsePlaylist(adPlaylist(), 'https://test-streams.mux.dev/x36xhzz/index.m3u8') as MediaPlaylist;

  it('分析时命中指纹的段被去掉', () => {
    const adKey = adSegmentKey('https://test-streams.mux.dev/pts_shift/media-utfyj9x5i_0.ts');
    expect(adKey).toBe('test-streams.mux.dev/pts_shift/media-utfyj9x5i_0.ts');
    const report = analyzeAds(playlist(), { threshold: 1000, fingerprint: (k) => k === adKey });
    const hit = report.groups.filter((g) => g.hits.some((h) => h.rule === 'R6'));
    expect(hit.length).toBeGreaterThan(0);
    expect(hit.every((g) => g.removed.length > 0)).toBe(true);
    // 关闭指纹、阈值很高时不去广告
    expect(analyzeAds(playlist(), { threshold: 1000 }).removedGroups).toBe(0);
  });

  it('同一分片出现在 5 部影片后自动认定，可排除、手动加入、调阈值', async () => {
    const settings = new SettingsService(handle.db);
    const fp = new FingerprintService(handle.db, settings, now);
    const p = playlist();
    const report = analyzeAds(p, {});
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(await addVideo({ title: `指纹测试${i}` }));
    for (const id of ids.slice(0, 4)) await fp.record(id, p, report);
    // 同一部影片重复播放不重复计数
    await fp.record(ids[0]!, p, report);
    expect((await fp.counts()).auto).toBe(0);
    await fp.record(ids[4]!, p, report);
    const counts = await fp.counts();
    expect(counts.auto).toBeGreaterThan(0);
    // 正片分片不会进入指纹库
    expect((await fp.activeKeys()).has('test-streams.mux.dev/x36xhzz/url_0/url_462/193039199_mp4_h264_aac_hd_7.ts')).toBe(false);

    const list = (await json('GET', '/api/admin/ads/fingerprints?status=active')).body;
    expect(list.items.length).toBe(counts.auto);
    expect(list.items[0]).toMatchObject({ status: 'auto', videoCount: 5 });
    const key = list.items[0].key as string;

    expect((await json('PATCH', '/api/admin/ads/fingerprints', { key, status: 'ignored' })).status).toBe(200);
    expect((await json('GET', '/api/admin/ads/fingerprints?status=ignored')).body.items.map((i: { key: string }) => i.key)).toEqual([key]);
    expect((await json('PATCH', '/api/admin/ads/fingerprints', { key, status: 'candidate' })).status).toBe(200);
    expect((await json('GET', `/api/admin/ads/fingerprints?q=${encodeURIComponent(key)}`)).body.items[0].status).toBe('auto');

    // 阈值调到 6：自动认定的退回候选；手动加入的不受影响
    expect((await json('POST', '/api/admin/ads/fingerprints', { urls: ['https://ad.test/x/1.ts?t=1', 'https://ad.test/x/1.ts?t=2', 'not-a-url'] })).body.added).toBe(1);
    expect((await json('PUT', '/api/admin/ads/settings', { fingerprintMinVideos: 6 })).status).toBe(200);
    const after = (await json('GET', '/api/admin/ads')).body;
    expect(after.settings.fingerprintMinVideos).toBe(6);
    expect(after.fingerprints.active).toBe(1);
    expect(after.builtin.map((r: { id: string }) => r.id)).toContain('R6');
    expect((await json('PUT', '/api/admin/ads/settings', { fingerprintMinVideos: 1 })).status).toBe(400);
    expect((await json('PUT', '/api/admin/ads/settings', { fingerprintMinVideos: 5 })).status).toBe(200);
    expect((await json('GET', '/api/admin/ads')).body.fingerprints.active).toBe(counts.auto + 1);

    expect((await json('DELETE', `/api/admin/ads/fingerprints?key=${encodeURIComponent('ad.test/x/1.ts')}`)).status).toBe(200);
    expect((await json('PATCH', '/api/admin/ads/fingerprints', { key: 'ad.test/x/1.ts', status: 'manual' })).status).toBe(400);
  });
});

describe('待确认合并', () => {
  it('扫描出相似片名 / 豆瓣 ID 相同的影片，可合并或驳回', async () => {
    const a = await addVideo({ title: '空城纪事', year: 2025, actors: '张三,李四' });
    const b = await addVideo({ title: '空城记事', year: 2025, actors: '张三' }, source2Id);
    const c = await addVideo({ title: '雾港', year: 2024, doubanId: '3561234' });
    const d = await addVideo({ title: '雾中港口', year: 2024, doubanId: '3561234' }, source2Id);
    // 同一个源里的两个条目不提示
    await addVideo({ title: '空城记事 ', year: 2025, actors: '张三' });

    const scan = (await json('POST', '/api/admin/merges/scan')).body;
    expect(scan.found).toBeGreaterThanOrEqual(2);
    const list = (await json('GET', '/api/admin/merges')).body;
    const pair = list.items.find((i: { video: { id: number }; target: { id: number } }) => i.video.id === b && i.target.id === a);
    expect(pair).toBeTruthy();
    expect(pair.target.sources).toEqual(['源一']);
    expect(pair.reasons.join()).toContain('年份一致');
    const db = list.items.find((i: { video: { id: number } }) => i.video.id === d);
    expect(db).toMatchObject({ score: 1, target: { id: c } });

    // 再扫一次不会重复入队
    expect((await json('POST', '/api/admin/merges/scan')).body.found).toBe(0);

    expect((await json('POST', `/api/admin/merges/${pair.id}`, { action: 'merge' })).body).toMatchObject({ ok: true, videoId: a });
    expect(await handle.db.select().from(videos).where(eq(videos.id, b))).toHaveLength(0);
    expect((await json('POST', `/api/admin/merges/${pair.id}`, { action: 'merge' })).status).toBe(400);

    expect((await json('POST', `/api/admin/merges/${db.id}`, { action: 'reject' })).status).toBe(200);
    const [rej] = await handle.db.select().from(mergeCandidates).where(eq(mergeCandidates.id, db.id));
    expect(rej!.status).toBe('rejected');

    const dash = (await json('GET', '/api/admin/dashboard')).body;
    const pending = (await json('GET', '/api/admin/merges')).body.pending;
    expect(dash.todos.some((t: { kind: string }) => t.kind === 'merge')).toBe(pending > 0);
  });
});

describe('TMDB 与图片代理', () => {
  it('密钥校验、自动匹配、补全评分 / 简介 / 播出日', async () => {
    expect((await json('PUT', '/api/admin/tmdb', { key: 'bad', apiBase: 'http://tmdb.test/3' })).status).toBe(502);
    const ok = await json('PUT', '/api/admin/tmdb', { key: 'good', apiBase: 'http://tmdb.test/3' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ configured: true, apiBase: 'http://tmdb.test/3' });
    expect(JSON.stringify(ok.body)).not.toContain('keyEnc');

    // 只保留这一部待匹配，加快测试
    await handle.db.update(videos).set({ tmdbStatus: 'none' });
    const id = await addVideo({ title: '长河', year: 2026, latestEp: 2, poster: null });
    const run = (await json('POST', '/api/admin/tasks/tmdb/run', { wait: true })).body;
    expect(run.lastError).toBeNull();
    expect(run.lastResult).toContain('匹配 1');
    // 带年份搜索
    expect(tmdbCalls.some((c) => c.includes('/search/tv') && c.includes('first_air_date_year=2026'))).toBe(true);

    const detail = (await json('GET', `/api/videos/${id}`)).body.video;
    expect(detail.rating).toBe(8.2);
    expect(detail.description).toBe('一条河的故事');
    expect(detail.actors).toBe('演员甲 / 演员乙');
    expect(detail.backdrop).toMatch(new RegExp(`^/api/img/backdrop/${id}\\?v=[0-9a-f]{8}$`));
    expect(detail.poster).toMatch(new RegExp(`^/api/img/poster/${id}\\?v=[0-9a-f]{8}$`));
    expect(detail.nextAir).toEqual({ date: futureDate, ep: 3 });

    const admin = (await json('GET', `/api/admin/videos/${id}`)).body;
    expect(admin.tmdb).toMatchObject({ status: 'matched', id: 501, type: 'tv', season: 1, title: '长河' });

    // 手动标记为没有对应条目，再重新匹配
    expect((await json('POST', `/api/admin/videos/${id}/tmdb`, { action: 'none' })).body.tmdb.status).toBe('none');
    expect((await json('GET', `/api/videos/${id}`)).body.video.rating).toBeNull();
    expect((await json('POST', `/api/admin/videos/${id}/tmdb`, { action: 'rematch' })).body.tmdb.status).toBe('matched');
    expect((await json('POST', `/api/admin/videos/${id}/tmdb`, { action: 'manual', tmdbId: 999, type: 'tv' })).status).toBe(400);

    const sys = (await json('GET', '/api/admin/system')).body;
    expect(sys.tmdb.counts.matched).toBeGreaterThanOrEqual(1);
  });

  it('海报代理：带源请求头拉取、磁盘缓存、ETag、回退 TMDB 海报、拒绝内网', async () => {
    const id = await addVideo({ title: '海报测试', poster: 'http://img.test/a.png' });
    const card = (await json('GET', '/api/search?q=海报测试')).body.items[0];
    expect(card.poster).toMatch(/^\/api\/img\/poster\/\d+\?v=/);

    const first = await app.inject({ method: 'GET', url: card.poster });
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toMatch(/^image\/(png|webp)$/);
    expect(first.headers['cache-control']).toContain('max-age=2592000');
    const n = imgHits.length;
    const second = await app.inject({ method: 'GET', url: `/api/img/poster/${id}?w=300` });
    expect(second.statusCode).toBe(200);
    const again = await app.inject({ method: 'GET', url: `/api/img/poster/${id}?w=300`, headers: { 'if-none-match': second.headers.etag as string } });
    expect(again.statusCode).toBe(304);
    // w=300 是另一个尺寸，只多拉一次
    expect(imgHits.length).toBe(n + 1);

    // 原图失效 → 用 TMDB 海报（默认宽度 600 拉取高清 w780，w=300 拉取 w500）
    const fallback = await addVideo({ title: '回退测试', poster: 'http://img.test/missing.jpg', tmdbPoster: '/p.jpg', backdrop: '/bd-hd.jpg' });
    expect((await app.inject({ method: 'GET', url: `/api/img/poster/${fallback}` })).statusCode).toBe(200);
    expect(imgHits.at(-1)).toBe('https://image.tmdb.org/t/p/w780/p.jpg');
    expect((await app.inject({ method: 'GET', url: `/api/img/poster/${fallback}?w=300` })).statusCode).toBe(200);
    expect(imgHits.at(-1)).toBe('https://image.tmdb.org/t/p/w500/p.jpg');
    // 横幅默认高分拉取 TMDB original（避免 1280 拉伸发糊），小宽 w=780 仍用 w1280
    expect((await app.inject({ method: 'GET', url: `/api/img/backdrop/${fallback}` })).statusCode).toBe(200);
    expect(imgHits.at(-1)).toBe('https://image.tmdb.org/t/p/original/bd-hd.jpg');
    expect((await app.inject({ method: 'GET', url: `/api/img/backdrop/${fallback}?w=780` })).statusCode).toBe(200);
    expect(imgHits.at(-1)).toBe('https://image.tmdb.org/t/p/w1280/bd-hd.jpg');

    // 重定向到内网、返回的不是图片 → 404
    const inner = await addVideo({ title: '内网测试', poster: 'http://img.test/redirect.png' });
    expect((await app.inject({ method: 'GET', url: `/api/img/poster/${inner}` })).statusCode).toBe(404);
    expect(imgHits).not.toContain('http://inner.test/x.png');
    const html = await addVideo({ title: '网页测试', poster: 'http://html.test/a.png' });
    expect((await app.inject({ method: 'GET', url: `/api/img/poster/${html}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/img/backdrop/${html}` })).statusCode).toBe(404);

    const sys = (await json('GET', '/api/admin/system')).body;
    expect(sys.images.files).toBeGreaterThanOrEqual(3);
    expect((await json('DELETE', '/api/admin/images/cache')).body.removed).toBe(sys.images.files);
  });
});

describe('更新日历', () => {
  it('已更新、TMDB 播出日、按规律推测', async () => {
    const t = now();
    const weekly = await addVideo({ title: '周更剧', latestEp: 6 });
    const tmdbShow = (await handle.db.select({ id: videos.id }).from(videos).where(eq(videos.title, '长河')))[0]!.id;
    await handle.db.insert(episodeUpdates).values([
      { videoId: weekly, fromEp: 4, toEp: 5, at: new Date(t - 7 * DAY) },
      { videoId: weekly, fromEp: 3, toEp: 4, at: new Date(t - 14 * DAY) },
      { videoId: weekly, fromEp: 5, toEp: 6, at: new Date(t - 60_000) },
    ]);
    expect((await json('GET', '/api/calendar')).body.days.every((d: { entries: unknown[] }) => d.entries.length === 0)).toBe(true);
    await json('PUT', `/api/follows/${weekly}`);
    await json('PUT', `/api/follows/${tmdbShow}`);

    const week = (await json('GET', '/api/calendar')).body;
    expect(week.days).toHaveLength(7);
    const today = week.days.find((d: { today: boolean }) => d.today);
    expect(today.entries.find((e: { video: { id: number } }) => e.video.id === weekly)).toMatchObject({ kind: 'updated', ep: 6, following: true });

    // 下周同一天：按规律推测
    const next = (await json('GET', '/api/calendar?offset=1')).body;
    const sameDay = next.days.find((d: { weekday: number }) => d.weekday === today.weekday);
    expect(sameDay.entries.find((e: { video: { id: number } }) => e.video.id === weekly)).toMatchObject({ kind: 'expected' });

    // TMDB 排期：3 天后第 3 集
    const weeks = [week, next];
    const aired = weeks.flatMap((w) => w.days).find((d: { date: string }) => d.date === futureDate);
    expect(aired.entries.find((e: { video: { id: number } }) => e.video.id === tmdbShow)).toMatchObject({ kind: 'aired', ep: 3 });

    const all = (await json('GET', '/api/calendar?scope=all&offset=-1')).body;
    expect(all.scope).toBe('all');
    expect(all.days.flatMap((d: { entries: unknown[] }) => d.entries).length).toBeGreaterThan(0);
    expect((await json('GET', '/api/calendar?offset=9')).status).toBe(400);
  });
});

describe('备份与系统告警', () => {
  it('立即备份、保留份数、下载、删除、文件名校验', async () => {
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      clockOffset = i * 2000;
      const r = await json('POST', '/api/admin/backups');
      expect(r.status).toBe(201);
      expect(r.body.name).toMatch(/^vodhub-\d{8}-\d{6}\.tar\.gz$/);
      expect(r.body.size).toBeGreaterThan(1000);
      names.push(r.body.name);
    }
    clockOffset = 0;
    const sys = (await json('GET', '/api/admin/system')).body;
    expect(sys.backups).toMatchObject({ keep: 2, available: true });
    expect(sys.backups.files.map((f: { name: string }) => f.name)).toEqual([names[2], names[1]]);

    const dl = await app.inject({ method: 'GET', url: `/api/admin/backups/${names[2]}` });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toContain(names[2]);
    expect(dl.rawPayload.subarray(0, 2).toString('hex')).toBe('1f8b');
    expect((await app.inject({ method: 'GET', url: `/api/admin/backups/${encodeURIComponent('../secret.tar.gz')}` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/admin/backups/${names[0]}` })).statusCode).toBe(400);
    expect((await json('DELETE', `/api/admin/backups/${names[1]}`)).status).toBe(200);
    expect((await json('GET', '/api/admin/system')).body.backups.files).toHaveLength(1);

    // 今天已经备份过，定时任务跳过
    const task = (await json('POST', '/api/admin/tasks/backup/run', { wait: true })).body;
    expect(task.lastResult).toContain('今天已备份');
  });

  it('任务第一次失败和恢复时发系统通知；数据库健康检查', async () => {
    let fail = true;
    app.tasks.register({
      name: 'flaky',
      label: '测试任务',
      intervalMin: 60,
      firstDelayMs: 0,
      async run() {
        if (fail) throw new Error('磁盘满了');
        return 'ok';
      },
    });
    await app.tasks.runNow('flaky');
    await app.tasks.runNow('flaky');
    await new Promise((r) => setTimeout(r, 50));
    const list = () => json('GET', '/api/notifications').then((r) => r.body.items.filter((n: { kind: string }) => n.kind === 'system'));
    const alerts = await list();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ title: '后台任务失败：测试任务', body: '磁盘满了' });
    expect((await json('GET', '/api/admin/dashboard')).body.todos.some((t: { kind: string; text: string }) => t.kind === 'task' && t.text.includes('测试任务'))).toBe(true);

    fail = false;
    await app.tasks.runNow('flaky');
    await new Promise((r) => setTimeout(r, 50));
    expect((await list())[0].title).toBe('后台任务恢复：测试任务');

    // 关掉系统告警后不再收到
    await json('PUT', '/api/push/prefs', { systemAlert: false });
    fail = true;
    await app.tasks.runNow('flaky');
    await new Promise((r) => setTimeout(r, 50));
    expect(await list()).toHaveLength(2);

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.json()).toEqual({ ok: true });
    expect((await handle.db.execute(sql`select 1 as x`)) != null).toBe(true);
  });
});
