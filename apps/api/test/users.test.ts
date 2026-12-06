import { addDays, isoWeekday, zonedDate, zonedHm, zonedTimeToUtc } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { notifications, subscriptions, users, videos, watchHistory } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import type { MailMessage } from '../src/notify/mail.ts';
import { inQuietHours, latestDigestDue } from '../src/notify/service.ts';
import { CalendarService } from '../src/services/calendar.ts';
import { hashPassword, verifyPassword } from '../src/services/users.ts';

const sent: MailMessage[] = [];
const mailTransport = () => ({
  async sendMail(m: MailMessage) {
    if (m.to.startsWith('fail')) throw new Error('550 mailbox unavailable');
    sent.push(m);
  },
});

let handle: DbHandle;
let app: FastifyInstance;
let videoId: number;

/** 带 cookie 的请求；返回响应和新签发的 cookie */
async function call(method: string, url: string, opts: { cookie?: string; body?: unknown } = {}) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: opts.body as object | undefined,
    cookies: opts.cookie ? { vh_session: opts.cookie } : undefined,
  });
  const set = res.cookies.find((c) => c.name === 'vh_session');
  return { status: res.statusCode, body: res.body ? res.json() : null, cookie: set?.value as string | undefined };
}

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  const [v] = await handle.db
    .insert(videos)
    .values({ title: '长河', titleNorm: '长河', latestEp: 3 })
    .returning({ id: videos.id });
  videoId = v!.id;
  app = await buildApp({
    db: handle.db,
    sitePassword: '',
    cookieSecret: 'x'.repeat(32),
    cookieSecure: false,
    mailTransport,
  });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('时区工具', () => {
  it('按时区换算日期、时刻和当地时间', () => {
    const t = Date.UTC(2026, 10, 22, 20, 30); // 周日 20:30 UTC
    expect(zonedDate(t, 'Asia/Tokyo')).toBe('2026-11-23');
    expect(zonedHm(t, 'Asia/Tokyo')).toBe('05:30');
    expect(zonedDate(t, 'America/New_York')).toBe('2026-11-22');
    expect(zonedTimeToUtc('2026-11-23', 5 * 60 + 30, 'Asia/Tokyo')).toBe(t);
    // 夏令时（纽约 3 月 8 日 02:00 跳到 03:00）
    expect(zonedTimeToUtc('2026-07-01', 9 * 60, 'America/New_York')).toBe(Date.UTC(2026, 6, 1, 13));
    expect(zonedTimeToUtc('2026-12-01', 9 * 60, 'America/New_York')).toBe(Date.UTC(2026, 11, 1, 14));
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(isoWeekday('2026-11-22')).toBe(7);
    expect(isoWeekday('2026-11-23')).toBe(1);
  });

  it('免打扰和每日汇总按用户时区计算', () => {
    const t = Date.UTC(2026, 10, 22, 15, 30); // 东京 00:30，伦敦 15:30
    const quiet = { quietEnabled: true, quietStart: '23:00', quietEnd: '08:00' };
    expect(inQuietHours(quiet, t, 'Asia/Tokyo')).toBe(true);
    expect(inQuietHours(quiet, t, 'Europe/London')).toBe(false);
    // 东京 20:00 的汇总：当前东京 00:30，最近一次是“昨天” 20:00 = 11:00 UTC
    expect(latestDigestDue('20:00', t, 'Asia/Tokyo')).toBe(Date.UTC(2026, 10, 22, 11));
    expect(latestDigestDue('20:00', t, 'Europe/London')).toBe(Date.UTC(2026, 10, 21, 20));
  });

  it('更新日历的“本周”按用户时区', async () => {
    const t = Date.UTC(2026, 10, 22, 20, 30);
    const cal = new CalendarService(handle.db, () => t);
    const tokyo = await cal.week('owner', 'all', 0, 'Asia/Tokyo');
    const ny = await cal.week('owner', 'all', 0, 'America/New_York');
    expect(tokyo.days[0]!.date).toBe('2026-11-23');
    expect(tokyo.days.find((d) => d.today)?.date).toBe('2026-11-23');
    expect(ny.days[0]!.date).toBe('2026-11-16');
    expect(ny.days.find((d) => d.today)?.date).toBe('2026-11-22');
  });

  it('scrypt 密码哈希', async () => {
    const h = await hashPassword('correct horse');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong horse', h)).toBe(false);
  });
});

describe('多用户', () => {
  let ownerCookie = '';
  let aliceCookie = '';

  it('免密码模式：访问者就是站长；不能手动添加成员', async () => {
    const me = await call('GET', '/api/auth/me');
    expect(me.body).toMatchObject({
      authenticated: true,
      authRequired: false,
      user: { key: 'owner', role: 'admin', owner: true, hasPassword: false },
    });
    expect((await call('GET', '/api/admin/users')).status).toBe(200);
    const created = await call('POST', '/api/admin/users', { body: { username: 'alice', password: 'alice-pass-1' } });
    expect(created.status).toBe(400);
  });

  it('站长设置密码后进入登录模式', async () => {
    expect((await call('POST', '/api/account/password', { body: { next: 'short' } })).status).toBe(400);
    const set = await call('POST', '/api/account/password', { body: { next: 'owner-pass-1' } });
    expect(set.status).toBe(200);
    expect(set.cookie).toBeTruthy();
    ownerCookie = set.cookie!;
    expect((await call('GET', '/api/home')).status).toBe(401);
    expect((await call('GET', '/api/home', { cookie: ownerCookie })).status).toBe(200);

    expect((await call('POST', '/api/auth/login', { body: { username: 'owner', password: 'nope-nope' } })).status).toBe(
      401,
    );
    // 用户名留空 = 站长（兼容旧的只输密码）
    const login = await call('POST', '/api/auth/login', { body: { password: 'owner-pass-1' } });
    expect(login.status).toBe(200);
    expect((await call('GET', '/api/auth/me', { cookie: login.cookie })).body.user.username).toBe('owner');
  });

  it('管理员手动添加成员（指定密码与自动生成密码）；成员不能进后台，数据互相隔离', async () => {
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: ownerCookie,
          body: { username: 'Owner', password: 'alice-pass-1' },
        })
      ).body.error,
    ).toMatch('已经有人用了');
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: ownerCookie,
          body: { username: '-bad', password: 'alice-pass-1' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call('POST', '/api/admin/users', { cookie: ownerCookie, body: { username: 'shortpw', password: '123' } }))
        .status,
    ).toBe(400);

    // 指定密码创建成员
    const created = await call('POST', '/api/admin/users', {
      cookie: ownerCookie,
      body: { username: 'Alice', password: 'alice-pass-1', displayName: '爱丽丝' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      user: { username: 'alice', displayName: '爱丽丝', role: 'user', owner: false },
      generatedPassword: null,
    });
    expect(created.body.user.key).toMatch(/^u_/);

    // 留空密码自动生成临时密码并能登录
    const autoCreated = await call('POST', '/api/admin/users', {
      cookie: ownerCookie,
      body: { username: 'bob', displayName: '鲍勃' },
    });
    expect(autoCreated.status).toBe(201);
    expect(autoCreated.body.generatedPassword).toHaveLength(12);
    const bobLogin = await call('POST', '/api/auth/login', {
      body: { username: 'bob', password: autoCreated.body.generatedPassword },
    });
    expect(bobLogin.status).toBe(200);
    expect(
      (await call('DELETE', `/api/admin/users/${autoCreated.body.user.key}`, { cookie: ownerCookie })).status,
    ).toBe(200);

    const aliceLogin = await call('POST', '/api/auth/login', { body: { username: 'Alice', password: 'alice-pass-1' } });
    expect(aliceLogin.status).toBe(200);
    aliceCookie = aliceLogin.cookie!;

    const me = (await call('GET', '/api/auth/me', { cookie: aliceCookie })).body;
    expect(me.user).toMatchObject({ username: 'alice', displayName: '爱丽丝', role: 'user', owner: false });
    expect(me.user.key).toMatch(/^u_/);
    expect((await call('GET', '/api/admin/sources', { cookie: aliceCookie })).status).toBe(403);
    expect((await call('GET', '/api/home', { cookie: aliceCookie })).status).toBe(200);

    // 追剧和观看记录各是各的
    expect((await call('PUT', `/api/follows/${videoId}`, { cookie: aliceCookie, body: {} })).status).toBe(200);
    const aliceKey = me.user.key as string;
    const subs = await handle.db.select().from(subscriptions);
    expect(subs.map((s) => s.userKey)).toEqual([aliceKey]);
    expect((await call('GET', '/api/following', { cookie: ownerCookie })).body.items).toHaveLength(0);
    expect((await call('GET', '/api/following', { cookie: aliceCookie })).body.items).toHaveLength(1);

    const overview = (await call('GET', '/api/admin/users', { cookie: ownerCookie })).body;
    expect(overview.users.map((u: { username: string }) => u.username)).toEqual(['owner', 'alice']);
    expect(overview.users[1]).toMatchObject({ follows: 1, invitedBy: '站长' });
  });

  it('改时区、改用户名', async () => {
    expect((await call('PATCH', '/api/account', { cookie: aliceCookie, body: { timezone: 'Mars/Base' } })).status).toBe(
      400,
    );
    const r = await call('PATCH', '/api/account', {
      cookie: aliceCookie,
      body: { timezone: 'Asia/Tokyo', displayName: 'Alice' },
    });
    expect(r.body).toMatchObject({ timezone: 'Asia/Tokyo', timezoneSet: true, displayName: 'Alice' });
    expect((await call('GET', '/api/push/setup', { cookie: aliceCookie })).body.timezone).toBe('Asia/Tokyo');
    expect((await call('PATCH', '/api/account', { cookie: aliceCookie, body: { username: 'owner' } })).status).toBe(
      400,
    );
  });

  it('改密码后其他设备退出；停用、重置密码、删除账号', async () => {
    const other = (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-1' } }))
      .cookie!;
    expect(
      (
        await call('POST', '/api/account/password', {
          cookie: aliceCookie,
          body: { current: 'wrong-pass', next: 'alice-pass-2' },
        })
      ).status,
    ).toBe(400);
    const changed = await call('POST', '/api/account/password', {
      cookie: aliceCookie,
      body: { current: 'alice-pass-1', next: 'alice-pass-2' },
    });
    expect(changed.status).toBe(200);
    aliceCookie = changed.cookie!;
    expect((await call('GET', '/api/home', { cookie: other })).status).toBe(401);
    expect((await call('GET', '/api/home', { cookie: aliceCookie })).status).toBe(200);

    const key = (await call('GET', '/api/auth/me', { cookie: aliceCookie })).body.user.key as string;
    // 管理接口不能改站长、不能改自己；空 PATCH 不报错
    expect(
      (await call('PATCH', '/api/admin/users/owner', { cookie: ownerCookie, body: { disabled: true } })).status,
    ).toBe(400);
    expect((await call('PATCH', `/api/admin/users/${key}`, { cookie: ownerCookie, body: {} })).status).toBe(200);

    expect(
      (await call('PATCH', `/api/admin/users/${key}`, { cookie: ownerCookie, body: { disabled: true } })).status,
    ).toBe(200);
    expect((await call('GET', '/api/home', { cookie: aliceCookie })).status).toBe(401);
    const blocked = await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-2' } });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch('停用');
    await call('PATCH', `/api/admin/users/${key}`, { cookie: ownerCookie, body: { disabled: false } });

    const reset = await call('POST', `/api/admin/users/${key}/password`, { cookie: ownerCookie, body: {} });
    expect(reset.body.password).toHaveLength(12);
    expect(
      (await call('POST', '/api/auth/login', { body: { username: 'alice', password: 'alice-pass-2' } })).status,
    ).toBe(401);
    expect(
      (await call('POST', '/api/auth/login', { body: { username: 'ALICE', password: reset.body.password } })).status,
    ).toBe(200);

    await handle.db
      .insert(watchHistory)
      .values({ userKey: key, videoId, epKey: 'n1', epLabel: '第1集', positionSec: 10, durationSec: 100 });
    expect((await call('DELETE', `/api/admin/users/${key}`, { cookie: ownerCookie })).status).toBe(200);
    expect(await handle.db.select().from(watchHistory).where(eq(watchHistory.userKey, key))).toHaveLength(0);
    expect(await handle.db.select().from(subscriptions).where(eq(subscriptions.userKey, key))).toHaveLength(0);
    expect(await handle.db.select().from(users).where(eq(users.key, key))).toHaveLength(0);
  });

  it('只有站长能任免管理员；系统告警只发给管理员', async () => {
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: ownerCookie,
          body: { username: 'carol', password: 'carol-pass-1' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: ownerCookie,
          body: { username: 'dave', password: 'dave-pass-12' },
        })
      ).status,
    ).toBe(201);
    const carol = (await call('POST', '/api/auth/login', { body: { username: 'carol', password: 'carol-pass-1' } }))
      .cookie!;
    const dave = (await call('POST', '/api/auth/login', { body: { username: 'dave', password: 'dave-pass-12' } }))
      .cookie!;
    const carolKey = (await call('GET', '/api/auth/me', { cookie: carol })).body.user.key as string;
    const daveKey = (await call('GET', '/api/auth/me', { cookie: dave })).body.user.key as string;

    expect(
      (await call('PATCH', `/api/admin/users/${carolKey}`, { cookie: ownerCookie, body: { role: 'admin' } })).status,
    ).toBe(200);
    expect((await call('GET', '/api/admin/sources', { cookie: carol })).status).toBe(200);
    // 管理员 carol 不能创建管理员、不能提拔别人
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: carol,
          body: { username: 'frank', password: 'frank-pass-1', role: 'admin' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call('PATCH', `/api/admin/users/${daveKey}`, { cookie: carol, body: { role: 'admin' } })).status,
    ).toBe(403);
    // 但可以停用普通成员
    expect(
      (await call('PATCH', `/api/admin/users/${daveKey}`, { cookie: carol, body: { disabled: true } })).status,
    ).toBe(200);

    expect((await app.notify.usersWith('systemAlert')).sort()).toEqual([carolKey, 'owner'].sort());
    expect(await app.notify.usersWith('lineAlert')).toEqual([]);
    await call('PUT', '/api/push/prefs', { cookie: carol, body: { systemAlert: false, lineAlert: true } });
    expect(await app.notify.usersWith('systemAlert')).toEqual(['owner']);
    expect(await app.notify.usersWith('lineAlert')).toEqual([carolKey]);
  });

  it('邮件推送：站长配置 SMTP，用户添加邮箱', async () => {
    // 没配置时不能添加
    expect(
      (await call('POST', '/api/push/email', { cookie: ownerCookie, body: { address: 'me@example.com' } })).status,
    ).toBe(400);
    expect(
      (
        await call('PUT', '/api/admin/smtp', {
          cookie: ownerCookie,
          body: { host: 'smtp.example.com', port: 465, security: 'tls', from: 'not-an-email' },
        })
      ).status,
    ).toBe(400);
    const saved = await call('PUT', '/api/admin/smtp', {
      cookie: ownerCookie,
      body: {
        host: 'smtp.example.com',
        port: 465,
        security: 'tls',
        user: 'bot@example.com',
        pass: 's3cret',
        from: 'VodHub <bot@example.com>',
      },
    });
    expect(saved.body).toMatchObject({ configured: true, hasPassword: true, from: 'VodHub <bot@example.com>' });
    expect(JSON.stringify(saved.body)).not.toContain('s3cret');
    expect((await call('GET', '/api/admin/system', { cookie: ownerCookie })).body.smtp.configured).toBe(true);

    expect(
      (await call('POST', '/api/admin/smtp/test', { cookie: ownerCookie, body: { to: 'admin@example.com' } })).status,
    ).toBe(200);
    expect(sent.at(-1)).toMatchObject({
      to: 'admin@example.com',
      subject: 'VodHub 测试邮件',
      from: 'VodHub <bot@example.com>',
    });
    const failed = await call('POST', '/api/admin/smtp/test', {
      cookie: ownerCookie,
      body: { to: 'fail@example.com' },
    });
    expect(failed.status).toBe(400);
    expect(failed.body.error).toMatch('550');
    expect((await call('GET', '/api/admin/system', { cookie: ownerCookie })).body.smtp.lastError).toMatch('550');

    expect((await call('POST', '/api/push/email', { cookie: ownerCookie, body: { address: 'not mail' } })).status).toBe(
      400,
    );
    const ch = await call('POST', '/api/push/email', { cookie: ownerCookie, body: { address: 'owner@example.com' } });
    expect(ch.status).toBe(201);
    expect(ch.body).toMatchObject({ kind: 'email', summary: 'o***@example.com', verified: false });
    // 添加后先发验证码，验证前不能发测试、也不推送
    const mail = sent.at(-1)!;
    expect(mail.to).toBe('owner@example.com');
    const code = /(\d{6})/.exec(mail.subject)![1]!;
    expect(mail.text).toContain(code);
    expect(
      (await call('POST', `/api/push/channels/${ch.body.id}/test`, { cookie: ownerCookie, body: {} })).status,
    ).toBe(400);
    expect(
      (await call('POST', `/api/push/channels/${ch.body.id}/resend`, { cookie: ownerCookie, body: {} })).status,
    ).toBe(400); // 1 分钟内不能重发
    const wrong = code === '000000' ? '111111' : '000000';
    expect(
      (await call('POST', `/api/push/channels/${ch.body.id}/verify`, { cookie: ownerCookie, body: { code: wrong } }))
        .status,
    ).toBe(400);
    const ok = await call('POST', `/api/push/channels/${ch.body.id}/verify`, { cookie: ownerCookie, body: { code } });
    expect(ok.body).toMatchObject({ id: ch.body.id, verified: true });
    // 别人的渠道不能验证
    expect((await call('POST', `/api/push/channels/${ch.body.id}/verify`, { body: { code } })).status).toBe(401);
    // 同一个已验证邮箱再添加一次，直接返回已有渠道
    const again = await call('POST', '/api/push/email', {
      cookie: ownerCookie,
      body: { address: 'Owner@Example.com' },
    });
    expect(again.body).toMatchObject({ id: ch.body.id, verified: true });

    const test = await call('POST', `/api/push/channels/${ch.body.id}/test`, { cookie: ownerCookie, body: {} });
    expect(test.body).toEqual({ ok: true, error: null });
    expect(sent.at(-1)!.to).toBe('owner@example.com');

    // 通知会发到邮箱
    const before = sent.length;
    await app.notify.notify({ userKey: 'owner', kind: 'episode', title: '长河 更新到第 4 集', href: `/v/${videoId}` });
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ subject: '长河 更新到第 4 集' });
    const [n] = await handle.db.select().from(notifications).where(eq(notifications.userKey, 'owner'));
    expect(n!.deliveredVia).toContain('邮件');

    // 成员看不到 SMTP 设置
    expect(
      (
        await call('POST', '/api/admin/users', {
          cookie: ownerCookie,
          body: { username: 'erin', password: 'erin-pass-12' },
        })
      ).status,
    ).toBe(201);
    const erin = (await call('POST', '/api/auth/login', { body: { username: 'erin', password: 'erin-pass-12' } }))
      .cookie!;
    expect((await call('PUT', '/api/admin/smtp', { cookie: erin, body: {} })).status).toBe(403);
    expect((await call('GET', '/api/push/setup', { cookie: erin })).body.email.configured).toBe(true);
  });

  it('找回密码：验证码发到验证过的邮箱，重置后其他设备退出', async () => {
    let ip = 0;
    /** 每次换一个 IP，避免撞上登录失败限流 */
    const anon = async (url: string, payload: object, remoteAddress = `10.0.0.${++ip}`) => {
      const res = await app.inject({ method: 'POST', url, payload, remoteAddress });
      return {
        status: res.statusCode,
        body: res.json(),
        cookie: res.cookies.find((c) => c.name === 'vh_session')?.value,
      };
    };
    expect((await call('GET', '/api/auth/me')).body.recovery).toBe(true);

    // 不存在的账号、没验证邮箱的账号：同样返回 ok，但不发邮件
    const before = sent.length;
    expect((await anon('/api/auth/forgot', { login: 'nobody' })).body).toEqual({ ok: true });
    expect((await anon('/api/auth/forgot', { login: 'erin' })).body).toEqual({ ok: true });
    expect((await anon('/api/auth/forgot', { login: 'someone@example.com' })).body).toEqual({ ok: true });
    expect(sent.length).toBe(before);

    // 用邮箱找回
    expect((await anon('/api/auth/forgot', { login: 'OWNER@example.com' })).body).toEqual({ ok: true });
    expect(sent.length).toBe(before + 1);
    const mail = sent.at(-1)!;
    expect(mail.to).toBe('owner@example.com');
    expect(mail.text).toContain('owner');
    const code = /(\d{6})/.exec(mail.subject)![1]!;
    // 1 分钟内再申请不重复发
    await anon('/api/auth/forgot', { login: 'owner' });
    expect(sent.length).toBe(before + 1);

    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await anon('/api/auth/reset', { login: 'owner', code: wrong, password: 'brand-new-pass' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch('验证码');
    expect((await anon('/api/auth/reset', { login: 'owner', code, password: 'short' })).status).toBe(400);
    // 验证码属于站长，拿去重置别人的账号不行
    expect((await anon('/api/auth/reset', { login: 'erin', code, password: 'brand-new-pass' })).status).toBe(400);

    const done = await anon('/api/auth/reset', { login: 'owner', code, password: 'brand-new-pass' });
    expect(done.status).toBe(200);
    expect(done.cookie).toBeTruthy();
    expect((await call('GET', '/api/home', { cookie: ownerCookie })).status).toBe(401); // 旧 cookie 失效
    expect((await call('GET', '/api/auth/me', { cookie: done.cookie })).body.user.key).toBe('owner');
    expect((await anon('/api/auth/reset', { login: 'owner', code, password: 'another-pass-1' })).status).toBe(400); // 用过就失效
    expect((await anon('/api/auth/login', { username: 'owner', password: 'brand-new-pass' })).status).toBe(200);
    ownerCookie = done.cookie!;

    // 每次申请都计入 IP 限流
    for (let i = 0; i < 5; i++) await anon('/api/auth/forgot', { login: 'nobody' }, '10.9.9.9');
    expect((await anon('/api/auth/forgot', { login: 'nobody' }, '10.9.9.9')).status).toBe(429);
  });
});

describe('SITE_PASSWORD 与找回站长密码', () => {
  it('站长没设密码时用 SITE_PASSWORD；设置后旧密码失效；RESET_OWNER_PASSWORD 恢复', async () => {
    const h = await openDb('memory:');
    await h.migrate();
    const site = 'site-pass-123';
    const build = (reset = false) =>
      buildApp({
        db: h.db,
        sitePassword: site,
        cookieSecret: 'z'.repeat(32),
        cookieSecure: false,
        resetOwnerPassword: reset,
      });
    let a = await build();
    try {
      const login = await a.inject({ method: 'POST', url: '/api/auth/login', payload: { password: site } });
      expect(login.statusCode).toBe(200);
      const cookie = login.cookies.find((c) => c.name === 'vh_session')!.value;
      // 旧格式 cookie（M5 及以前，没有版本号）仍然有效
      const legacy = a.signCookie(`owner.${Date.now()}`);
      expect((await a.inject({ method: 'GET', url: '/api/home', cookies: { vh_session: legacy } })).statusCode).toBe(
        200,
      );

      const bad = await a.inject({
        method: 'POST',
        url: '/api/account/password',
        payload: { current: 'nope', next: 'own-pass-123' },
        cookies: { vh_session: cookie },
      });
      expect(bad.statusCode).toBe(400);
      const ok = await a.inject({
        method: 'POST',
        url: '/api/account/password',
        payload: { current: site, next: 'own-pass-123' },
        cookies: { vh_session: cookie },
      });
      expect(ok.statusCode).toBe(200);
      expect((await a.inject({ method: 'POST', url: '/api/auth/login', payload: { password: site } })).statusCode).toBe(
        401,
      );
      expect(
        (
          await a.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { username: 'owner', password: 'own-pass-123' },
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await a.close();
    }
    a = await build(true);
    try {
      expect((await a.inject({ method: 'POST', url: '/api/auth/login', payload: { password: site } })).statusCode).toBe(
        200,
      );
      expect(
        (await a.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'own-pass-123' } })).statusCode,
      ).toBe(401);
    } finally {
      await a.close();
      await h.close();
    }
  });
});
