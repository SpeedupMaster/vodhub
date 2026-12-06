import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { registerAuth } from '../src/auth.ts';
import { AppleCmsClient, CmsError } from '../src/collector/applecms.ts';
import { DEV_SECRET_KEY, loadConfig, parseTrustProxy } from '../src/config.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { pushChannels, sources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { AppError } from '../src/errors.ts';
import { playlistPlayable, probeEpisode } from '../src/health/play-probe.ts';
import { HlsProxy, ProxyError } from '../src/hls/proxy.ts';
import { TtlLruCache } from '../src/lib/lru.ts';
import {
  assertSafeHost,
  assertSafeUrl,
  isPrivateAddress,
  readTextLimited,
  SafeFetchError,
  safeFetch,
  shouldEnforcePrivateCheck,
} from '../src/net/safe-fetch.ts';
import type { MailMessage } from '../src/notify/mail.ts';
import { Sealer } from '../src/notify/secrets.ts';
import { NotifyError, NotifyService } from '../src/notify/service.ts';
import { EmailCodes } from '../src/services/codes.ts';
import { RecoveryService } from '../src/services/recovery.ts';
import { SessionsService } from '../src/services/sessions.ts';
import { SettingsService } from '../src/services/settings.ts';
import { base32Decode, hotp, stepAt } from '../src/services/totp.ts';
import { TwoFactorService } from '../src/services/twofactor.ts';
import { UserError, UsersService } from '../src/services/users.ts';

/** 构造历史 v1 格式密文，用于验证 Sealer 向后兼容 */
function sealV1Legacy(secret: string, value: unknown): string {
  const key = createHash('sha256').update(`vodhub-seal:${secret}`).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(
    '.',
  );
}

// ---------------------------------------------------------------- AppError & TtlLruCache

describe('AppError 与 TtlLruCache', () => {
  it('UserError / NotifyError / ProxyError 统一继承 AppError 且保留参数顺序', () => {
    const u = new UserError('禁止', 403);
    const n = new NotifyError('渠道错误');
    const p = new ProxyError(502, '上游失败');
    expect(u).toBeInstanceOf(AppError);
    expect(u).toMatchObject({ message: '禁止', status: 403 });
    expect(n).toBeInstanceOf(AppError);
    expect(n).toMatchObject({ message: '渠道错误', status: 400 });
    expect(p).toBeInstanceOf(AppError);
    expect(p).toMatchObject({ message: '上游失败', status: 502 });
  });

  it('TtlLruCache：支持 TTL 过期、LRU 访问续期淘汰与缓存 null', () => {
    let now = 1000;
    const cache = new TtlLruCache<string, string | null>({ maxSize: 3, ttlMs: 100, now: () => now });
    cache.set('a', 'A');
    cache.set('b', null);
    cache.set('c', 'C');
    expect(cache.size).toBe(3);
    // 访问 a 刷新 LRU 顺序，最久未用的是 b
    expect(cache.get('a')).toBe('A');
    expect(cache.peek('b')).toBeNull();
    cache.set('d', 'D');
    expect(cache.has('b')).toBe(false);
    expect(cache.get('a')).toBe('A');
    expect(cache.get('c')).toBe('C');
    expect(cache.get('d')).toBe('D');

    // TTL 过期
    now += 101;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.prune()).toBe(2);
    expect(cache.size).toBe(0);

    // slidingTtl 模式：每次读取顺延 TTL
    const sliding = new TtlLruCache<string, number>({ maxSize: 2, ttlMs: 100, now: () => now, slidingTtl: true });
    sliding.set('k', 42);
    now += 60;
    expect(sliding.get('k')).toBe(42);
    now += 60;
    expect(sliding.get('k')).toBe(42);
    now += 101;
    expect(sliding.get('k')).toBeUndefined();
  });
});

// ---------------------------------------------------------------- config.ts

describe('配置解析（TRUST_PROXY / ALLOW_PRIVATE_URLS / SECRET_KEY）', () => {
  it('parseTrustProxy 正确解析布尔、跳数与 CIDR', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('FALSE')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('TRUE')).toBe(true);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('127.0.0.1,10.0.0.0/8')).toBe('127.0.0.1,10.0.0.0/8');
  });

  it('loadConfig 支持密钥解耦、旧密钥与生产/开发默认策略', () => {
    const dev = loadConfig({ NODE_ENV: 'development' });
    expect(dev.trustProxy).toBe(false);
    expect(dev.allowPrivateUrls).toBe(true);
    expect(dev.secretKey).toBe(DEV_SECRET_KEY);
    expect(dev.oldSecretKey).toBeNull();

    const devStrict = loadConfig({
      NODE_ENV: 'development',
      ALLOW_PRIVATE_URLS: 'false',
      COOKIE_SECRET: 'c'.repeat(32),
    });
    expect(devStrict.allowPrivateUrls).toBe(false);
    expect(devStrict.secretKey).toBe('c'.repeat(32));

    const prod = loadConfig({
      NODE_ENV: 'production',
      SITE_PASSWORD: 'pw',
      COOKIE_SECRET: 'c'.repeat(32),
      SECRET_KEY: 's'.repeat(32),
      OLD_SECRET_KEY: 'o'.repeat(32),
      TRUST_PROXY: '1',
    });
    expect(prod.trustProxy).toBe(1);
    expect(prod.allowPrivateUrls).toBe(false);
    expect(prod.secretKey).toBe('s'.repeat(32));
    expect(prod.oldSecretKey).toBe('o'.repeat(32));

    const prodAllow = loadConfig({
      NODE_ENV: 'production',
      SITE_PASSWORD: 'pw',
      COOKIE_SECRET: 'c'.repeat(32),
      ALLOW_PRIVATE_URLS: 'true',
    });
    expect(prodAllow.allowPrivateUrls).toBe(true);
    expect(prodAllow.secretKey).toBe('c'.repeat(32));
  });
});

// ---------------------------------------------------------------- Sealer v2 / v1 / 轮换

describe('Sealer v2 与密钥轮换兼容', () => {
  it('新加密使用 v2 + HKDF 按用途隔离；兼容 v1 与 oldSecret 并正确报告 needsReseal', () => {
    const s1 = new Sealer('key-one', null, 'notify');
    const s2OtherPurpose = new Sealer('key-one', null, '2fa');
    const cV2 = s1.seal({ token: 'abc' });
    expect(cV2.startsWith('v2.')).toBe(true);
    expect(s1.open(cV2)).toEqual({ token: 'abc' });
    expect(s1.needsReseal(cV2)).toBe(false);
    // 不同 purpose 派生出不同子密钥，不能互相解开
    expect(s2OtherPurpose.open(cV2)).toBeNull();

    // 历史 v1 密文：同密钥能解开，且 needsReseal=true
    const legacyV1 = sealV1Legacy('key-one', { url: 'https://example.com' });
    expect(s1.open(legacyV1)).toEqual({ url: 'https://example.com' });
    expect(s1.needsReseal(legacyV1)).toBe(true);

    // 密钥轮换：新密钥 + oldSecret 能解开旧 v2 与旧 v1，且都需要 reseal
    const rotated = new Sealer('key-two', 'key-one', 'notify');
    expect(rotated.open(cV2)).toEqual({ token: 'abc' });
    expect(rotated.needsReseal(cV2)).toBe(true);
    expect(rotated.open(legacyV1)).toEqual({ url: 'https://example.com' });
    expect(rotated.needsReseal(legacyV1)).toBe(true);

    const fresh = rotated.seal({ token: 'abc' });
    expect(rotated.open(fresh)).toEqual({ token: 'abc' });
    expect(rotated.needsReseal(fresh)).toBe(false);

    // 未知密钥或损坏数据返回 null 且 needsReseal=false
    expect(new Sealer('key-three').open(cV2)).toBeNull();
    expect(new Sealer('key-three').needsReseal(cV2)).toBe(false);
    expect(rotated.open('v2.bad.tag.data')).toBeNull();
    expect(rotated.needsReseal('garbage')).toBe(false);
  });
});

// ---------------------------------------------------------------- safe-fetch SSRF 防护

describe('safeFetch 出站 SSRF 防护', () => {
  it('isPrivateAddress 覆盖 IPv4 / IPv6 / IPv4-mapped（点分与十六进制）', () => {
    for (const ip of [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '::',
      '::1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      'not-an-ip',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700::1111', '::ffff:8.8.8.8', '::ffff:0808:0808']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('拦截非 http(s) 协议、私网 IP、DNS 解析含私网、重定向绕过与过多重定向', async () => {
    const called: string[] = [];
    const mockFetch = async (input: string, init?: RequestInit) => {
      called.push(input);
      const u = new URL(input);
      if (u.pathname === '/to-private')
        return new Response(null, { status: 302, headers: { location: 'http://inner.test/secret' } });
      if (u.pathname === '/to-loopback')
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8787/api/health' } });
      if (u.pathname === '/to-other')
        return new Response(null, { status: 302, headers: { location: 'https://other.public/done' } });
      if (u.pathname === '/loop') return new Response(null, { status: 302, headers: { location: '/loop' } });
      if (u.host === 'other.public') {
        const h = new Headers(init?.headers);
        return Response.json({ auth: h.get('authorization'), cookie: h.get('cookie') });
      }
      return new Response('ok');
    };
    const lookup = async (host: string) => {
      if (host === 'inner.test') return [{ address: '10.0.0.5' }];
      if (host === 'dual.test') return [{ address: '93.184.216.34' }, { address: '192.168.1.2' }];
      return [{ address: '93.184.216.34' }];
    };

    await expect(assertSafeUrl('file:///etc/passwd', { fetch: mockFetch, allowPrivate: false })).rejects.toThrow(
      SafeFetchError,
    );
    await expect(assertSafeUrl('http://127.0.0.1/a', { fetch: mockFetch, allowPrivate: false })).rejects.toThrow(
      '内网或保留地址',
    );
    await expect(
      assertSafeUrl('http://[::ffff:127.0.0.1]/a', { fetch: mockFetch, allowPrivate: false }),
    ).rejects.toThrow('内网或保留地址');
    await expect(assertSafeUrl('http://dual.test/a', { fetch: mockFetch, lookup })).rejects.toThrow('内网或保留地址');

    // 重定向到内网域名 / 回环地址：第二跳被拦，不会发起实际请求
    await expect(safeFetch('https://pub.test/to-private', {}, { fetch: mockFetch, lookup })).rejects.toThrow(
      '内网或保留地址',
    );
    await expect(safeFetch('https://pub.test/to-loopback', {}, { fetch: mockFetch, lookup })).rejects.toThrow(
      '内网或保留地址',
    );
    expect(called.some((u) => u.includes('inner.test') || u.includes('127.0.0.1'))).toBe(false);

    // 超过最大重定向次数
    await expect(safeFetch('https://pub.test/loop', {}, { fetch: mockFetch, lookup, maxRedirects: 3 })).rejects.toThrow(
      '重定向次数过多',
    );

    // 跨源重定向自动剥离 Authorization / Cookie
    const res = await safeFetch(
      'https://pub.test/to-other',
      { headers: { authorization: 'Bearer topsecret', cookie: 'a=1' } },
      { fetch: mockFetch, lookup },
    );
    expect(await res.json()).toEqual({ auth: null, cookie: null });

    // 兼容逻辑：自定义 fetch 且未传 lookup / allowPrivate 时默认跳过 DNS 私网检查
    expect(shouldEnforcePrivateCheck({ fetch: mockFetch })).toBe(false);
    expect(shouldEnforcePrivateCheck({ fetch: mockFetch, allowPrivate: false })).toBe(true);
    expect(shouldEnforcePrivateCheck({ fetch: mockFetch, lookup })).toBe(true);
    expect(shouldEnforcePrivateCheck({})).toBe(true);
  });
});

// ---------------------------------------------------------------- HlsProxy / play-probe / NotifyService SSRF 集成

describe('HlsProxy / play-probe / NotifyService 的 SSRF 防护', () => {
  let handle: DbHandle;
  let settings: SettingsService;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    settings = new SettingsService(handle.db);
  });

  afterAll(async () => {
    await handle?.close();
  });

  it('HlsProxy 与 play-probe 在 allowPrivate: false 时拦截内网和重定向绕过', async () => {
    const hits: string[] = [];
    const lookup = async (host: string) => [{ address: host === 'inner.test' ? '192.168.0.10' : '93.184.216.34' }];
    const mockFetch = async (input: string) => {
      hits.push(input);
      const u = new URL(input);
      if (u.pathname === '/redir.m3u8')
        return new Response(null, { status: 302, headers: { location: 'http://inner.test/a.m3u8' } });
      if (u.pathname === '/evil-seg.m3u8') {
        return new Response('#EXTM3U\n#EXTINF:4.0,\nhttp://127.0.0.1:9999/secret.ts\n#EXT-X-ENDLIST\n');
      }
      return new Response('#EXTM3U\n#EXTINF:4.0,\nseg.ts\n#EXT-X-ENDLIST\n');
    };

    const proxy = new HlsProxy(handle.db, settings, 's'.repeat(32), mockFetch, { allowPrivate: false, lookup });
    await expect(proxy.debug({ url: 'http://127.0.0.1/index.m3u8' })).rejects.toMatchObject({ status: 400 });
    await expect(proxy.debug({ url: 'https://pub.test/redir.m3u8' })).rejects.toMatchObject({ status: 400 });
    expect(hits.some((u) => u.includes('127.0.0.1') || u.includes('inner.test'))).toBe(false);

    // play-probe：拒绝私网 m3u8、重定向到私网、以及 m3u8 内的私网 ts 分片
    const p1 = await probeEpisode(mockFetch, 'http://10.0.0.1/index.m3u8', {}, { allowPrivate: false, lookup });
    expect(p1.ok).toBe(false);
    expect(p1.detail).toContain('内网或保留地址');

    const p2 = await probeEpisode(mockFetch, 'https://pub.test/evil-seg.m3u8', {}, { allowPrivate: false, lookup });
    expect(p2.ok).toBe(false);
    expect(p2.detail).toContain('内网或保留地址');

    expect(await playlistPlayable(mockFetch, 'https://pub.test/redir.m3u8', {}, { allowPrivate: false, lookup })).toBe(
      false,
    );
    expect(hits.some((u) => u.includes('127.0.0.1') || u.includes('10.0.0.1') || u.includes('inner.test'))).toBe(false);
  });

  it('NotifyService 在 allowPrivateUrls: false 时添加渠道与实际发送均拦截内网/重定向', async () => {
    const hits: string[] = [];
    let rebindPrivate = false;
    const lookup = async (host: string) => {
      if (host === 'inner.test' || (host === 'rebind.test' && rebindPrivate)) return [{ address: '127.0.0.1' }];
      return [{ address: '93.184.216.34' }];
    };
    const mockFetch = async (input: string) => {
      hits.push(input);
      if (input.includes('/redir'))
        return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
      return Response.json({ code: 200 });
    };

    const notify = new NotifyService(handle.db, settings, {
      secretKey: 'k'.repeat(32),
      fetch: mockFetch,
      allowPrivateUrls: false,
      lookup,
    });

    await expect(notify.addUrlChannel('owner', 'webhook', 'http://127.0.0.1:8787/api/health')).rejects.toThrow(
      NotifyError,
    );
    await expect(notify.addUrlChannel('owner', 'bark', 'http://inner.test/KEY')).rejects.toThrow(NotifyError);

    // 添加时公网，发送时 302 跳转到元数据地址 -> 发送被拦截
    const chRedir = await notify.addUrlChannel('owner', 'webhook', 'https://pub.test/redir');
    const rRedir = await notify.testChannel('owner', chRedir.id);
    expect(rRedir.ok).toBe(false);
    expect(rRedir.error).toContain('内网或保留地址');

    // 添加时公网，发送时 DNS 重绑定到 127.0.0.1 -> 发送被拦截
    const chRebind = await notify.addUrlChannel('owner', 'bark', 'https://rebind.test/KEY');
    rebindPrivate = true;
    const rRebind = await notify.testChannel('owner', chRebind.id);
    expect(rRebind.ok).toBe(false);
    expect(rRebind.error).toContain('内网或保留地址');
    expect(hits.some((u) => u.includes('169.254.169.254') || u.includes('rebind.test'))).toBe(false);
  });
});

// ---------------------------------------------------------------- Auth 限流 + 2FA 临时凭证次数上限 + CSRF 守卫

describe('认证加固：账号限流、vh_2fa 失败作废、同源 CSRF 守卫', () => {
  let handle: DbHandle;
  let now = Date.now();

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
  });

  afterAll(async () => {
    await handle?.close();
  });

  async function createAuthApp(publicUrl?: string) {
    const app = Fastify({ trustProxy: false });
    const settings = new SettingsService(handle.db);
    const users = new UsersService(handle.db, { sitePassword: 'owner-site-password', now: () => now });
    await users.init();
    const sessions = new SessionsService(handle.db, () => now);
    const notify = new NotifyService(handle.db, settings, { secretKey: 'k'.repeat(32), now: () => now });
    const recovery = new RecoveryService(users, notify);
    const twoFactor = new TwoFactorService(handle.db, users, new Sealer('k'.repeat(32)), () => now);
    await app.register(cookie, { secret: 'x'.repeat(32) });
    registerAuth(app, { users, secureCookie: false, recovery, sessions, twoFactor, publicUrl, now: () => now });
    app.post('/api/test-write', async () => ({ ok: true }));
    app.get('/api/test-read', async () => ({ ok: true }));
    return { app, users, twoFactor };
  }

  it('按账号维度限流：换 5 个不同 IP 猜同一账号密码后第 6 次锁定 429', async () => {
    const { app } = await createAuthApp();
    try {
      for (let i = 1; i <= 5; i++) {
        const r = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { username: i % 2 === 0 ? 'OWNER' : '', password: 'wrong-password' },
          remoteAddress: `10.1.0.${i}`,
        });
        expect(r.statusCode).toBe(401);
      }
      // 第 6 次换新 IP 且输入正确密码，仍被按账号维度锁定返回 429
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'owner', password: 'owner-site-password' },
        remoteAddress: '10.1.0.6',
      });
      expect(blocked.statusCode).toBe(429);

      // 超过 15 分钟冷却窗口后恢复登录
      now += 16 * 60_000;
      const ok = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'owner', password: 'owner-site-password' },
        remoteAddress: '10.1.0.7',
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('vh_2fa 临时凭证连续输错 5 次（即使每次换 IP）立即清除 Cookie 并作废，重放正确码也返回 401', async () => {
    const { app } = await createAuthApp();
    try {
      // 登录并开启 2FA
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'owner-site-password' },
      });
      const sess = login.cookies.find((c) => c.name === 'vh_session')!.value;
      const setup = await app.inject({
        method: 'POST',
        url: '/api/account/2fa/setup',
        cookies: { vh_session: sess },
        payload: { password: 'owner-site-password' },
      });
      const secret = setup.json().secret as string;
      const totp = (offset = 0) => hotp(base32Decode(secret), stepAt(now) + offset);
      const enabled = await app.inject({
        method: 'POST',
        url: '/api/account/2fa/enable',
        cookies: { vh_session: sess },
        payload: { code: totp() },
      });
      expect(enabled.statusCode).toBe(200);

      // 进入两步验证阶段，拿到 vh_2fa
      const step1 = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'owner-site-password' },
        remoteAddress: '10.2.0.1',
      });
      expect(step1.json()).toEqual({ ok: true, twoFactor: true });
      const pending = step1.cookies.find((c) => c.name === 'vh_2fa')!.value;
      expect(pending).toBeTruthy();

      // 每次换不同 IP 输错 5 次验证码
      let fifthRes: Awaited<ReturnType<typeof app.inject>> | undefined;
      for (let i = 1; i <= 5; i++) {
        fifthRes = await app.inject({
          method: 'POST',
          url: '/api/auth/login/2fa',
          cookies: { vh_2fa: pending },
          payload: { code: `00000${i}` },
          remoteAddress: `10.2.1.${i}`,
        });
        expect(fifthRes.statusCode).toBe(401);
      }
      // 第 5 次响应已清除 vh_2fa Cookie
      const cleared = fifthRes!.cookies.find((c) => c.name === 'vh_2fa');
      expect(cleared?.value).toBe('');

      // 换第 6 个 IP 重放旧的 vh_2fa Cookie，即使输入正确的 TOTP 也拒绝 401
      now += 30_000;
      const replay = await app.inject({
        method: 'POST',
        url: '/api/auth/login/2fa',
        cookies: { vh_2fa: pending },
        payload: { code: totp() },
        remoteAddress: '10.2.1.6',
      });
      expect(replay.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('同源 CSRF 守卫：拦截跨站写请求，放行同源、publicUrl、无 Origin 及 GET 请求', async () => {
    const { app } = await createAuthApp('https://vod.example.com');
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { password: 'owner-site-password' },
      });
      // 如果上一个用例已开启 2FA，则先换一个无 2FA 的验证方式：直接测试公开写接口 /api/auth/logout 与 /api/test-read
      expect(login.statusCode).toBe(200);

      // cross-site 写请求 -> 403
      const crossSfs = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      expect(crossSfs.statusCode).toBe(403);

      // 异源 Origin 写请求 -> 403
      const crossOrigin = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: 'https://evil.example', host: 'vod.local:8787' },
      });
      expect(crossOrigin.statusCode).toBe(403);

      // Origin: null -> 403
      const nullOrigin = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: 'null' },
      });
      expect(nullOrigin.statusCode).toBe(403);

      // 同源 Origin（匹配 Host） -> 放行
      const sameOrigin = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: 'http://vod.local:8787', host: 'vod.local:8787', 'sec-fetch-site': 'same-origin' },
      });
      expect(sameOrigin.statusCode).toBe(200);

      // Origin 匹配 publicUrl 的 host -> 放行
      const pubOrigin = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: 'https://vod.example.com', host: '127.0.0.1:8787' },
      });
      expect(pubOrigin.statusCode).toBe(200);

      // 无 Origin 且非 cross-site（如测试 app.inject / curl）-> 放行
      const noOrigin = await app.inject({ method: 'POST', url: '/api/auth/logout' });
      expect(noOrigin.statusCode).toBe(200);

      // GET 请求不受 CSRF 守卫拦截
      const crossGet = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
      });
      expect(crossGet.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

// ---------------------------------------------------------------- Phase 1 P0 安全、并发与边界回归

describe('Phase 1 P0 回归：IPv6/尾点 SSRF、流式上限、并发原子性与接口健壮性', () => {
  it('扩展 IPv6 保留段与尾点主机名拦截，且公网 IPv4-mapped 保持放行', async () => {
    for (const ip of [
      '0::1',
      '::0:1',
      '0::ffff:127.0.0.1',
      '::127.0.0.1',
      '::7f00:1',
      '64:ff9b::127.0.0.1',
      '64:ff9b:1::1',
      'fec0::1',
      '2002:7f00:1::',
      '2001::1',
      '2001:db8::1',
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);

    await expect(assertSafeUrl('http://localhost./api', { allowPrivate: false })).rejects.toThrow('内网或保留地址');
    await expect(
      assertSafeUrl('http://metadata.google.internal./computeMetadata', { allowPrivate: false }),
    ).rejects.toThrow('内网或保留地址');
    await expect(assertSafeHost('localhost.', { allowPrivate: false })).rejects.toThrow('内网或保留地址');
    await expect(assertSafeHost('metadata.google.internal.', { allowPrivate: false })).rejects.toThrow(
      '内网或保留地址',
    );
  });

  it('readTextLimited 拦截超限 content-length 与分块流响应', async () => {
    const resDeclared = new Response('abc', { headers: { 'content-length': '2048' } });
    await expect(readTextLimited(resDeclared, 1024, '内容过大')).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
      message: '内容过大',
    });

    let chunksRead = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead++;
        if (chunksRead <= 10) controller.enqueue(new Uint8Array(600).fill(65));
        else controller.close();
      },
    });
    const resChunked = new Response(stream);
    await expect(readTextLimited(resChunked, 1024, '流超限')).rejects.toMatchObject({
      code: 'BODY_TOO_LARGE',
      message: '流超限',
    });
    expect(chunksRead).toBeLessThan(10);

    const ok = await readTextLimited(new Response('hello vodhub'), 1024);
    expect(ok).toBe('hello vodhub');
  });

  it('AppleCmsClient 拦截私网地址，并拒绝 HTML 拦截页与缺少 rss 根节点的 XML', async () => {
    let hits = 0;
    const mockFetch = async (input: string) => {
      hits++;
      if (input.includes('html.test')) return new Response('<!DOCTYPE html><html><body>blocked</body></html>');
      if (input.includes('badxml.test')) return new Response('<error>denied</error>');
      return Response.json({ list: [] });
    };

    const priv = new AppleCmsClient({
      apiUrl: 'http://127.0.0.1:8787/api.php',
      format: 'json',
      retries: 0,
      fetch: mockFetch,
      allowPrivate: false,
    });
    await expect(priv.probe()).rejects.toBeInstanceOf(CmsError);
    expect(hits).toBe(0);

    const htmlClient = new AppleCmsClient({
      apiUrl: 'https://html.test/api.php',
      format: 'xml',
      retries: 0,
      fetch: mockFetch,
    });
    await expect(htmlClient.probe()).rejects.toThrow('网页');

    const badXml = new AppleCmsClient({
      apiUrl: 'https://badxml.test/api.php',
      format: 'xml',
      retries: 0,
      fetch: mockFetch,
    });
    await expect(badXml.probe()).rejects.toThrow('rss');
  });

  it('EmailCodes.consume 与 TwoFactorService.check 并发重放仅成功一次', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    try {
      let t = Date.UTC(2026, 11, 1, 12, 0, 0);
      const codes = new EmailCodes(h.db, 's'.repeat(32), () => t);
      const code = await codes.issue('owner', 'reset');
      const codeResults = await Promise.all(
        Array.from({ length: 5 }, () => codes.consume('owner', 'reset', null, code)),
      );
      expect(codeResults.filter(Boolean)).toHaveLength(1);

      const users = new UsersService(h.db, { sitePassword: 'owner-pass-1', now: () => t });
      await users.init();
      const tfa = new TwoFactorService(h.db, users, new Sealer('s'.repeat(32)), () => t);
      const setup = await tfa.begin('owner', 'owner-pass-1');
      const totpAt = (offset = 0) => hotp(base32Decode(setup.secret), stepAt(t) + offset);
      const recovery = await tfa.enable('owner', totpAt());

      // 推进一个时间步，并发使用同一个 TOTP 码
      t += 30_000;
      const totpCode = totpAt();
      const totpRes = await Promise.all(Array.from({ length: 5 }, () => tfa.check('owner', totpCode)));
      expect(totpRes.filter((r) => r === 'totp')).toHaveLength(1);

      // 并发使用同一个恢复码
      const recCode = recovery[0]!;
      const recRes = await Promise.all(Array.from({ length: 5 }, () => tfa.check('owner', recCode)));
      expect(recRes.filter((r) => r === 'recovery')).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('邮箱验证防增删渠道绕过冷却轰炸、SMTP 私网拦截、VAPID 解密失败不清空订阅', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    try {
      const t = Date.UTC(2026, 11, 2, 10, 0, 0);
      const sent: MailMessage[] = [];
      const settings = new SettingsService(h.db);
      const notify = new NotifyService(h.db, settings, {
        secretKey: 'k1'.repeat(16),
        now: () => t,
        allowPrivateUrls: false,
        lookup: async (host) => [{ address: host === 'inner.smtp' ? '127.0.0.1' : '93.184.216.34' }],
        mailTransport: () => ({
          async sendMail(m) {
            sent.push(m);
          },
        }),
      });

      await expect(
        notify.saveSmtp({ host: 'inner.smtp', port: 465, security: 'tls', user: 'a', from: 'a@example.com' }),
      ).rejects.toThrow('内网或保留地址');

      await notify.saveSmtp({
        host: 'smtp.public.test',
        port: 465,
        security: 'tls',
        user: 'a',
        from: 'VodHub <a@example.com>',
      });
      const ch1 = await notify.addEmailChannel('owner', 'victim@example.com');
      expect(sent).toHaveLength(1);

      // 删掉渠道后立刻重新添加，仍受 60 秒冷却限制，不会发出第二封邮件
      await notify.deleteChannel('owner', ch1.id);
      const ch2 = await notify.addEmailChannel('owner', 'victim@example.com');
      expect(sent).toHaveLength(1);
      expect(ch2.lastError).toMatch('发送太频繁');

      // VAPID 密钥正常生成并写入一个 webpush 订阅
      await notify.vapidKeys();
      await notify.subscribeWebPush(
        'owner',
        { endpoint: 'https://push.test/sub/keep', keys: { p256dh: 'p256', auth: 'auth' } },
        '浏览器',
      );
      expect(await h.db.select().from(pushChannels).where(eq(pushChannels.kind, 'webpush'))).toHaveLength(1);

      // 用错误密钥初始化新 NotifyService：vapidKeys() 应报 500 而非重建密钥并删掉已有 webpush 渠道
      const brokenNotify = new NotifyService(h.db, settings, { secretKey: 'wrong-key'.repeat(4) });
      await expect(brokenNotify.vapidKeys()).rejects.toMatchObject({ status: 500 });
      expect(await h.db.select().from(pushChannels).where(eq(pushChannels.kind, 'webpush'))).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('HlsProxy 按重定向后最终地址解析相对分片；ImageService 拒绝伪装图片并返回 nosniff；空 PATCH 与非法 text/plain JSON、TMDB 非法 URL 均返回正确状态码', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    const imgDir = mkdtempSync(join(tmpdir(), 'vodhub-sec-img-'));
    const PNG = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
      'hex',
    );
    const hlsFetch = async (input: string) => {
      const u = new URL(input);
      if (u.host === 'cdn-a.test' && u.pathname === '/a.m3u8') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn-b.test/stream/hd/index.m3u8' } });
      }
      if (u.host === 'cdn-b.test' && u.pathname === '/stream/hd/index.m3u8') {
        return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n');
      }
      return new Response('not found', { status: 404 });
    };
    const imgFetch = async (input: string) => {
      if (input.includes('fake.png'))
        return new Response('<svg onload="alert(1)"></svg>', { headers: { 'content-type': 'image/png' } });
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    };
    const app = await buildApp({
      db: h.db,
      sitePassword: '',
      cookieSecret: 'z'.repeat(32),
      cookieSecure: false,
      hlsFetch,
      images: { dir: imgDir, maxMb: 8, enabled: true, fetch: imgFetch },
    });
    try {
      // 1. HlsProxy 重定向后相对 URI 解析
      const dbg = await app.inject({
        method: 'POST',
        url: '/api/admin/ads/debug',
        payload: { url: 'https://cdn-a.test/a.m3u8' },
      });
      expect(dbg.statusCode).toBe(200);
      expect(dbg.json<{ mediaUrl: string; lines: { text: string }[] }>().mediaUrl).toBe(
        'https://cdn-b.test/stream/hd/index.m3u8',
      );
      expect(
        dbg.json<{ lines: { text: string }[] }>().lines.some((l) => l.text === 'https://cdn-b.test/stream/hd/seg0.ts'),
      ).toBe(true);

      // 2. TMDB 拒绝非 http/https 地址
      expect(
        (await app.inject({ method: 'PUT', url: '/api/admin/tmdb', payload: { apiBase: 'file:///etc/passwd' } }))
          .statusCode,
      ).toBe(400);
      expect(
        (await app.inject({ method: 'PUT', url: '/api/admin/tmdb', payload: { imageBase: 'javascript:alert(1)' } }))
          .statusCode,
      ).toBe(400);

      // 3. ImageService 拒绝伪造 Content-Type 的非图片，正常图片返回 nosniff
      const [vFake] = await h.db
        .insert(videos)
        .values({ title: '伪装海报', titleNorm: '伪装海报', poster: 'https://img.test/fake.png' })
        .returning({ id: videos.id });
      const [vReal] = await h.db
        .insert(videos)
        .values({ title: '真实海报', titleNorm: '真实海报', poster: 'https://img.test/real.png' })
        .returning({ id: videos.id });
      expect((await app.inject({ method: 'GET', url: `/api/img/poster/${vFake!.id}` })).statusCode).toBe(404);
      const realRes = await app.inject({ method: 'GET', url: `/api/img/poster/${vReal!.id}` });
      expect(realRes.statusCode).toBe(200);
      expect(realRes.headers['x-content-type-options']).toBe('nosniff');

      // 4. 空 PATCH 不抛 500
      const [src] = await h.db
        .insert(sources)
        .values({ name: '空更新源', apiUrl: 'https://src.test/api.php' })
        .returning({ id: sources.id });
      expect(
        (await app.inject({ method: 'PATCH', url: `/api/admin/sources/${src!.id}`, payload: {} })).statusCode,
      ).toBe(200);
      const ch = await app.inject({
        method: 'POST',
        url: '/api/push/channels',
        payload: { kind: 'webhook', url: 'https://hook.test/send' },
      });
      expect(ch.statusCode).toBe(201);
      expect(
        (await app.inject({ method: 'PATCH', url: `/api/push/channels/${ch.json<{ id: number }>().id}`, payload: {} }))
          .statusCode,
      ).toBe(200);

      // 5. 非法 text/plain JSON 返回 400 而非 500
      const badBeacon = await app.inject({
        method: 'POST',
        url: '/api/history',
        headers: { 'content-type': 'text/plain' },
        payload: '{bad-json',
      });
      expect(badBeacon.statusCode).toBe(400);
    } finally {
      await app.close();
      await h.close();
      rmSync(imgDir, { recursive: true, force: true });
    }
  });
});
