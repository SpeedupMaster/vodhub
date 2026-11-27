import { normalizeTitle } from '@vodhub/shared';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { titlePinyin } from '../src/collector/collector.ts';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';
import { categories, episodes, playLines, sources, subscriptions, videoSources, videos } from '../src/db/schema.ts';

describe('Phase 3 模块化路由与全局串联', () => {
  let handle: DbHandle;
  let tvId: number;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const [tv] = await handle.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
    tvId = tv!.id;
  });

  afterAll(async () => {
    await handle?.close();
  });

  it('POST/PATCH /api/admin/ads/rules 拦截 ReDoS 危险正则并返回 400 中文原因', async () => {
    const app = await buildApp({
      db: handle.db,
      sitePassword: '',
      cookieSecret: 'a'.repeat(32),
      cookieSecure: false,
    });
    try {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/rules',
        payload: { name: '恶意正则', kind: 'regex', pattern: '(a+)+$' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json<{ error: string }>().error).toContain('回溯安全风险');

      const syntaxErr = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/rules',
        payload: { name: '语法错误', kind: 'regex', pattern: '[unclosed' },
      });
      expect(syntaxErr.statusCode).toBe(400);
      expect(syntaxErr.json<{ error: string }>().error).toBe('正则表达式无效');

      const ok = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/rules',
        payload: { name: '安全正则', kind: 'regex', pattern: '^/ads/[0-9]+\\.ts$' },
      });
      expect(ok.statusCode).toBe(201);
      const { id: ruleId } = ok.json<{ id: number }>();

      const patchBad = await app.inject({
        method: 'PATCH',
        url: `/api/admin/ads/rules/${ruleId}`,
        payload: { kind: 'regex', pattern: '([a-z]+)*$' },
      });
      expect(patchBad.statusCode).toBe(400);
      expect(patchBad.json<{ error: string }>().error).toContain('回溯安全风险');

      // 回归：PATCH 仅传 pattern（省略 kind）时仍需结合存量 kind='regex' 校验
      const patchPatternOnlyBad = await app.inject({
        method: 'PATCH',
        url: `/api/admin/ads/rules/${ruleId}`,
        payload: { pattern: '(a+)+$' },
      });
      expect(patchPatternOnlyBad.statusCode).toBe(400);
      expect(patchPatternOnlyBad.json<{ error: string }>().error).toContain('回溯安全风险');

      const patchPatternOnlySyntax = await app.inject({
        method: 'PATCH',
        url: `/api/admin/ads/rules/${ruleId}`,
        payload: { pattern: '[unclosed' },
      });
      expect(patchPatternOnlySyntax.statusCode).toBe(400);
      expect(patchPatternOnlySyntax.json<{ error: string }>().error).toBe('正则表达式无效');

      // 回归：存量 host 规则的 pattern 含危险正则结构，PATCH 仅传 kind='regex'（省略 pattern）必须拦截
      const hostRule = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/rules',
        payload: { name: '宿主规则', kind: 'host', pattern: '(a+)+$' },
      });
      expect(hostRule.statusCode).toBe(201);
      const { id: hostRuleId } = hostRule.json<{ id: number }>();

      const patchKindOnlyBad = await app.inject({
        method: 'PATCH',
        url: `/api/admin/ads/rules/${hostRuleId}`,
        payload: { kind: 'regex' },
      });
      expect(patchKindOnlyBad.statusCode).toBe(400);
      expect(patchKindOnlyBad.json<{ error: string }>().error).toContain('回溯安全风险');

      const patchNotFound = await app.inject({
        method: 'PATCH',
        url: '/api/admin/ads/rules/999999',
        payload: { pattern: 'safe_ad' },
      });
      expect(patchNotFound.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('buildApp 配置 oldSecretKey 时，旧密钥加密的 TMDB / 推送渠道 / 异地备份数据均可正常解密读取', async () => {
    const oldKey = 'old-secret-key-for-rotation-test-001';
    const newKey = 'new-secret-key-for-rotation-test-002';

    const tmdbSeen: { url: string; auth: string | null }[] = [];
    const notifySeen: string[] = [];
    const offsiteSeen: { url: string; auth: string | null }[] = [];

    const mockTmdbFetch = async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      tmdbSeen.push({ url, auth: headers.get('authorization') });
      return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const mockNotifyFetch = async (url: string) => {
      notifySeen.push(url);
      return new Response(JSON.stringify({ code: 200 }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const expectedBasic = `Basic ${Buffer.from('alice:old-dav-password').toString('base64')}`;
    const davFiles = new Set<string>();
    const mockOffsiteFetch = async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization');
      offsiteSeen.push({ url, auth });
      if (auth !== expectedBasic) return new Response('Unauthorized', { status: 401 });
      const method = (init?.method ?? 'GET').toUpperCase();
      const pathname = new URL(url).pathname;
      if (method === 'MKCOL') return new Response('', { status: 405 });
      if (method === 'PUT') {
        davFiles.add(pathname);
        return new Response('', { status: 201 });
      }
      if (method === 'DELETE') {
        davFiles.delete(pathname);
        return new Response(null, { status: 204 });
      }
      if (method === 'PROPFIND') {
        const hrefs = ['/vodhub/', ...davFiles].map((k) => `<d:response><d:href>${encodeURI(k)}</d:href></d:response>`).join('');
        return new Response(`<d:multistatus xmlns:d="DAV:">${hrefs}</d:multistatus>`, { status: 207 });
      }
      return new Response('', { status: 200 });
    };

    // 1. 使用旧密钥写入 TMDB、Bark 渠道与 WebDAV 异地备份配置
    const oldApp = await buildApp({
      db: handle.db,
      sitePassword: '',
      cookieSecret: 'b'.repeat(32),
      cookieSecure: false,
      secretKey: oldKey,
      tmdbFetch: mockTmdbFetch,
      notifyFetch: mockNotifyFetch,
      offsiteFetch: mockOffsiteFetch,
      tmdbDelayMs: 0,
    });
    let barkChannelId = 0;
    let videoId = 0;
    try {
      const rTmdb = await oldApp.inject({
        method: 'PUT',
        url: '/api/admin/tmdb',
        payload: { key: 'tmdb-legacy-secret-123' },
      });
      expect(rTmdb.statusCode).toBe(200);
      expect(rTmdb.json<{ configured: boolean }>().configured).toBe(true);

      const rChan = await oldApp.inject({
        method: 'POST',
        url: '/api/push/channels',
        payload: { kind: 'bark', url: 'https://api.day.app/oldBarkToken', name: '旧密钥渠道' },
      });
      expect(rChan.statusCode).toBe(201);
      barkChannelId = rChan.json<{ id: number }>().id;

      const rOffsite = await oldApp.inject({
        method: 'PUT',
        url: '/api/admin/offsite',
        payload: {
          kind: 'webdav',
          keep: 3,
          webdav: { url: 'https://dav.example.test/vodhub', user: 'alice', password: 'old-dav-password' },
        },
      });
      expect(rOffsite.statusCode).toBe(200);

      const [v] = await handle.db
        .insert(videos)
        .values({ title: '轮换测试剧', titleNorm: normalizeTitle('轮换测试剧'), titlePinyin: titlePinyin('轮换测试剧').full, categoryId: tvId })
        .returning({ id: videos.id });
      videoId = v!.id;
    } finally {
      await oldApp.close();
    }

    // 2. 切换新密钥且传入 oldSecretKey：所有服务均可正常解密并工作
    const rotatedApp = await buildApp({
      db: handle.db,
      sitePassword: '',
      cookieSecret: 'c'.repeat(32),
      cookieSecure: false,
      secretKey: newKey,
      oldSecretKey: oldKey,
      tmdbFetch: mockTmdbFetch,
      notifyFetch: mockNotifyFetch,
      offsiteFetch: mockOffsiteFetch,
      tmdbDelayMs: 0,
    });
    try {
      const sys = await rotatedApp.inject({ method: 'GET', url: '/api/admin/system' });
      expect(sys.statusCode).toBe(200);
      expect(sys.json<{ tmdb: { configured: boolean } }>().tmdb.configured).toBe(true);

      const rematch = await rotatedApp.inject({
        method: 'POST',
        url: `/api/admin/videos/${videoId}/tmdb`,
        payload: { action: 'rematch' },
      });
      expect(rematch.statusCode).toBe(200);
      expect(tmdbSeen.some((r) => r.url.includes('tmdb-legacy-secret-123') || r.auth?.includes('tmdb-legacy-secret-123'))).toBe(true);

      const testPush = await rotatedApp.inject({ method: 'POST', url: `/api/push/channels/${barkChannelId}/test` });
      expect(testPush.statusCode).toBe(200);
      expect(notifySeen).toContain('https://api.day.app/oldBarkToken');

      const testOffsite = await rotatedApp.inject({ method: 'POST', url: '/api/admin/offsite/test' });
      expect(testOffsite.statusCode).toBe(200);
      expect(offsiteSeen.some((r) => r.auth === expectedBasic)).toBe(true);
    } finally {
      await rotatedApp.close();
    }

    // 3. 不传 oldSecretKey 时无法解密旧密钥数据（对照验证）
    const withoutOld = await buildApp({
      db: handle.db,
      sitePassword: '',
      cookieSecret: 'd'.repeat(32),
      cookieSecure: false,
      secretKey: newKey,
      notifyFetch: mockNotifyFetch,
      offsiteFetch: mockOffsiteFetch,
    });
    try {
      const testPushFail = await withoutOld.inject({ method: 'POST', url: `/api/push/channels/${barkChannelId}/test` });
      expect(testPushFail.statusCode).toBe(200);
      expect(testPushFail.json<{ ok: boolean; error: string | null }>().ok).toBe(false);
      const testOffsiteFail = await withoutOld.inject({ method: 'POST', url: '/api/admin/offsite/test' });
      expect(testOffsiteFail.statusCode).toBe(400);
    } finally {
      await withoutOld.close();
    }
  });

  it('trustProxy: false 时伪造 X-Forwarded-For 无法绕过登录 IP 限流', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    const app = await buildApp({
      db: h.db,
      sitePassword: 'super-secret-password',
      cookieSecret: 'e'.repeat(32),
      cookieSecure: false,
      trustProxy: false,
    });
    try {
      // 同一真实 IP 连续 5 次换不同账号与不同伪造 X-Forwarded-For 失败登录
      for (let i = 1; i <= 5; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '198.51.100.42',
          headers: { 'x-forwarded-for': `203.0.113.${i}` },
          payload: { login: `unknown_user_${i}`, password: 'wrong-password' },
        });
        expect(res.statusCode).toBe(401);
      }

      // 第 6 次再换一个伪造 X-Forwarded-For，即便输入正确站长密码仍被同真实 IP 限流拦截
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '198.51.100.42',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        payload: { login: 'owner', password: 'super-secret-password' },
      });
      expect(blocked.statusCode).toBe(429);
    } finally {
      await app.close();
      await h.close();
    }
  });

  it('合并影片后 similar 与 recommend 缓存立即失效刷新，不再返回已被合并删除的旧影片', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    let now = Date.UTC(2026, 10, 27, 12, 0, 0);
    const app = await buildApp({
      db: h.db,
      sitePassword: '',
      cookieSecret: 'f'.repeat(32),
      cookieSecure: false,
      now: () => now,
    });
    try {
      const [tv] = await h.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
      const [s1] = await h.db.insert(sources).values({ name: '缓存测试源1', apiUrl: 'http://cache1.test/api.php' }).returning({ id: sources.id });
      const [s2] = await h.db.insert(sources).values({ name: '缓存测试源2', apiUrl: 'http://cache2.test/api.php' }).returning({ id: sources.id });

      const addVid = async (title: string, sourceId: number) => {
        const [v] = await h.db
          .insert(videos)
          .values({
            title,
            titleNorm: normalizeTitle(title),
            titlePinyin: titlePinyin(title).full,
            categoryId: tv!.id,
            genres: '悬疑,科幻',
            actors: '张伟,李明',
            director: '王导',
            area: '中国大陆',
            year: 2026,
          })
          .returning({ id: videos.id });
        await h.db.insert(videoSources).values({ videoId: v!.id, sourceId, remoteVodId: `r-${v!.id}`, remoteTitle: title });
        return v!.id;
      };

      const vA = await addVid('星际迷航甲', s1!.id);
      const vB = await addVid('星际迷航乙', s1!.id);
      const vC = await addVid('星际迷航丙', s2!.id);

      // 用 text/plain 写观看历史（同时验证 sendBeacon 兼容）以生成为你推荐种子
      const histRes = await app.inject({
        method: 'POST',
        url: '/api/history',
        headers: { 'content-type': 'text/plain' },
        payload: JSON.stringify({ videoId: vA, epKey: 'n1', epLabel: '第1集', lineId: null, positionSec: 600, durationSec: 2400 }),
      });
      expect(histRes.statusCode).toBe(200);

      // 预热 similar 与 recommend 缓存
      const simBefore = await app.inject({ method: 'GET', url: `/api/videos/${vA}/similar` });
      expect(simBefore.statusCode).toBe(200);
      expect(simBefore.json<{ id: number }[]>().map((x) => x.id)).toContain(vB);

      const recBefore = await app.inject({ method: 'GET', url: '/api/recommend' });
      expect(recBefore.statusCode).toBe(200);
      expect(recBefore.json<{ video: { id: number } }[]>().map((x) => x.video.id)).toContain(vB);

      // 将 vB 合并进 vC（不推进时钟，验证 onChange 钩子主动清空推荐缓存）
      const mergeRes = await app.inject({
        method: 'POST',
        url: `/api/admin/videos/${vC}/merge`,
        payload: { fromId: vB },
      });
      expect(mergeRes.statusCode).toBe(200);

      const simAfter = await app.inject({ method: 'GET', url: `/api/videos/${vA}/similar` });
      expect(simAfter.statusCode).toBe(200);
      expect(simAfter.json<{ id: number }[]>().map((x) => x.id)).not.toContain(vB);
      expect(simAfter.json<{ id: number }[]>().map((x) => x.id)).toContain(vC);

      const recAfter = await app.inject({ method: 'GET', url: '/api/recommend' });
      expect(recAfter.statusCode).toBe(200);
      expect(recAfter.json<{ video: { id: number } }[]>().map((x) => x.video.id)).not.toContain(vB);
      expect(recAfter.json<{ video: { id: number } }[]>().map((x) => x.video.id)).toContain(vC);
    } finally {
      await app.close();
      await h.close();
    }
  });

  it('默认配置下 HealthService 与 FollowService 不绕过 SSRF 私网拦截（拒绝访问 127.0.0.1）', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as AddressInfo).port;
    const localM3u8 = `http://127.0.0.1:${port}/ep1.m3u8`;

    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    const now = Date.UTC(2026, 10, 27, 12, 0, 0);
    // 不传自定义 fetch，也不传 allowPrivateUrls：验证默认使用 globalThis.fetch 并严格拦截私网地址
    const app = await buildApp({
      db: h.db,
      sitePassword: '',
      cookieSecret: 'g'.repeat(32),
      cookieSecure: false,
      now: () => now,
    });
    try {
      const [tv] = await h.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
      const [src] = await h.db.insert(sources).values({ name: '内网测试源', apiUrl: `http://127.0.0.1:${port}/api.php` }).returning({ id: sources.id });
      const [vid] = await h.db
        .insert(videos)
        .values({
          title: '私网探测测试剧',
          titleNorm: normalizeTitle('私网探测测试剧'),
          titlePinyin: titlePinyin('私网探测测试剧').full,
          categoryId: tv!.id,
          latestEp: 2,
          updatedAt: new Date(now - 20 * 60_000),
        })
        .returning({ id: videos.id });
      const [vs] = await h.db.insert(videoSources).values({ videoId: vid!.id, sourceId: src!.id, remoteVodId: 'ssrf-1', remoteTitle: '私网探测测试剧' }).returning({ id: videoSources.id });
      const [line] = await h.db.insert(playLines).values({ videoSourceId: vs!.id, name: '线路1', sort: 0 }).returning({ id: playLines.id });
      await h.db.insert(episodes).values({ lineId: line!.id, label: '第2集', epNo: 2, sort: 1, url: localM3u8 });

      // 1. HealthService.checkPlay 默认拦截 127.0.0.1，不发出真实请求
      const playChecks = await app.health.checkPlay(src!.id, 1);
      expect(playChecks).toHaveLength(1);
      expect(playChecks[0]!.ok).toBe(false);
      expect(playChecks[0]!.detail).toContain('内网或保留地址');
      expect(hits).toBe(0);

      // 2. FollowService.check 默认可播放校验同样拦截 127.0.0.1，不发出真实请求且延后提醒
      await h.db.insert(subscriptions).values({ userKey: 'owner', videoId: vid!.id, notify: true, lastNotifiedEp: 1, seenLatestEp: 1 });
      const followRes = await app.follow.check();
      expect(followRes.deferred).toBe(1);
      expect(followRes.episodes).toBe(0);
      expect(hits).toBe(0);
    } finally {
      await app.close();
      await h.close();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});
