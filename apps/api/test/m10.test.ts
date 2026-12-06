import { randomBytes } from 'node:crypto';
import { deviceLabel } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, sources, userSessions, users, videoSources, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import {
  features,
  MIN_SIMILARITY,
  rankForYou,
  similarity,
  stemOf,
  tokens,
  withoutCommonPeople,
} from '../src/services/recommend.ts';
import { SessionsService } from '../src/services/sessions.ts';
import { base32Decode, base32Encode, hotp, stepAt, verifyTotp } from '../src/services/totp.ts';

// ---------------------------------------------------------------- TOTP

describe('TOTP', () => {
  const rfcSecret = Buffer.from('12345678901234567890', 'ascii');

  it('RFC 6238 附录 B 的 SHA1 测试向量', () => {
    expect(hotp(rfcSecret, stepAt(59_000), 8)).toBe('94287082');
    expect(hotp(rfcSecret, stepAt(1111111109_000), 8)).toBe('07081804');
    expect(hotp(rfcSecret, stepAt(1234567890_000), 8)).toBe('89005924');
    expect(hotp(rfcSecret, stepAt(2000000000_000), 8)).toBe('69279037');
    expect(hotp(rfcSecret, stepAt(59_000))).toBe('287082');
  });

  it('base32 往返；验证码允许前后各差一步，用过的不能再用', () => {
    for (const n of [0, 1, 5, 10, 20, 33]) {
      const b = randomBytes(n);
      expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    }
    expect(base32Encode(rfcSecret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    // 小写、带空格也认
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').equals(rfcSecret)).toBe(true);

    const secret = base32Encode(rfcSecret);
    const t = 1_800_000_000_000;
    const s = stepAt(t);
    const code = (step: number) => hotp(rfcSecret, step);
    expect(verifyTotp(secret, code(s), t)).toBe(s);
    expect(verifyTotp(secret, code(s - 1), t)).toBe(s - 1);
    expect(verifyTotp(secret, code(s + 1), t)).toBe(s + 1);
    expect(verifyTotp(secret, code(s - 2), t)).toBeNull();
    expect(verifyTotp(secret, `${code(s).slice(0, 3)} ${code(s).slice(3)}`, t)).toBe(s);
    expect(verifyTotp(secret, 'abcdef', t)).toBeNull();
    // 防重放：已经用过第 s 步，再用第 s 步或更早的都不行
    expect(verifyTotp(secret, code(s), t, s)).toBeNull();
    expect(verifyTotp(secret, code(s - 1), t, s)).toBeNull();
    expect(verifyTotp(secret, code(s + 1), t, s)).toBe(s + 1);
  });
});

describe('设备名', () => {
  it('从 User-Agent 认出浏览器和系统', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome · Windows');
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari · iPhone');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toMatch(/^Edge/);
    expect(
      deviceLabel(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 MicroMessenger/8.0',
      ),
    ).toMatch(/^微信.*Android/);
    expect(deviceLabel('')).toBeTruthy();
  });
});

// ---------------------------------------------------------------- 登录设备、两步验证（接口）

let now = Date.now();
let handle: DbHandle;
let app: FastifyInstance;

/** 带 cookie 的请求；返回响应、新签发的会话 cookie 和两步验证临时 cookie */
async function call(
  method: string,
  url: string,
  opts: { cookie?: string; pending?: string; body?: unknown; ua?: string; ip?: string } = {},
) {
  const cookies: Record<string, string> = {};
  if (opts.cookie) cookies.vh_session = opts.cookie;
  if (opts.pending) cookies.vh_2fa = opts.pending;
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: opts.body as object | undefined,
    cookies,
    headers: opts.ua ? { 'user-agent': opts.ua } : {},
    remoteAddress: opts.ip ?? '127.0.0.1',
  });
  const get = (name: string) => res.cookies.find((c) => c.name === name)?.value as string | undefined;
  return {
    status: res.statusCode,
    body: res.body ? res.json() : null,
    cookie: get('vh_session'),
    pending: get('vh_2fa'),
  };
}

const ownerVersion = async () =>
  (await handle.db.select({ v: users.sessionVersion }).from(users).where(eq(users.key, 'owner')))[0]!.v;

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
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('登录设备', () => {
  let a = '';

  it('列出每台设备，可以单独退出一台', async () => {
    // 免密码模式下没有设备列表
    expect((await call('GET', '/api/account/sessions')).body).toEqual([]);
    a = (
      await call('POST', '/api/account/password', {
        body: { next: 'owner-pass-1' },
        ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36',
      })
    ).cookie!;
    expect(a.split('.').length).toBeGreaterThanOrEqual(4);

    const iphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const b = (
      await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' }, ua: iphone, ip: '10.0.0.2' })
    ).cookie!;
    const list = (await call('GET', '/api/account/sessions', { cookie: a })).body;
    expect(list).toHaveLength(2);
    const phone = list.find((s: { current: boolean }) => !s.current);
    expect(phone).toMatchObject({ device: 'Safari · iPhone', ip: '10.0.0.2' });
    expect(list.find((s: { current: boolean }) => s.current).device).toBe('Chrome · Windows');

    const out = await call('DELETE', `/api/account/sessions/${phone.id}`, { cookie: a });
    expect(out.body).toEqual({ ok: true, self: false });
    expect((await call('GET', '/api/auth/me', { cookie: b })).body.authenticated).toBe(false);
    expect((await call('GET', '/api/account/sessions', { cookie: b })).status).toBe(401);
    expect((await call('DELETE', `/api/account/sessions/${phone.id}`, { cookie: a })).status).toBe(404);
    expect((await call('GET', '/api/account/sessions', { cookie: a })).body).toHaveLength(1);
  });

  it('旧格式 cookie（没有设备记录）自动补一条记录并换发', async () => {
    const legacy = app.signCookie(`owner.${Date.now() - 1000}.${await ownerVersion()}`);
    const r = await call('GET', '/api/account/sessions', { cookie: legacy });
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(2);
    expect(r.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(r.cookie).toBeTruthy();
    // 换发的新 cookie 带设备记录，接着用
    expect((await call('GET', '/api/account/sessions', { cookie: r.cookie })).body).toHaveLength(2);
  });

  it('“退出其他设备”和改密码：当前设备保持登录', async () => {
    const c = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } })).cookie!;
    const r = await call('POST', '/api/account/logout-others', { cookie: a });
    a = r.cookie!;
    expect((await call('GET', '/api/auth/me', { cookie: c })).body.authenticated).toBe(false);
    const list = (await call('GET', '/api/account/sessions', { cookie: a })).body;
    expect(list).toHaveLength(1);
    expect(list[0].current).toBe(true);

    const d = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } })).cookie!;
    a = (
      await call('POST', '/api/account/password', {
        cookie: a,
        body: { current: 'owner-pass-1', next: 'owner-pass-2' },
      })
    ).cookie!;
    expect((await call('GET', '/api/auth/me', { cookie: d })).body.authenticated).toBe(false);
    expect((await call('GET', '/api/account/sessions', { cookie: a })).body).toHaveLength(1);
  });

  it('退出登录删掉这台设备的记录；过期的记录定期清理', async () => {
    const e = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } })).cookie!;
    expect((await call('GET', '/api/account/sessions', { cookie: a })).body).toHaveLength(2);
    await call('POST', '/api/auth/logout', { cookie: e });
    expect((await call('GET', '/api/account/sessions', { cookie: a })).body).toHaveLength(1);

    let t = Date.now();
    const svc = new SessionsService(handle.db, () => t);
    const id = await svc.create('owner', await ownerVersion(), { ip: '1.2.3.4', userAgent: 'curl/8' });
    const stale = await svc.create('owner', 0, { ip: '1.2.3.4', userAgent: 'curl/8' });
    expect(await svc.cleanup()).toBeGreaterThanOrEqual(1); // 版本号过时的
    t += 31 * 86400_000;
    expect(await svc.cleanup()).toBeGreaterThanOrEqual(2); // 30 天没活动的（包括上面那台）
    const left = await handle.db.select({ id: userSessions.id }).from(userSessions);
    expect(left.map((r) => r.id)).not.toContain(id);
    expect(left.map((r) => r.id)).not.toContain(stale);
  });
});

describe('两步验证', () => {
  let a = '';
  let secret = '';
  let codes: string[] = [];
  const code = (offset = 0) => hotp(base32Decode(secret), stepAt(now) + offset);

  beforeAll(async () => {
    a = (await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } })).cookie!;
  });

  it('开启：先验证密码，扫码后输入验证码确认，拿到 10 个恢复码', async () => {
    expect((await call('GET', '/api/account/2fa', { cookie: a })).body).toMatchObject({ enabled: false });
    const bad = await call('POST', '/api/account/2fa/setup', { cookie: a, body: { password: 'nope' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch('密码不对');

    const setup = await call('POST', '/api/account/2fa/setup', { cookie: a, body: { password: 'owner-pass-2' } });
    secret = setup.body.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.uri).toMatch(new RegExp(`^otpauth://totp/VodHub(:|%3A)owner\\?secret=${secret}&issuer=VodHub`));
    // 还没确认：登录不需要验证码
    expect((await call('GET', '/api/account/2fa', { cookie: a })).body.enabled).toBe(false);

    expect(
      (
        await call('POST', '/api/account/2fa/enable', {
          cookie: a,
          body: { code: String((Number(code()) + 1) % 1e6).padStart(6, '0') },
        })
      ).status,
    ).toBe(400);
    const on = await call('POST', '/api/account/2fa/enable', { cookie: a, body: { code: code() } });
    codes = on.body.codes;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z0-9]{5}-[a-z0-9]{5}$/);
    expect((await call('GET', '/api/account/2fa', { cookie: a })).body).toMatchObject({
      enabled: true,
      recoveryLeft: 10,
    });
    expect((await call('GET', '/api/auth/me', { cookie: a })).body.user.twoFactor).toBe(true);
    // 恢复码和密钥都不明文存库
    const [row] = await handle.db.select().from(users).where(eq(users.key, 'owner'));
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(codes[0]!);
  });

  it('登录：密码对了还要验证码；用过的验证码不能再用', async () => {
    const step1 = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } });
    expect(step1.body).toEqual({ ok: true, twoFactor: true });
    expect(step1.cookie).toBeUndefined();
    expect(step1.pending).toBeTruthy();

    // 没有临时凭证
    expect((await call('POST', '/api/auth/login/2fa', { body: { code: code() } })).status).toBe(401);
    // 开启时用过的那一步不能再用（防重放）
    expect((await call('POST', '/api/auth/login/2fa', { pending: step1.pending, body: { code: code() } })).status).toBe(
      401,
    );
    now += 30_000;
    const ok = await call('POST', '/api/auth/login/2fa', { pending: step1.pending, body: { code: code() } });
    expect(ok.body).toEqual({ ok: true, usedRecovery: false, recoveryLeft: 10 });
    expect(ok.cookie).toBeTruthy();
    expect((await call('GET', '/api/auth/me', { cookie: ok.cookie })).body.authenticated).toBe(true);
    // 同一个验证码再登录一次也不行
    const again = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } });
    expect((await call('POST', '/api/auth/login/2fa', { pending: again.pending, body: { code: code() } })).status).toBe(
      401,
    );
  });

  it('恢复码：用一次就作废', async () => {
    const step1 = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } });
    const ok = await call('POST', '/api/auth/login/2fa', {
      pending: step1.pending,
      body: { code: codes[3]!.toUpperCase().replace('-', ' ') },
    });
    expect(ok.body).toEqual({ ok: true, usedRecovery: true, recoveryLeft: 9 });
    const step2 = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } });
    expect(
      (await call('POST', '/api/auth/login/2fa', { pending: step2.pending, body: { code: codes[3]! } })).status,
    ).toBe(401);
  });

  it('临时凭证 5 分钟后失效；输错验证码计入失败次数', async () => {
    const step1 = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' }, ip: '10.9.9.9' });
    for (let i = 0; i < 4; i++) {
      expect(
        (
          await call('POST', '/api/auth/login/2fa', {
            pending: step1.pending,
            body: { code: '000000' },
            ip: '10.9.9.9',
          })
        ).status,
      ).toBe(401);
    }
    // 第 5 次错误之后锁定，正确的也不行
    expect(
      (await call('POST', '/api/auth/login/2fa', { pending: step1.pending, body: { code: '000001' }, ip: '10.9.9.9' }))
        .status,
    ).toBe(401);
    now += 30_000;
    expect(
      (await call('POST', '/api/auth/login/2fa', { pending: step1.pending, body: { code: code() }, ip: '10.9.9.9' }))
        .status,
    ).toBe(429);
  });

  it('重新生成恢复码要验证码（不能用恢复码）；关闭要密码和验证码', async () => {
    now += 30_000;
    expect((await call('POST', '/api/account/2fa/recovery', { cookie: a, body: { code: codes[5]! } })).status).toBe(
      400,
    );
    const regen = await call('POST', '/api/account/2fa/recovery', { cookie: a, body: { code: code() } });
    expect(regen.body.codes).toHaveLength(10);
    expect((await call('GET', '/api/account/2fa', { cookie: a })).body.recoveryLeft).toBe(10);

    now += 30_000;
    expect(
      (await call('POST', '/api/account/2fa/disable', { cookie: a, body: { password: 'wrong', code: code() } })).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/account/2fa/disable', {
          cookie: a,
          body: { password: 'owner-pass-2', code: regen.body.codes[0] },
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/api/account/2fa', { cookie: a })).body).toMatchObject({
      enabled: false,
      recoveryLeft: 0,
    });
    expect((await call('POST', '/api/auth/login', { body: { password: 'owner-pass-2' } })).body).toEqual({ ok: true });
  });

  it('站长可以关闭成员的两步验证（成员所有设备退出）', async () => {
    const created = await call('POST', '/api/admin/users', {
      cookie: a,
      body: { username: 'alice', password: 'alice-pass-1' },
    });
    expect(created.status).toBe(201);
    const alice = (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-1' } }))
      .cookie!;
    const s = (await call('POST', '/api/account/2fa/setup', { cookie: alice, body: { password: 'alice-pass-1' } })).body
      .secret as string;
    expect(
      (
        await call('POST', '/api/account/2fa/enable', {
          cookie: alice,
          body: { code: hotp(base32Decode(s), stepAt(now)) },
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-1' } })).body.twoFactor,
    ).toBe(true);

    const overview = (await call('GET', '/api/admin/users', { cookie: a })).body;
    const row = overview.users.find((u: { username: string }) => u.username === 'alice');
    expect(row).toMatchObject({ twoFactor: true, sessions: 1 });
    // 成员不能关别人的
    expect((await call('POST', `/api/admin/users/${row.key}/2fa/reset`, { cookie: alice })).status).toBe(403);
    expect((await call('POST', `/api/admin/users/${row.key}/2fa/reset`, { cookie: a })).status).toBe(200);
    expect((await call('GET', '/api/auth/me', { cookie: alice })).body.authenticated).toBe(false);
    expect(
      (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-1' } })).body,
    ).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------- 推荐

describe('推荐打分', () => {
  const f = (
    id: number,
    o: Partial<{
      title: string;
      genres: string;
      actors: string;
      director: string;
      area: string;
      year: number;
      categoryId: number;
    }>,
  ) =>
    features({
      id,
      title: o.title ?? `片${id}`,
      categoryId: o.categoryId ?? 1,
      genres: o.genres ?? null,
      actors: o.actors ?? null,
      director: o.director ?? null,
      area: o.area ?? null,
      year: o.year ?? null,
      rating: null,
    });

  it('拆分类型和人名，去掉“内详”之类的噪音；认出同一部剧的不同季', () => {
    expect([...tokens('剧情,悬疑 / 犯罪')]).toEqual(['剧情', '悬疑', '犯罪']);
    expect([...tokens('张三 李四,内详')]).toEqual(['张三', '李四']);
    expect([...tokens('[导演],【佚名】,[演员甲]')]).toEqual(['演员甲']);
    expect([...tokens('Tom Hanks, Meg Ryan')]).toEqual(['tom hanks', 'meg ryan']);
    expect(tokens(null).size).toBe(0);
    expect(stemOf('雾港来信 第二季')).toBe(stemOf('雾港来信'));
  });

  it('类型、主创、系列越接近越像；只有同分类不够', () => {
    const a = f(1, {
      title: '雾港来信',
      genres: '悬疑,犯罪',
      actors: '张三,李四',
      director: '王导',
      area: '大陆',
      year: 2024,
    });
    const s2 = f(2, { title: '雾港来信 第二季', genres: '悬疑', actors: '张三', area: '大陆', year: 2025 });
    const b = f(3, { genres: '悬疑,犯罪', actors: '李四', director: '赵导', area: '大陆', year: 2023 });
    const c = f(4, { genres: '爱情,喜剧', actors: '某某', area: '大陆', year: 2024 });
    expect(similarity(a, s2)).toBeGreaterThan(similarity(a, b));
    expect(similarity(a, b)).toBeGreaterThanOrEqual(MIN_SIMILARITY);
    expect(similarity(a, c)).toBeLessThan(MIN_SIMILARITY);
    expect(similarity(a, b)).toBeCloseTo(similarity(b, a));
  });

  it('出现在太多影片上的人名（占位符）不算共同主创', () => {
    const pool = Array.from({ length: 20 }, (_, i) => f(100 + i, { actors: `演员甲,真人${i}`, categoryId: 1 }));
    const target = f(1, { actors: '演员甲,真人3', categoryId: 1 });
    const before = pool.filter((c) => similarity(target, c) >= MIN_SIMILARITY).length;
    expect(before).toBe(20);
    const { probe, pool: p2 } = withoutCommonPeople([{ f: target }], pool);
    const after = p2.filter((c) => similarity(probe[0]!.f, c) >= MIN_SIMILARITY).map((c) => c.id);
    // 只剩真正有共同演员的那一部
    expect(after).toEqual([103]);
    // 小片库里出现不多的人名照常算
    const small = withoutCommonPeople([{ f: target }], pool.slice(0, 6));
    expect(small.probe[0]!.f.people.has('演员甲')).toBe(true);
  });

  it('为你推荐：同一部剧只推一季，同一个理由最多 3 部', () => {
    const seed = f(1, { title: '雾港来信', genres: '悬疑,犯罪', actors: '张三' });
    const pool = [
      f(10, { title: '长夜 第一季', genres: '悬疑,犯罪' }),
      f(11, { title: '长夜 第二季', genres: '悬疑,犯罪' }),
      f(12, { genres: '悬疑,犯罪' }),
      f(13, { genres: '悬疑,犯罪' }),
      f(14, { genres: '悬疑,犯罪' }),
      f(15, { genres: '爱情' }),
    ];
    const out = rankForYou([{ f: seed, weight: 1, kind: 'fav' }], pool, 10);
    expect(out).toHaveLength(3);
    expect(out.filter((x) => x.f.stem === stemOf('长夜')).length).toBeLessThanOrEqual(1);
    expect(out.map((x) => x.f.id)).not.toContain(15);
  });
});

describe('相似影片和为你推荐（接口）', () => {
  let cookie = '';
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    cookie = (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-1' } })).cookie!;
    const [tv] = await handle.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
    const [src] = await handle.db
      .insert(sources)
      .values({ name: '测试源', apiUrl: 'http://example.invalid/api' })
      .returning({ id: sources.id });
    const add = async (
      key: string,
      v: { title: string; genres: string; actors: string; director?: string; year: number },
      withSource = true,
    ) => {
      const [row] = await handle.db
        .insert(videos)
        .values({ ...v, titleNorm: v.title.replace(/\s+/g, ''), area: '大陆', categoryId: tv!.id, latestEp: 10 })
        .returning({ id: videos.id });
      ids[key] = row!.id;
      if (withSource)
        await handle.db
          .insert(videoSources)
          .values({ videoId: row!.id, sourceId: src!.id, remoteVodId: key, remoteTitle: v.title });
    };
    await add('a', { title: '雾港来信', genres: '悬疑,犯罪', actors: '张三,李四', director: '王导', year: 2024 });
    await add('a2', { title: '雾港来信 第二季', genres: '悬疑', actors: '张三', year: 2025 });
    await add('b', { title: '暗河', genres: '悬疑,犯罪', actors: '李四', director: '赵导', year: 2023 });
    await add('c', { title: '甜蜜生活', genres: '爱情,喜剧', actors: '某某', year: 2024 });
    await add('d', { title: '暗流', genres: '悬疑,犯罪', actors: '李四', year: 2024 }, false);
  });

  it('相似影片：不含自己、不像的和没有可用线路的', async () => {
    const r = await call('GET', `/api/videos/${ids.a}/similar`, { cookie });
    expect(r.status).toBe(200);
    const got = r.body.map((v: { id: number }) => v.id);
    expect(got[0]).toBe(ids.a2);
    expect(got).toContain(ids.b);
    expect(got).not.toContain(ids.a);
    expect(got).not.toContain(ids.c);
    expect(got).not.toContain(ids.d);
    expect((await call('GET', '/api/videos/999999/similar', { cookie })).body).toEqual([]);
  });

  it('为你推荐：按收藏 / 在追 / 看过的影片推荐，并说明理由；不推已经看过的', async () => {
    expect((await call('GET', '/api/recommend', { cookie })).body).toEqual([]);
    expect((await call('PUT', `/api/favorites/${ids.a}`, { cookie })).status).toBe(200);
    const r = (await call('GET', '/api/recommend', { cookie })).body;
    expect(r.map((x: { video: { id: number } }) => x.video.id)).toEqual(expect.arrayContaining([ids.a2, ids.b]));
    expect(r.every((x: { reason: string }) => x.reason === '收藏了《雾港来信》')).toBe(true);
    expect(r.map((x: { video: { id: number } }) => x.video.id)).not.toContain(ids.a);

    // 看过的不再推荐（保存进度后缓存失效）
    expect(
      (
        await call('POST', '/api/history', {
          cookie,
          body: { videoId: ids.b, epKey: 'n1', epLabel: '第1集', lineId: null, positionSec: 1200, durationSec: 2400 },
        })
      ).status,
    ).toBe(200);
    const r2 = (await call('GET', '/api/recommend', { cookie })).body;
    expect(r2.map((x: { video: { id: number } }) => x.video.id)).not.toContain(ids.b);
  });
});
