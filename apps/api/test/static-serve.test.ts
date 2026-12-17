import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerStaticWeb } from '../src/lib/static.ts';

describe('轻量静态资源与 SPA 回退处理', () => {
  let root: string;
  let outside: string;
  let app: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    const base = mkdtempSync(join(tmpdir(), 'vodhub-static-'));
    root = join(base, 'web');
    outside = join(base, 'secret.txt');
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<!doctype html><html><body>SPA</body></html>');
    writeFileSync(join(root, 'sw.js'), 'self.version = 1;');
    writeFileSync(join(root, 'manifest.webmanifest'), '{"name":"VodHub"}');
    writeFileSync(join(root, 'assets', 'app-abc123.js'), 'console.log(1);');
    writeFileSync(join(root, 'assets', 'font.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32]));
    writeFileSync(outside, 'TOP_SECRET');

    app = Fastify();
    app.get('/api/ping', async () => ({ ok: true }));
    registerStaticWeb(app, root);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(join(root, '..'), { recursive: true, force: true });
  });

  it('已注册的 API 路由优先命中，不存在的 /api 路径返回 JSON 404', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/ping' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true });

    const missing = await app.inject({ method: 'GET', url: '/api/missing' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: '接口不存在' });
  });

  it('正确返回根路径 index.html、assets 长期缓存与 PWA 文件 no-cache', async () => {
    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-type']).toContain('text/html');
    expect(home.headers['cache-control']).toBe('no-cache');
    expect(home.headers.etag).toBeTruthy();
    expect(home.body).toContain('SPA');

    const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toContain('text/javascript');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.body).toBe('console.log(1);');

    const font = await app.inject({ method: 'GET', url: '/assets/font.woff2' });
    expect(font.statusCode).toBe(200);
    expect(font.headers['content-type']).toBe('font/woff2');
    expect(font.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    const sw = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(sw.statusCode).toBe(200);
    expect(sw.headers['cache-control']).toBe('no-cache');

    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['content-type']).toContain('application/manifest+json');
    expect(manifest.headers['cache-control']).toBe('no-cache');
  });

  it('支持 ETag 304 与 HEAD 请求', async () => {
    const first = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    const etag = first.headers.etag as string;
    const cached = await app.inject({
      method: 'GET',
      url: '/assets/app-abc123.js',
      headers: { 'if-none-match': etag },
    });
    expect(cached.statusCode).toBe(304);
    expect(cached.body).toBe('');

    const head = await app.inject({ method: 'HEAD', url: '/assets/app-abc123.js' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe(String('console.log(1);'.length));
    expect(head.body).toBe('');
  });

  it('无扩展名的前端路由回退到 index.html，缺失的静态文件返回 404', async () => {
    const spa = await app.inject({ method: 'GET', url: '/play/42?ep=3' });
    expect(spa.statusCode).toBe(200);
    expect(spa.headers['cache-control']).toBe('no-cache');
    expect(spa.body).toContain('SPA');

    const missingJs = await app.inject({ method: 'GET', url: '/assets/nope.js' });
    expect(missingJs.statusCode).toBe(404);
    expect(missingJs.json()).toEqual({ error: '文件不存在' });

    const postSpa = await app.inject({ method: 'POST', url: '/play/42' });
    expect(postSpa.statusCode).toBe(404);
  });

  it('拦截目录穿越、编码穿越与非法路径', async () => {
    for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt', '/..%5csecret.txt']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.body, url).not.toContain('TOP_SECRET');
    }

    const badUri = await app.inject({ method: 'GET', url: '/%E0%A4%A' });
    expect(badUri.statusCode).toBe(400);
  });
});
