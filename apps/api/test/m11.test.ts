import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { openDb, type DbHandle } from '../src/db/client.ts';
import { lineSpeeds } from '../src/db/schema.ts';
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
