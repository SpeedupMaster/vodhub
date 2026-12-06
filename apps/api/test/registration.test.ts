import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';

let handle: DbHandle;
let app: FastifyInstance;

async function call(method: string, url: string, opts: { cookie?: string; body?: unknown; ip?: string } = {}) {
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: opts.body as object | undefined,
    cookies: opts.cookie ? { vh_session: opts.cookie } : undefined,
    remoteAddress: opts.ip,
  });
  const set = res.cookies.find((c) => c.name === 'vh_session');
  return { status: res.statusCode, body: res.body ? res.json() : null, cookie: set?.value as string | undefined };
}

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  app = await buildApp({ db: handle.db, sitePassword: '', cookieSecret: 'r'.repeat(32), cookieSecure: false });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('站点用户注册开关与任务路由', () => {
  let ownerCookie = '';
  let memberCookie = '';

  it('免密码模式下 registrationOpen 为 false，禁止开启注册且不能免邀请码注册', async () => {
    const me = await call('GET', '/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.registrationOpen).toBe(false);

    const openTry = await call('PUT', '/api/admin/users/registration', { body: { enabled: true } });
    expect(openTry.status).toBe(400);

    const closeTry = await call('PUT', '/api/admin/users/registration', { body: { enabled: false } });
    expect(closeTry.status).toBe(200);
    expect(closeTry.body).toEqual({ enabled: false });

    const reg = await call('POST', '/api/auth/register', { body: { username: 'guest1', password: 'password-123' } });
    expect(reg.status).toBe(400);
  });

  it('登录模式下默认关闭开放注册，未开启时免邀请码注册返回 403', async () => {
    const set = await call('POST', '/api/account/password', { body: { next: 'owner-pass-9' } });
    expect(set.status).toBe(200);
    ownerCookie = set.cookie!;

    const me = await call('GET', '/api/auth/me');
    expect(me.body.authRequired).toBe(true);
    expect(me.body.registrationOpen).toBe(false);

    const usersRes = await call('GET', '/api/admin/users', { cookie: ownerCookie });
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.registrationOpen).toBe(false);

    const blocked = await call('POST', '/api/auth/register', {
      body: { username: 'bob', password: 'bob-password-1' },
      ip: '10.0.0.10',
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/未开放注册/);
  });

  it('管理员开启注册后，访客可免邀请码注册普通成员并自动登录，成员无权修改开关', async () => {
    const enable = await call('PUT', '/api/admin/users/registration', { cookie: ownerCookie, body: { enabled: true } });
    expect(enable.status).toBe(200);
    expect(enable.body).toEqual({ enabled: true });

    const me = await call('GET', '/api/auth/me');
    expect(me.body.registrationOpen).toBe(true);

    const reg = await call('POST', '/api/auth/register', {
      body: { username: 'Bob', password: 'bob-password-1', displayName: '鲍勃' },
      ip: '10.0.0.11',
    });
    expect(reg.status).toBe(201);
    expect(reg.cookie).toBeTruthy();
    memberCookie = reg.cookie!;

    const bobMe = await call('GET', '/api/auth/me', { cookie: memberCookie });
    expect(bobMe.body.user).toMatchObject({ username: 'bob', displayName: '鲍勃', role: 'user', owner: false });

    // 重复用户名拒绝
    const dup = await call('POST', '/api/auth/register', {
      body: { username: 'bob', password: 'another-pass-1' },
      ip: '10.0.0.12',
    });
    expect(dup.status).toBe(400);

    // 普通成员无权修改注册开关
    const forbidden = await call('PUT', '/api/admin/users/registration', {
      cookie: memberCookie,
      body: { enabled: false },
    });
    expect(forbidden.status).toBe(403);
  });

  it('同 IP 开放注册限流生效，关闭注册后立即拦截', async () => {
    const floodIp = '10.0.0.20';
    for (let i = 1; i <= 5; i++) {
      const r = await call('POST', '/api/auth/register', {
        body: { username: `flood${i}`, password: 'password-123' },
        ip: floodIp,
      });
      expect(r.status).toBe(201);
    }
    const sixth = await call('POST', '/api/auth/register', {
      body: { username: 'flood6', password: 'password-123' },
      ip: floodIp,
    });
    expect(sixth.status).toBe(429);

    const close = await call('PUT', '/api/admin/users/registration', { cookie: ownerCookie, body: { enabled: false } });
    expect(close.status).toBe(200);
    expect(close.body).toEqual({ enabled: false });

    const blockedAfter = await call('POST', '/api/auth/register', {
      body: { username: 'lateuser', password: 'password-123' },
      ip: '10.0.0.21',
    });
    expect(blockedAfter.status).toBe(403);
  });

  it('并发开放注册不会绕过同 IP 限流，且重复失败（枚举用户名）会被限流', async () => {
    const reopen = await call('PUT', '/api/admin/users/registration', { cookie: ownerCookie, body: { enabled: true } });
    expect(reopen.status).toBe(200);

    // 8 个并发开放注册请求来自同一 IP：最多成功 5 个，其余返回 429
    const burstIp = '10.0.0.30';
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        call('POST', '/api/auth/register', {
          body: { username: `burst${idx + 1}`, password: 'password-123' },
          ip: burstIp,
        }),
      ),
    );
    const createdCount = burst.filter((r) => r.status === 201).length;
    const limitedCount = burst.filter((r) => r.status === 429).length;
    expect(createdCount).toBe(5);
    expect(limitedCount).toBe(3);

    // 连续提交已存在用户名尝试枚举：5 次失败后第 6 次触发 429
    const enumIp = '10.0.0.31';
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/api/auth/register', {
        body: { username: 'bob', password: 'password-123' },
        ip: enumIp,
      });
      expect(r.status).toBe(400);
    }
    const blockedEnum = await call('POST', '/api/auth/register', {
      body: { username: 'brandnewuser', password: 'password-123' },
      ip: enumIp,
    });
    expect(blockedEnum.status).toBe(429);

    await call('PUT', '/api/admin/users/registration', { cookie: ownerCookie, body: { enabled: false } });
  });

  it('失败的后台任务待办指向 /admin（而非 /admin/system）', async () => {
    app.tasks.register({
      name: 'test-fail-task',
      label: '测试失败任务',
      intervalMin: 60,
      firstDelayMs: 60_000,
      async run() {
        throw new Error('模拟故障');
      },
    });
    await app.tasks.runNow('test-fail-task');
    const dash = await call('GET', '/api/admin/dashboard', { cookie: ownerCookie });
    expect(dash.status).toBe(200);
    const taskTodo = dash.body.todos.find(
      (t: { kind: string; task?: string }) => t.kind === 'task' && t.task === 'test-fail-task',
    );
    expect(taskTodo).toBeTruthy();
    expect(taskTodo.href).toBe('/admin');
  });
});
