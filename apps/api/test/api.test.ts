import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';
import { adPlaylist, cmsHandler } from './fixtures/cms.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

const MASTER = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=200000', 'low.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720', 'hd/index.m3u8'].join('\n');

/** 假 fetch：a.test / b.test 两个模拟资源站；a.test/hls/ 下是插了广告的 m3u8 */
const handlers = { 'a.test': cmsHandler('a', { hlsBaseUrl: 'http://a.test' }), 'b.test': cmsHandler('b', { brokenBaseUrl: 'http://b.test' }) };
const fakeFetch = async (input: string) => {
  const url = new URL(input);
  if (url.host === 'm.test') return new Response(url.pathname === '/master.m3u8' ? MASTER : adPlaylist());
  if (url.pathname.startsWith('/hls/')) return new Response(adPlaylist());
  if (url.pathname.startsWith('/broken/')) return new Response('gone', { status: 404 });
  const h = handlers[url.host as keyof typeof handlers];
  if (!h) return new Response('not found', { status: 404 });
  return new Response(JSON.stringify(h(url)), { headers: { 'content-type': 'application/json' } });
};

let handle: DbHandle;
let app: FastifyInstance;
let collector: Collector;

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  collector = new Collector(handle.db, quiet, fakeFetch);
  app = await buildApp({ db: handle.db, collector, sitePassword: '', cookieSecret: 'x'.repeat(32), cookieSecure: false, hlsFetch: fakeFetch });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

const json = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) => {
  const res = await app.inject({ method, url, payload: payload as never });
  return { status: res.statusCode, body: res.json() };
};

describe('采集与合并', () => {
  let a: number;
  let b: number;

  it('创建采集源并测试连接', async () => {
    a = (await json('POST', '/api/admin/sources', { name: '源A', apiUrl: 'http://a.test/api.php/provide/vod', weight: 100, requestIntervalMs: 0 })).body.id;
    b = (await json('POST', '/api/admin/sources', { name: '源B', apiUrl: 'http://b.test/api.php/provide/vod', weight: 50, requestIntervalMs: 0 })).body.id;
    const test = await json('POST', `/api/admin/sources/${a}/test`);
    expect(test.body).toMatchObject({ ok: true, categories: 7 });
    expect(test.body.sample[0]).toMatchObject({ lines: 2, hlsLines: 1 });
  });

  it('部分更新只改传入的字段', async () => {
    const extra = (await json('POST', '/api/admin/sources', { name: '临时', apiUrl: 'http://c.test/api.php/provide/vod', weight: 7, requestIntervalMs: 0 })).body.id;
    expect((await json('PATCH', `/api/admin/sources/${extra}`, { enabled: false })).status).toBe(200);
    const list = (await json('GET', '/api/admin/sources')).body as { id: number; weight: number; enabled: boolean; requestIntervalMs: number }[];
    expect(list.find((s) => s.id === extra)).toMatchObject({ weight: 7, enabled: false, requestIntervalMs: 0 });
    await app.inject({ method: 'DELETE', url: `/api/admin/sources/${extra}` });
  });

  it('拒绝非法的源地址', async () => {
    const res = await json('POST', '/api/admin/sources', { name: 'x', apiUrl: 'ftp://a.test/' });
    expect(res.status).toBe(400);
  });

  it('全量采集：自动猜测分类绑定，屏蔽伦理分类，丢弃非 m3u8 线路', async () => {
    const run = await collector.run(a, 'full');
    expect(run).toMatchObject({ status: 'ok', added: 17, skipped: 1, pages: 3 });

    const cats = (await json('GET', `/api/admin/sources/${a}/categories`)).body as { remoteName: string; categoryId: number | null }[];
    const byName = Object.fromEntries(cats.map((c) => [c.remoteName, c.categoryId]));
    expect(byName['国产剧']).not.toBeNull();
    expect(byName['伦理片']).toBeNull();
  });

  it('第二个源的同名影片合并到已有影片（含版本后缀）', async () => {
    const run = await collector.run(b, 'full');
    expect(run).toMatchObject({ status: 'ok', added: 0, updated: 8 });

    const search = (await json('GET', '/api/search?q=雾港来信')).body;
    expect(search.total).toBe(1);
    const detail = (await json('GET', `/api/videos/${search.items[0].id}`)).body;
    expect(detail.video.title).toBe('雾港来信');
    expect(detail.video.latestEp).toBe(10);
    expect(detail.lines.map((l: { sourceName: string; name: string }) => `${l.sourceName}/${l.name}`)).toEqual(['源A/am3u8', '源B/bm3u8']);
  });

  it('采集源列表的统计数字正确', async () => {
    const list = (await json('GET', '/api/admin/sources')).body as { id: number; videoCount: number; categoriesTotal: number; categoriesMapped: number }[];
    expect(list.find((s) => s.id === a)).toMatchObject({ videoCount: 17, categoriesTotal: 7, categoriesMapped: 6 });
    expect(list.find((s) => s.id === b)).toMatchObject({ videoCount: 8, categoriesTotal: 7 });
  });

  it('再次增量采集时未变化的条目不会重写', async () => {
    const run = await collector.run(a, 'incremental', { hours: 24 });
    expect(run.status).toBe('ok');
    expect(run.added + run.updated).toBe(0);
    expect(run.unchanged).toBeGreaterThan(0);
  });

  it('采集中的源不能重复启动', async () => {
    const first = collector.start(a, 'incremental');
    await expect(collector.start(a, 'incremental')).rejects.toThrow('正在采集');
    await first;
    while (collector.isRunning(a)) await new Promise((r) => setTimeout(r, 20));
  });
});

describe('前台接口', () => {
  it('分类列表与筛选', async () => {
    const tv = (await json('GET', '/api/videos?category=tv&pageSize=5')).body;
    expect(tv.total).toBe(12);
    expect(tv.items).toHaveLength(5);
    const finished = (await json('GET', '/api/videos?category=tv&status=finished')).body;
    expect(finished.items.every((v: { isFinished: boolean }) => v.isFinished)).toBe(true);
    const filters = (await json('GET', '/api/filters?category=tv')).body;
    expect(filters.years).toEqual([2026, 2025, 2024]);
  });

  it('拼音首字母与全拼搜索', async () => {
    expect((await json('GET', '/api/search?q=wglx')).body.items[0].title).toBe('雾港来信');
    expect((await json('GET', '/api/search?q=changye')).body.items[0].title).toBe('长夜灯塔');
    expect((await json('GET', '/api/search?q=演员甲')).body.total).toBe(12);
  });

  it('播放候选按源权重排序，并能定位上下集', async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id;
    const play = (await json('GET', `/api/play/${id}?ep=n2`)).body;
    expect(play.candidates.map((c: { sourceName: string }) => c.sourceName)).toEqual(['源A', '源B']);
    expect(play.prev).toEqual({ key: 'n1', label: '第01集' });
    expect(play.next).toEqual({ key: 'n3', label: '第03集' });
  });

  it('只有源A有的第10集只返回源A一个候选', async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id;
    const play = (await json('GET', `/api/play/${id}?ep=n10`)).body;
    expect(play.candidates).toHaveLength(1);
    expect(play.next).toBeNull();
  });

  it('观看记录：保存后用于续播与首页继续观看', async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id;
    const detail = (await json('GET', `/api/videos/${id}`)).body;
    const lineB = detail.lines[1].id;
    const saved = await json('PUT', '/api/history', { videoId: id, epKey: 'n3', epLabel: '第03集', lineId: lineB, positionSec: 600, durationSec: 2700 });
    expect(saved.status).toBe(200);

    const play = (await json('GET', `/api/play/${id}`)).body;
    expect(play.episode.key).toBe('n3');
    expect(play.resumeSec).toBe(600);
    expect(play.candidates[0].lineId).toBe(lineB); // 上次的线路优先

    const home = (await json('GET', '/api/home')).body;
    expect(home.continueWatching[0].video.title).toBe('雾港来信');
    expect(home.latest.map((l: { category: { slug: string } }) => l.category.slug)).toEqual(['tv', 'movie', 'variety', 'anime']);
  });

  it('电影（无集号）用顺序作为选集键', async () => {
    const id = (await json('GET', '/api/search?q=南方以南')).body.items[0].id;
    const detail = (await json('GET', `/api/videos/${id}`)).body;
    expect(detail.lines[0].episodes).toEqual([{ key: 's0', label: '正片' }]);
  });
});

describe('去广告代理', () => {
  type Cand = { sourceName: string; url: string; rawUrl: string; adFiltered: boolean; episodeId: number };
  const videoId = async () => (await json('GET', '/api/search?q=雾港来信')).body.items[0].id as number;
  const candidates = async () => (await json('GET', `/api/play/${await videoId()}?ep=n1`)).body.candidates as Cand[];
  const pick = async () => {
    const list = await candidates();
    return [list.find((c) => c.sourceName === '源A'), list.find((c) => c.sourceName === '源B')];
  };
  const sourceId = async (name: string) =>
    ((await json('GET', '/api/admin/sources')).body as { id: number; name: string }[]).find((s) => s.name === name)!.id;

  it('播放候选走代理地址，并保留原始地址', async () => {
    const [a, b] = await pick();
    expect(a!.url).toMatch(/^\/api\/hls\/ep\/\d+\/index\.m3u8$/);
    expect(a!.rawUrl).toMatch(/^http:\/\/a\.test\/hls\//);
    expect(a!.adFiltered).toBe(true);
    expect(b!.rawUrl).toMatch(/\/broken\//);
  });

  it('代理返回去掉广告后的 m3u8，并在响应头里报告去除数量', async () => {
    const [a] = await pick();
    const res = await app.inject({ method: 'GET', url: a!.url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(res.headers['x-vodhub-ads']).toBe('removed=2; seconds=20.62');
    expect(res.body).not.toContain('pts_shift');
    expect(res.body.match(/\.ts$/gm)).toHaveLength(64);
    expect(res.body).toContain('#EXT-X-ENDLIST');
  });

  it('noad=1 返回原样的列表', async () => {
    const [a] = await pick();
    const res = await app.inject({ method: 'GET', url: `${a!.url}?noad=1` });
    expect(res.headers['x-vodhub-ads']).toBeUndefined();
    expect(res.body.match(/pts_shift/g)).toHaveLength(5);
  });

  it('关闭全局开关或某个源的开关后，候选直接用原始地址', async () => {
    await json('PUT', '/api/admin/ads/settings', { enabled: false });
    for (const c of await candidates()) expect(c).toMatchObject({ url: c.rawUrl, adFiltered: false });
    await json('PUT', '/api/admin/ads/settings', { enabled: true });

    const a = await sourceId('源A');
    await json('PATCH', `/api/admin/sources/${a}`, { adFilter: false });
    const list = await candidates();
    expect(list.find((c) => c.sourceName === '源A')).toMatchObject({ adFiltered: false });
    expect(list.find((c) => c.sourceName === '源B')).toMatchObject({ adFiltered: true });
    await json('PATCH', `/api/admin/sources/${a}`, { adFilter: true });
  });

  it('嵌套列表的签名不对时拒绝', async () => {
    const [a] = await pick();
    const u = Buffer.from('http://evil.test/x.m3u8').toString('base64url');
    const res = await app.inject({ method: 'GET', url: `/api/hls/sub.m3u8?e=${a!.episodeId}&u=${u}&s=AAAAAAAAAAAAAAAAAAAAAA` });
    expect(res.statusCode).toBe(403);
  });

  it('调试器：master 列表自动选最高码率，逐行标出被删的分片', async () => {
    const res = await json('POST', '/api/admin/ads/debug', { url: 'http://m.test/master.m3u8' });
    expect(res.status).toBe(200);
    expect(res.body.mediaUrl).toBe('http://m.test/hd/index.m3u8');
    expect(res.body.note).toContain('1280x720');
    expect(res.body.report.removedGroups).toBe(2);
    const removed = (res.body.lines as { text: string; removed: boolean }[]).filter((l) => l.removed);
    expect(removed.some((l) => l.text.includes('pts_shift'))).toBe(true);
    expect(removed.every((l) => !l.text.includes('x36xhzz'))).toBe(true);
  });

  it('自定义规则：校验正则、增删改，并统计命中次数', async () => {
    const bad = await json('POST', '/api/admin/ads/rules', { name: '坏规则', kind: 'regex', pattern: '([' });
    expect(bad).toMatchObject({ status: 400, body: { error: '正则表达式无效' } });

    const created = await json('POST', '/api/admin/ads/rules', { name: '测试广告域', kind: 'path', pattern: '/pts_shift/', points: 100 });
    expect(created.status).toBe(201);
    const ruleId = created.body.id as number;
    expect((await json('PATCH', `/api/admin/ads/rules/${ruleId}`, { enabled: false })).status).toBe(200);

    const overview = (await json('GET', '/api/admin/ads')).body;
    expect(overview.settings).toMatchObject({ enabled: true, threshold: 60 });
    expect(overview.builtin.map((r: { id: string }) => r.id)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
    expect(overview.builtin.find((r: { id: string }) => r.id === 'R1').hits7d).toBeGreaterThan(0);
    expect(overview.rules.find((r: { id: number }) => r.id === ruleId)).toMatchObject({ enabled: false, kind: 'path', sourceId: null });

    expect((await app.inject({ method: 'DELETE', url: `/api/admin/ads/rules/${ruleId}` })).statusCode).toBe(200);
    expect((await json('GET', '/api/admin/ads')).body.rules).toHaveLength(0);
  });
});

describe('片头片尾与影片管理', () => {
  it('跳过片头片尾的设置随播放信息返回', async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id;
    expect((await json('GET', `/api/play/${id}`)).body.skip).toEqual({ introSec: null, outroSec: null });
    expect((await json('PUT', `/api/videos/${id}/prefs`, { introSec: 85, outroSec: 120 })).status).toBe(200);
    expect((await json('GET', `/api/play/${id}`)).body.skip).toEqual({ introSec: 85, outroSec: 120 });
    expect((await json('PUT', `/api/videos/${id}/prefs`, { introSec: -1, outroSec: null })).status).toBe(400);
  });

  it('拆分后变成两部影片，再合并回来', async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id as number;
    const detail = (await json('GET', `/api/admin/videos/${id}`)).body;
    expect(detail.sources).toHaveLength(2);
    const fromB = detail.sources.find((s: { sourceName: string }) => s.sourceName === '源B');

    const split = await json('POST', `/api/admin/video-sources/${fromB.id}/split`);
    expect(split.status).toBe(200);
    const newId = split.body.videoId as number;
    expect((await json('GET', '/api/search?q=雾港来信')).body.total).toBe(2);
    expect((await json('GET', `/api/admin/videos/${newId}`)).body.video.latestEp).toBe(9);
    // 只剩一个片源时不能再拆
    const lone = (await json('GET', `/api/admin/videos/${newId}`)).body.sources[0].id;
    expect((await json('POST', `/api/admin/video-sources/${lone}/split`)).status).toBe(400);

    // 再采集一次，拆出来的片源不会被自动并回去
    await collector.run((await json('GET', '/api/admin/sources')).body.find((s: { name: string }) => s.name === '源B').id, 'full');
    expect((await json('GET', '/api/search?q=雾港来信')).body.total).toBe(2);

    expect((await json('POST', `/api/admin/videos/${id}/merge`, { fromId: newId })).status).toBe(200);
    expect((await json('GET', '/api/search?q=雾港来信')).body.total).toBe(1);
    const merged = (await json('GET', `/api/admin/videos/${id}`)).body;
    expect(merged.sources).toHaveLength(2);
    expect(merged.video.latestEp).toBe(10);
    expect((await json('GET', `/api/admin/videos/${newId}`)).status).toBe(404);
    expect((await json('POST', `/api/admin/videos/${id}/merge`, { fromId: id })).status).toBe(400);
  });

  it('后台影片搜索支持 ID 和片名', async () => {
    const byTitle = (await json('GET', '/api/admin/videos?q=半山')).body;
    expect(byTitle.items[0]).toMatchObject({ title: '半山听雨', sourceCount: 1 });
    const byId = (await json('GET', `/api/admin/videos?q=${byTitle.items[0].id}`)).body;
    expect(byId.items).toHaveLength(1);
  });
});

describe('鉴权', () => {
  it('设置了站点密码时需要登录', async () => {
    const locked = await buildApp({ db: handle.db, collector, sitePassword: 'secret-pass', cookieSecret: 'y'.repeat(32), cookieSecure: false });
    try {
      expect((await locked.inject({ method: 'GET', url: '/api/home' })).statusCode).toBe(401);
      expect((await locked.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'wrong' } })).statusCode).toBe(401);
      const ok = await locked.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'secret-pass' } });
      expect(ok.statusCode).toBe(200);
      const cookie = ok.cookies.find((c) => c.name === 'vh_session')!;
      const home = await locked.inject({ method: 'GET', url: '/api/home', cookies: { vh_session: cookie.value } });
      expect(home.statusCode).toBe(200);
    } finally {
      await locked.close();
    }
  });
});
