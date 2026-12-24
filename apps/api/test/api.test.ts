import { createECDH, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';
import { computeScore, cooldownMin } from '../src/health/service.ts';
import { adPlaylist, buildSource, cmsHandler } from './fixtures/cms.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=200000',
  'low.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720',
  'hd/index.m3u8',
].join('\n');

/** 假 fetch：a.test / b.test 两个模拟资源站；a.test/hls/ 下是插了广告的 m3u8；b2.test 是 b 的备用域名 */
/** 源A的影片列表，追剧测试里改它模拟资源站更新 */
const aVods = buildSource('a');
const handlers: Record<string, (url: URL) => unknown> = {
  'a.test': cmsHandler('a', { hlsBaseUrl: 'http://a.test', vods: aVods }),
  'b.test': cmsHandler('b', { brokenBaseUrl: 'http://b.test' }),
};
handlers['b2.test'] = handlers['b.test']!;
/** 模拟宕机的域名 */
const down = new Set<string>();
/** 测试时钟偏移（快进熔断冷却） */
let clockOffset = 0;
/** 推送渠道收到的请求（hook.test / bark.test / push.test / api.telegram.org） */
const sent: { host: string; path: string; method: string; body: string }[] = [];
/** 模拟 Telegram 用户发给 Bot 的 /start 消息 */
let tgStartText: string | null = null;
let pushStatus = 201;
const fakeFetch = async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  if (down.has(url.host)) return new Response('bad gateway', { status: 502 });
  if (['hook.test', 'bark.test', 'push.test', 'fail.test', 'api.telegram.org'].includes(url.host)) {
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({ host: url.host, path: url.pathname + url.search, method: init?.method ?? 'GET', body });
    if (url.host === 'fail.test') return new Response('boom', { status: 500 });
    if (url.host === 'push.test') return new Response('', { status: pushStatus });
    if (url.host === 'api.telegram.org') {
      const method = url.pathname.split('/').pop();
      if (method === 'getMe') return Response.json({ ok: true, result: { id: 1, username: 'vodhub_bot' } });
      if (method === 'getUpdates') {
        const result = tgStartText
          ? [{ update_id: 7, message: { text: tgStartText, chat: { id: 4242, username: 'tester' } } }]
          : [];
        return Response.json({ ok: true, result });
      }
      return Response.json({ ok: true, result: {} });
    }
    return Response.json({ code: 200, message: 'success' });
  }
  if (url.pathname.endsWith('.ts')) return new Response(new Uint8Array(600 * 1024));
  if (url.host === 'm.test') return new Response(url.pathname === '/master.m3u8' ? MASTER : adPlaylist());
  if (url.pathname.startsWith('/hls/')) return new Response(adPlaylist());
  if (url.pathname.startsWith('/broken/')) return new Response('gone', { status: 404 });
  const h = handlers[url.host];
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
  app = await buildApp({
    db: handle.db,
    collector,
    sitePassword: '',
    cookieSecret: 'x'.repeat(32),
    cookieSecure: false,
    hlsFetch: fakeFetch,
    now: () => Date.now() + clockOffset,
  });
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
    a = (
      await json('POST', '/api/admin/sources', {
        name: '源A',
        apiUrl: 'http://a.test/api.php/provide/vod',
        weight: 100,
        requestIntervalMs: 0,
      })
    ).body.id;
    b = (
      await json('POST', '/api/admin/sources', {
        name: '源B',
        apiUrl: 'http://b.test/api.php/provide/vod',
        weight: 50,
        requestIntervalMs: 0,
      })
    ).body.id;
    const test = await json('POST', `/api/admin/sources/${a}/test`);
    expect(test.body).toMatchObject({ ok: true, categories: 7 });
    expect(test.body.sample[0]).toMatchObject({ lines: 2, hlsLines: 1 });
  });

  it('部分更新只改传入的字段', async () => {
    const extra = (
      await json('POST', '/api/admin/sources', {
        name: '临时',
        apiUrl: 'http://c.test/api.php/provide/vod',
        weight: 7,
        requestIntervalMs: 0,
      })
    ).body.id;
    expect((await json('PATCH', `/api/admin/sources/${extra}`, { enabled: false })).status).toBe(200);
    const list = (await json('GET', '/api/admin/sources')).body as {
      id: number;
      weight: number;
      enabled: boolean;
      requestIntervalMs: number;
    }[];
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

    const cats = (await json('GET', `/api/admin/sources/${a}/categories`)).body as {
      remoteName: string;
      categoryId: number | null;
    }[];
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
    expect(detail.lines.map((l: { sourceName: string; name: string }) => `${l.sourceName}/${l.name}`)).toEqual([
      '源A/am3u8',
      '源B/bm3u8',
    ]);
  });

  it('采集源列表的统计数字正确', async () => {
    const list = (await json('GET', '/api/admin/sources')).body as {
      id: number;
      videoCount: number;
      categoriesTotal: number;
      categoriesMapped: number;
    }[];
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

  it('拼音首字母、全拼、演员与导演搜索', async () => {
    expect((await json('GET', '/api/search?q=wglx')).body.items[0].title).toBe('雾港来信');
    expect((await json('GET', '/api/search?q=changye')).body.items[0].title).toBe('长夜灯塔');
    expect((await json('GET', '/api/search?q=演员甲')).body.total).toBe(12);
    expect((await json('GET', `/api/search?q=${encodeURIComponent('[导演]')}`)).body.total).toBeGreaterThan(0);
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
    const saved = await json('PUT', '/api/history', {
      videoId: id,
      epKey: 'n3',
      epLabel: '第03集',
      lineId: lineB,
      positionSec: 600,
      durationSec: 2700,
    });
    expect(saved.status).toBe(200);

    const play = (await json('GET', `/api/play/${id}`)).body;
    expect(play.episode.key).toBe('n3');
    expect(play.resumeSec).toBe(600);
    expect(play.candidates[0].lineId).toBe(lineB); // 上次的线路优先

    const home = (await json('GET', '/api/home')).body;
    expect(home.continueWatching[0].video.title).toBe('雾港来信');
    // 第 3 集看到 600/2700 秒，没看完：进“接着看”，按钮是继续这一集
    expect(home.upNext[0]).toMatchObject({
      following: false,
      cta: { label: '继续 第03集', epKey: 'n3' },
      history: { positionSec: 600 },
    });
    expect(home.latest.every((l: { todayCount: number }) => typeof l.todayCount === 'number')).toBe(true);
    expect(home.latest.map((l: { category: { slug: string } }) => l.category.slug)).toEqual([
      'tv',
      'movie',
      'variety',
      'anime',
      'documentary',
    ]);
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
    const res = await app.inject({
      method: 'GET',
      url: `/api/hls/sub.m3u8?e=${a!.episodeId}&u=${u}&s=AAAAAAAAAAAAAAAAAAAAAA`,
    });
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

    const created = await json('POST', '/api/admin/ads/rules', {
      name: '测试广告域',
      kind: 'path',
      pattern: '/pts_shift/',
      points: 100,
    });
    expect(created.status).toBe(201);
    const ruleId = created.body.id as number;
    expect((await json('PATCH', `/api/admin/ads/rules/${ruleId}`, { enabled: false })).status).toBe(200);

    const overview = (await json('GET', '/api/admin/ads')).body;
    expect(overview.settings).toMatchObject({ enabled: true, threshold: 60 });
    expect(overview.builtin.map((r: { id: string }) => r.id)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6']);
    expect(overview.builtin.find((r: { id: string }) => r.id === 'R1').hits7d).toBeGreaterThan(0);
    expect(overview.rules.find((r: { id: number }) => r.id === ruleId)).toMatchObject({
      enabled: false,
      kind: 'path',
      sourceId: null,
    });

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
    await collector.run(
      (await json('GET', '/api/admin/sources')).body.find((s: { name: string }) => s.name === '源B').id,
      'full',
    );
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

describe('健康检测与熔断', () => {
  type Src = {
    id: number;
    name: string;
    backupUrls: string[];
    health: {
      status: string;
      score: number | null;
      breaker: string;
      consecutiveFails: number;
      openCount: number;
      openUntil: string | null;
    };
  };
  const sourceByName = async (name: string) =>
    ((await json('GET', '/api/admin/sources')).body as Src[]).find((s) => s.name === name)!;
  const playFog = async () => {
    const id = (await json('GET', '/api/search?q=雾港来信')).body.items[0].id;
    return (await json('GET', `/api/play/${id}?ep=n1`)).body.candidates as {
      lineId: number;
      sourceName: string;
      health: string;
      demoted: boolean;
    }[];
  };

  it('健康分公式与冷却时长', () => {
    expect([1, 2, 3, 4, 6, 7, 10].map(cooldownMin)).toEqual([10, 20, 40, 80, 320, 360, 360]);
    const now = Date.now();
    const perfect = computeScore({
      checks: [
        { ok: true, layer: 'api', latencyMs: 200, speedKBps: null },
        { ok: true, layer: 'play', latencyMs: 300, speedKBps: 4096 },
      ],
      latestDataAt: new Date(now - 3600_000),
      userOk: 5,
      userFail: 0,
      now,
    });
    expect(perfect?.score).toBe(100);
    expect(computeScore({ checks: [], latestDataAt: null, userOk: 0, userFail: 0, now })).toBeNull();
    // 只有一次失败的接口检测：可用率 0、响应 0、无播放样本给 0.6 速度分、新鲜度未知 0.5
    expect(
      computeScore({
        checks: [{ ok: false, layer: 'api', latencyMs: null, speedKBps: null }],
        latestDataAt: null,
        userOk: 0,
        userFail: 0,
        now,
      })?.score,
    ).toBe(30);
  });

  it('立即探测：接口层 + 播放层，计算健康分', async () => {
    const a = await sourceByName('源A');
    const res = await json('POST', `/api/admin/sources/${a.id}/probe`);
    expect(res.status).toBe(200);
    expect(res.body.api).toMatchObject({ layer: 'api', ok: true });
    expect(res.body.api.detail).toMatch(/^200 \d+ms list=6/);
    expect(res.body.play).toHaveLength(3);
    expect(res.body.play.every((p: { ok: boolean; speedKBps: number }) => p.ok && p.speedKBps > 300)).toBe(true);
    expect(res.body.health).toMatchObject({ status: 'healthy', breaker: 'closed' });
    expect(res.body.health.score).toBeGreaterThanOrEqual(80);
    expect(res.body.health.latestDataAt).toBeTruthy();
  });

  it('播放层：m3u8 打不开记为失败，健康分下降', async () => {
    const b = await sourceByName('源B');
    const res = await json('POST', `/api/admin/sources/${b.id}/probe`);
    expect(res.body.api.ok).toBe(true);
    expect(res.body.play.length).toBeGreaterThan(0);
    expect(res.body.play.every((p: { ok: boolean; detail: string }) => !p.ok && p.detail.includes('m3u8 404'))).toBe(
      true,
    );
    const detail = (await json('GET', `/api/admin/sources/${b.id}/health`)).body;
    expect(detail.layers.play).toMatchObject({ ok: 0, avgSpeedKBps: null });
    expect(detail.health.score).toBeLessThan(70);
    expect(detail.health.breaker).toBe('closed'); // 播放层失败不触发熔断
  });

  it('用户层：同一线路 10 分钟内失败 3 次就排到后面', async () => {
    const before = await playFog();
    const lineA = before.find((c) => c.sourceName === '源A')!.lineId;
    expect((await json('POST', '/api/play/report', { lineId: 999999, kind: 'fail' })).body.ok).toBe(false);
    for (let i = 0; i < 3; i++)
      expect((await json('POST', '/api/play/report', { lineId: lineA, kind: 'fail', reason: 'test' })).body.ok).toBe(
        true,
      );
    const after = await playFog();
    expect(after.at(-1)).toMatchObject({ sourceName: '源A', demoted: true });
    expect(after[0]).toMatchObject({ sourceName: '源B', demoted: false });
    // 10 分钟后恢复
    clockOffset += 11 * 60_000;
    expect((await playFog()).find((c) => c.sourceName === '源A')!.demoted).toBe(false);
  });

  it('熔断：连续 5 次失败打开，冷却中跳过定时检测和采集，半开探测失败冷却翻倍，成功后恢复', async () => {
    const b = await sourceByName('源B');
    down.add('b.test');
    try {
      for (let i = 0; i < 4; i++) await json('POST', `/api/admin/sources/${b.id}/probe`);
      expect((await sourceByName('源B')).health).toMatchObject({ breaker: 'closed', consecutiveFails: 4 });
      const fifth = await json('POST', `/api/admin/sources/${b.id}/probe`);
      expect(fifth.body.api).toMatchObject({ ok: false, detail: expect.stringContaining('502') });
      expect(fifth.body.play).toEqual([]);
      let h = (await sourceByName('源B')).health;
      expect(h).toMatchObject({ breaker: 'open', status: 'down', openCount: 1 });
      expect(Math.round((Date.parse(h.openUntil!) - (Date.now() + clockOffset)) / 60_000)).toBe(10);

      // 熔断中：播放排最后、仪表盘有待处理、定时检测和采集都跳过
      expect((await playFog()).at(-1)).toMatchObject({ sourceName: '源B', health: 'down' });
      const dash = (await json('GET', '/api/admin/dashboard')).body;
      expect(dash.kpis).toMatchObject({ sourcesTotal: 2, sourcesOpen: 1, sourcesUsable: 1 });
      expect(
        dash.todos.some((t: { kind: string; text: string }) => t.kind === 'breaker' && t.text.includes('源B')),
      ).toBe(true);
      expect(dash.uptime).toHaveLength(2);
      expect(dash.uptime[0].cells).toHaveLength(24);
      expect(dash.tasks.map((t: { name: string }) => t.name)).toEqual([
        'collect',
        'health-api',
        'health-play',
        'cleanup',
        'follow',
        'push',
        'tmdb',
        'merge-scan',
      ]);
      expect(dash.schedulerOn).toBe(false);
      await app.tasks.runNow('health-api');
      expect(app.tasks.get('health-api')!.lastResult).toContain('跳过 1');
      await app.tasks.runNow('collect');
      expect(app.tasks.get('collect')!.lastResult).toContain('跳过 1');

      // 冷却结束 → 半开，探测失败 → 再次熔断，冷却 20 分钟
      clockOffset += 11 * 60_000;
      expect((await sourceByName('源B')).health.breaker).toBe('half_open');
      await json('POST', `/api/admin/sources/${b.id}/probe`);
      h = (await sourceByName('源B')).health;
      expect(h).toMatchObject({ breaker: 'open', openCount: 2 });
      expect(Math.round((Date.parse(h.openUntil!) - (Date.now() + clockOffset)) / 60_000)).toBe(20);

      // 冷却结束，定时检测作为半开探测，成功后恢复
      clockOffset += 21 * 60_000;
      down.delete('b.test');
      const res = await json('POST', '/api/admin/tasks/health-api/run', { wait: true });
      expect(res.body.lastResult).toContain('检测 2 个源');
      expect((await sourceByName('源B')).health).toMatchObject({
        breaker: 'closed',
        consecutiveFails: 0,
        openCount: 0,
      });
      const log = (await json('GET', `/api/admin/sources/${b.id}/health`)).body.log as {
        layer: string;
        ok: boolean;
        detail: string;
      }[];
      const events = log.filter((l) => l.layer === 'breaker').map((l) => l.detail);
      expect(events[0]).toContain('熔断已解除');
      expect(events[1]).toContain('半开探测失败');
      expect(events[2]).toContain('连续 5 次失败');
    } finally {
      down.delete('b.test');
    }
  });

  it('主地址不通时用备用地址', async () => {
    const b = await sourceByName('源B');
    expect((await json('PATCH', `/api/admin/sources/${b.id}`, { backupUrls: ['ftp://x'] })).status).toBe(400);
    await json('PATCH', `/api/admin/sources/${b.id}`, { backupUrls: ['http://b2.test/api.php/provide/vod'] });
    expect((await sourceByName('源B')).backupUrls).toEqual(['http://b2.test/api.php/provide/vod']);
    down.add('b.test');
    try {
      const res = await json('POST', `/api/admin/sources/${b.id}/probe`, { play: false });
      expect(res.body.api).toMatchObject({ ok: true, detail: expect.stringContaining('备用地址 b2.test') });
      const run = await collector.run(b.id, 'incremental', { hours: 24 });
      expect(run.status).toBe('ok');
    } finally {
      down.delete('b.test');
      await json('PATCH', `/api/admin/sources/${b.id}`, { backupUrls: [] });
    }
  });

  it('手动恢复关闭熔断器', async () => {
    const b = await sourceByName('源B');
    down.add('b.test');
    try {
      for (let i = 0; i < 5; i++) await json('POST', `/api/admin/sources/${b.id}/probe`, { play: false });
      expect((await sourceByName('源B')).health.breaker).toBe('open');
      const res = await json('POST', `/api/admin/sources/${b.id}/reset`);
      expect(res.body).toMatchObject({ breaker: 'closed', consecutiveFails: 0 });
    } finally {
      down.delete('b.test');
    }
  });
});

describe('追剧与通知', () => {
  const vod = aVods.find((v) => v.name === '雾港来信')!;
  const vod2 = aVods.find((v) => v.name === '长夜灯塔')!;
  let videoId: number;
  let videoId2: number;
  let stamp = 0;
  /** 资源站上把某部剧更新到第 n 集（同时更新 vod_time，否则采集会当作没变） */
  const bump = (v: typeof vod, eps: number, remarks = `更新至第${eps}集`) => {
    v.eps = eps;
    v.remarks = remarks;
    v.time = `2026-11-22 10:${String(++stamp).padStart(2, '0')}:00`;
    // 采集写入的 updatedAt 用真实时间，时钟偏移归零才能测防抖
    clockOffset = 0;
  };
  const nowMs = () => Date.now() + clockOffset;
  const hhmm = (ms: number) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  /** 追剧专项采集 + 比对（等同 follow 任务） */
  const cycle = async () => {
    await app.follow.refresh();
    return app.follow.check();
  };
  const inbox = async () =>
    (await json('GET', '/api/notifications')).body as {
      items: { id: number; kind: string; title: string; href: string; push: string; deliveredVia: string[] }[];
      unread: number;
    };
  const hooks = () =>
    sent
      .filter((s) => s.host === 'hook.test')
      .map((s) => JSON.parse(s.body) as { title: string; content: string; url: string | null });

  beforeAll(async () => {
    // 前面的熔断测试可能留下状态，这里先恢复
    for (const s of (await json('GET', '/api/admin/sources')).body as { id: number }[])
      await json('POST', `/api/admin/sources/${s.id}/reset`);
    down.clear();
    // 采集写入的 updatedAt 用真实时间，防抖判断要和它对齐
    clockOffset = 0;
    const find = async (q: string) =>
      (await json('GET', `/api/search?q=${encodeURIComponent(q)}`)).body.items[0].id as number;
    videoId = await find('雾港来信');
    videoId2 = await find('长夜灯塔');
  });

  it('追剧以当前集数为基线，详情页返回追剧状态', async () => {
    expect((await json('PUT', `/api/follows/${videoId}`, {})).body).toEqual({ notify: true });
    expect((await json('GET', `/api/videos/${videoId}`)).body.follow).toEqual({ notify: true });
    expect((await json('GET', `/api/videos/${videoId2}`)).body.follow).toBeNull();
    const following = (await json('GET', '/api/following')).body;
    expect(following.items[0]).toMatchObject({ video: { id: videoId }, notify: true, freshEps: 0 });
    // 没有新集：比对不提醒
    expect((await app.follow.check()).episodes).toBe(0);
  });

  it('添加 Webhook / Bark 渠道，校验地址', async () => {
    expect((await json('POST', '/api/push/channels', { kind: 'webhook', url: 'ftp://x' })).status).toBe(400);
    expect((await json('POST', '/api/push/channels', { kind: 'webhook', url: 'http://hook.test/send' })).status).toBe(
      201,
    );
    const bark = await json('POST', '/api/push/channels', {
      kind: 'bark',
      url: 'http://bark.test/SECRETKEY',
      name: '我的手机',
    });
    expect(bark.body).toMatchObject({ kind: 'bark', name: '我的手机', summary: 'bark.test/••••', enabled: true });
    // 加密存储：数据库里看不到地址
    const raw = await handle.db.execute('select config_enc from push_channels' as never);
    expect(JSON.stringify(raw)).not.toContain('SECRETKEY');
  });

  it('新集：防抖 10 分钟，确认可播放后合并提醒并推送', async () => {
    bump(vod, vod.eps + 2);
    const latest = vod.eps;
    let r = await cycle();
    expect(r.episodes).toBe(0); // 刚更新，还在防抖窗口
    expect((await json('GET', `/api/videos/${videoId}`)).body.video.latestEp).toBe(latest);

    clockOffset += 11 * 60_000;
    r = await app.follow.check();
    expect(r.episodes).toBe(1);
    const n = (await inbox()).items[0]!;
    expect(n).toMatchObject({
      kind: 'episode',
      title: `《雾港来信》一次更新 2 集，至第 ${latest} 集`,
      href: `/play/${videoId}?ep=n${latest - 1}`,
      push: 'sent',
    });
    expect(n.deliveredVia.sort()).toEqual(['Bark', 'Webhook']);
    expect(hooks().at(-1)).toMatchObject({ title: n.title, url: null });
    const bark = sent.filter((s) => s.host === 'bark.test').at(-1)!;
    expect(bark.path).toBe('/SECRETKEY');
    expect(JSON.parse(bark.body)).toMatchObject({ title: n.title, group: 'VodHub' });

    // 已提醒过的集数不会重复提醒
    expect((await app.follow.check()).episodes).toBe(0);
    // 追剧列表：有新集，追剧以后新出的 2 集标成“新”
    const followItem = async () =>
      (await json('GET', '/api/following')).body.items.find((i: { video: { id: number } }) => i.video.id === videoId);
    const item = await followItem();
    expect(item.group).toBe('new');
    expect(item.freshEps).toBe(2);
    // 看过以后“新”标记清掉，没看完的集还在
    await json('PUT', '/api/history', {
      videoId,
      epKey: 'n1',
      epLabel: '第01集',
      lineId: null,
      positionSec: 60,
      durationSec: 2700,
    });
    const seen = await followItem();
    expect(seen).toMatchObject({ group: 'new', freshEps: 0 });
    expect(seen.newEps).toBeGreaterThan(0);
  });

  it('关闭这部剧的提醒后静默跳过', async () => {
    expect((await json('PUT', `/api/follows/${videoId}`, { notify: false })).body).toEqual({ notify: false });
    bump(vod, vod.eps + 1);
    await cycle();
    clockOffset += 11 * 60_000;
    expect((await app.follow.check()).episodes).toBe(0);
    await json('PUT', `/api/follows/${videoId}`, { notify: true });
    // 重新打开后不会补发关闭期间的集
    expect((await app.follow.check()).episodes).toBe(0);
  });

  it('免打扰时段暂存，结束后多条合并成一条推送', async () => {
    await json('PUT', `/api/follows/${videoId2}`, {});
    const t = nowMs();
    await json('PUT', '/api/push/prefs', {
      quietEnabled: true,
      quietStart: hhmm(t - 3600_000),
      quietEnd: hhmm(t + 3 * 3600_000),
    });
    const before = hooks().length;
    bump(vod, vod.eps + 1);
    bump(vod2, vod2.eps + 1);
    await cycle();
    clockOffset += 11 * 60_000;
    expect((await app.follow.check()).episodes).toBe(2);
    const pending = (await inbox()).items.filter((i) => i.push === 'pending');
    expect(pending).toHaveLength(2);
    expect(hooks()).toHaveLength(before);
    expect(await app.notify.flush()).toBe(0);

    // 关闭免打扰：积压的两条合并推送
    await json('PUT', '/api/push/prefs', { quietEnabled: false });
    expect(hooks()).toHaveLength(before + 1);
    expect(hooks().at(-1)!.title).toBe('VodHub · 2 条新消息');
    expect(hooks().at(-1)!.content).toContain('《长夜灯塔》');
    expect((await inbox()).items.filter((i) => i.push === 'pending')).toHaveLength(0);
  });

  it('每日汇总：到汇总时间才推送', async () => {
    bump(vod, vod.eps + 1);
    await json('PUT', '/api/push/prefs', { mode: 'digest', digestTime: hhmm(nowMs() + 3600_000) });
    const before = hooks().length;
    await cycle();
    clockOffset += 11 * 60_000;
    expect((await app.follow.check()).episodes).toBe(1);
    expect(await app.notify.flush()).toBe(0);
    expect(hooks()).toHaveLength(before);

    clockOffset += 60 * 60_000;
    expect(await app.notify.flush()).toBe(1);
    expect(hooks().at(-1)!.title).toContain('《雾港来信》更新至第');
    await json('PUT', '/api/push/prefs', { mode: 'realtime' });
  });

  it('完结提醒', async () => {
    bump(vod, vod.eps, `全${vod.eps}集`);
    expect((await cycle()).finished).toBe(0); // 同样等防抖
    clockOffset += 11 * 60_000;
    expect((await app.follow.check()).finished).toBe(1);
    expect((await inbox()).items.find((i) => i.kind === 'finished')).toMatchObject({
      kind: 'finished',
      title: `《雾港来信》已完结，共 ${vod.eps} 集`,
      body: '已完结，可以一口气看完了',
    } as never);
    expect((await app.follow.check()).finished).toBe(0);
  });

  it('预约追剧：关键词收录后提醒并自动追剧', async () => {
    expect((await json('POST', '/api/following/keywords', { keyword: '雾港' })).status).toBe(400); // 已经收录
    const kws = (await json('POST', '/api/following/keywords', { keyword: '星河彼岸' })).body;
    expect(kws[0]).toMatchObject({ keyword: '星河彼岸', matched: null });

    aVods.push({
      id: 1900,
      name: '星河彼岸',
      typeId: 13,
      year: 2026,
      area: '内地',
      eps: 3,
      remarks: '更新至第3集',
      time: '2026-11-22 12:00:00',
    });
    const src = ((await json('GET', '/api/admin/sources')).body as { id: number; name: string }[]).find(
      (s) => s.name === '源A',
    )!;
    await collector.run(src.id, 'incremental');
    const r = await app.follow.check();
    expect(r.online).toBe(1);
    const n = (await inbox()).items.find((i) => i.kind === 'online');
    expect(n).toMatchObject({ kind: 'online', title: '《星河彼岸》已上线' });
    const following = (await json('GET', '/api/following')).body;
    expect(following.keywords[0].matched).toMatchObject({ title: '星河彼岸' });
    expect(following.items.some((i: { video: { title: string } }) => i.video.title === '星河彼岸')).toBe(true);
  });

  it('线路异常提醒：首次熔断和恢复时通知（默认关闭）', async () => {
    const src = ((await json('GET', '/api/admin/sources')).body as { id: number; name: string }[]).find(
      (s) => s.name === '源B',
    )!;
    const count = async () => (await inbox()).items.filter((i) => i.kind === 'line').length;
    for (let i = 0; i < 5; i++) await app.health.recordOutcome(src.id, false, 'HTTP 502');
    expect(await count()).toBe(0);
    await app.health.recordOutcome(src.id, true);

    await json('PUT', '/api/push/prefs', { lineAlert: true });
    for (let i = 0; i < 5; i++) await app.health.recordOutcome(src.id, false, 'HTTP 502');
    expect((await inbox()).items.find((i) => i.kind === 'line')).toMatchObject({ title: '线路异常：源B 已熔断' });
    await app.health.recordOutcome(src.id, false, 'HTTP 502'); // 再次熔断不重复提醒
    expect(await count()).toBe(1);
    await app.health.recordOutcome(src.id, true);
    expect((await inbox()).items.some((i) => i.title === '线路恢复：源B')).toBe(true);
    await json('PUT', '/api/push/prefs', { lineAlert: false });
  });

  it('Telegram：配置 Bot、绑定、发送测试', async () => {
    expect((await json('POST', '/api/push/telegram/bind')).status).toBe(400); // 还没配置 Bot
    expect((await json('PUT', '/api/admin/push/telegram', { token: 'bad' })).status).toBe(400);
    const cfg = await json('PUT', '/api/admin/push/telegram', { token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ' });
    expect(cfg.body).toEqual({ configured: true, botUsername: 'vodhub_bot' });

    const bind = (await json('POST', '/api/push/telegram/bind')).body;
    expect(bind.link).toBe(`https://t.me/vodhub_bot?start=${bind.code}`);
    expect((await json('POST', '/api/push/telegram/bind/finish')).status).toBe(400); // 还没收到消息
    tgStartText = `/start ${bind.code}`;
    const ch = await json('POST', '/api/push/telegram/bind/finish');
    expect(ch.body).toMatchObject({ kind: 'telegram', summary: '@tester' });

    const test = await json('POST', `/api/push/channels/${ch.body.id}/test`);
    expect(test.body).toEqual({ ok: true, error: null });
    const msg = sent.filter((s) => s.path.endsWith('/sendMessage')).at(-1)!;
    expect(msg.path).toBe('/bot123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ/sendMessage');
    expect(JSON.parse(msg.body)).toMatchObject({ chat_id: '4242', parse_mode: 'HTML' });
    await app.inject({ method: 'DELETE', url: `/api/push/channels/${ch.body.id}` });
  });

  it('发送测试失败时记录错误；浏览器推送订阅失效后自动删除', async () => {
    const bad = (await json('POST', '/api/push/channels', { kind: 'webhook', url: 'http://fail.test/x' })).body;
    const r = await json('POST', `/api/push/channels/${bad.id}/test`);
    expect(r.body.ok).toBe(false);
    expect(r.body.error).toContain('500');
    await app.inject({ method: 'DELETE', url: `/api/push/channels/${bad.id}` });

    const setup = (await json('GET', '/api/push/setup')).body;
    expect(setup.webpush.publicKey).toMatch(/^[\w-]{80,}$/);
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const subscription = {
      endpoint: 'https://push.test/sub/1',
      keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') },
    };
    const wp = (await json('POST', '/api/push/webpush', { subscription, name: '这台电脑' })).body;
    expect(wp).toMatchObject({ kind: 'webpush', name: '这台电脑' });
    expect((await json('POST', `/api/push/channels/${wp.id}/test`)).body.ok).toBe(true);
    const req = sent.filter((s) => s.host === 'push.test').at(-1)!;
    expect(req.method).toBe('POST');

    pushStatus = 410;
    expect((await json('POST', `/api/push/channels/${wp.id}/test`)).body.ok).toBe(false);
    expect(
      ((await json('GET', '/api/push/setup')).body.channels as { kind: string }[]).some((c) => c.kind === 'webpush'),
    ).toBe(false);
  });

  it('站内信：未读数与全部已读', async () => {
    const box = await inbox();
    expect(box.unread).toBeGreaterThan(0);
    expect((await json('POST', '/api/notifications/read', { ids: [box.items[0]!.id] })).body.unread).toBe(
      box.unread - 1,
    );
    await json('POST', '/api/notifications/read-all');
    expect((await json('GET', '/api/notifications/unread')).body.unread).toBe(0);
  });

  it('首页“追剧有更新”，取消追剧', async () => {
    const home = (await json('GET', '/api/home')).body;
    expect(home.followUpdates.map((i: { video: { id: number } }) => i.video.id)).toContain(videoId2);
    // 追剧有新集的也在“接着看”里，同一部剧只出现一次
    const up = home.upNext as { video: { id: number }; following: boolean }[];
    expect(up.filter((i) => i.video.id === videoId2)).toMatchObject([{ following: true }]);
    expect(new Set(up.map((i) => i.video.id)).size).toBe(up.length);
    await app.inject({ method: 'DELETE', url: `/api/follows/${videoId2}` });
    expect((await json('GET', `/api/videos/${videoId2}`)).body.follow).toBeNull();
  });
});

describe('鉴权', () => {
  it('设置了站点密码时需要登录', async () => {
    const locked = await buildApp({
      db: handle.db,
      collector,
      sitePassword: 'secret-pass',
      cookieSecret: 'y'.repeat(32),
      cookieSecure: false,
    });
    try {
      expect((await locked.inject({ method: 'GET', url: '/api/home' })).statusCode).toBe(401);
      expect(
        (await locked.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'wrong' } })).statusCode,
      ).toBe(401);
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
