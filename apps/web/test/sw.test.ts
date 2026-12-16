import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

class MemoryCache {
  private entries = new Map<string, Response>();

  private keyOf(req: string | Request) {
    return typeof req === 'string' ? new URL(req, 'https://vod.example.com').href : req.url;
  }

  async addAll(urls: string[]) {
    for (const u of urls) {
      await this.put(u, new Response(`cached:${u}`, { status: 200, headers: { 'content-type': 'text/html' } }));
    }
  }

  async put(req: string | Request, res: Response) {
    this.entries.set(this.keyOf(req), res);
  }

  async match(req: string | Request) {
    return this.entries.get(this.keyOf(req));
  }

  async keys() {
    return [...this.entries.keys()].map((u) => new Request(u));
  }

  async delete(req: string | Request) {
    return this.entries.delete(this.keyOf(req));
  }
}

class MemoryCacheStorage {
  stores = new Map<string, MemoryCache>();

  async open(name: string) {
    let store = this.stores.get(name);
    if (!store) {
      store = new MemoryCache();
      this.stores.set(name, store);
    }
    return store;
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name: string) {
    return this.stores.delete(name);
  }

  async match(req: string | Request) {
    for (const store of this.stores.values()) {
      const hit = await store.match(req);
      if (hit) return hit;
    }
    return undefined;
  }
}

function loadServiceWorker(opts: { hasActive?: boolean; fetchImpl?: ReturnType<typeof vi.fn> } = {}) {
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const caches = new MemoryCacheStorage();
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const openWindow = vi.fn().mockResolvedValue(null);
  const matchAll = vi.fn().mockResolvedValue([]);
  const setAppBadge = vi.fn().mockResolvedValue(undefined);
  const fetchMock = opts.fetchImpl ?? vi.fn();

  const selfObj = {
    location: new URL('https://vod.example.com/sw.js'),
    registration: {
      active: opts.hasActive ? {} : null,
      showNotification,
    },
    clients: { claim, matchAll, openWindow },
    navigator: { setAppBadge },
    skipWaiting,
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
  };

  const src = readFileSync(resolve(import.meta.dirname, '../public/sw.js'), 'utf8');
  const ctx = vm.createContext({
    self: selfObj,
    caches,
    fetch: fetchMock,
    URL,
    Request,
    Response,
    Promise,
  });
  vm.runInContext(src, ctx);

  async function fire(type: string, extra: Record<string, unknown> = {}): Promise<Response | undefined> {
    const waits: Promise<unknown>[] = [];
    let responded: Promise<Response> | undefined;
    const event = {
      ...extra,
      waitUntil(p: Promise<unknown>) {
        waits.push(Promise.resolve(p));
      },
      respondWith(p: Promise<Response> | Response) {
        responded = Promise.resolve(p);
      },
    };
    for (const fn of listeners.get(type) ?? []) fn(event);
    await Promise.all(waits);
    return responded ? await responded : undefined;
  }

  return { fire, caches, skipWaiting, claim, showNotification, openWindow, matchAll, setAppBadge, fetchMock };
}

describe('Service Worker (public/sw.js) 缓存、更新与推送行为', () => {
  it('首次安装立即 skipWaiting；已有旧版激活时等待 SKIP_WAITING 消息再接管', async () => {
    const first = loadServiceWorker({ hasActive: false });
    await first.fire('install');
    expect(first.skipWaiting).toHaveBeenCalledTimes(1);

    const upgrade = loadServiceWorker({ hasActive: true });
    await upgrade.fire('install');
    expect(upgrade.skipWaiting).not.toHaveBeenCalled();

    await upgrade.fire('message', { data: { type: 'SKIP_WAITING' } });
    expect(upgrade.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('activate 清理旧版本外壳缓存但保留图片缓存桶', async () => {
    const sw = loadServiceWorker({ hasActive: false });
    await sw.caches.open('vodhub-v2');
    await sw.caches.open('vodhub-shell-old123');
    await sw.caches.open('vodhub-img-v1');
    await sw.fire('install');
    await sw.fire('activate');

    const keys = await sw.caches.keys();
    expect(keys).not.toContain('vodhub-v2');
    expect(keys).not.toContain('vodhub-shell-old123');
    expect(keys).toContain('vodhub-img-v1');
    expect(sw.claim).toHaveBeenCalledOnce();
  });

  it('导航断网时优先回退缓存的首页外壳，首页未缓存时回退 /offline.html', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const sw = loadServiceWorker({ fetchImpl });
    await sw.fire('install');

    const navReq = new Request('https://vod.example.com/following');
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const fallback1 = await sw.fire('fetch', { request: navReq });
    expect(await fallback1?.text()).toBe('cached:/');

    // 删除缓存的首页后，应回退到预缓存的 /offline.html
    for (const store of sw.caches.stores.values()) {
      await store.delete('/');
    }
    const fallback2 = await sw.fire('fetch', { request: navReq });
    expect(await fallback2?.text()).toBe('cached:/offline.html');
  });

  it('同源 /api/img/ 代理图片缓存优先，其他 /api/ 与跨域请求不拦截', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response('img-bytes', { status: 200, headers: { 'content-type': 'image/webp' } }));
    const sw = loadServiceWorker({ fetchImpl });
    await sw.fire('install');

    // 普通 API 不应调用 respondWith
    const apiRes = await sw.fire('fetch', { request: new Request('https://vod.example.com/api/home') });
    expect(apiRes).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();

    // 跨域 m3u8 / ts 不拦截
    const extRes = await sw.fire('fetch', { request: new Request('https://cdn.other.com/v.m3u8') });
    expect(extRes).toBeUndefined();

    // /api/img/ 首次走网络并写入缓存，第二次直接命中缓存
    const imgReq = new Request('https://vod.example.com/api/img/101?w=360');
    const firstImg = await sw.fire('fetch', { request: imgReq });
    expect(await firstImg?.text()).toBe('img-bytes');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const secondImg = await sw.fire('fetch', { request: imgReq });
    expect(await secondImg?.text()).toBe('img-bytes');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('push 携带未读数时同步角标，notificationclick 过滤非站内相对路径', async () => {
    const sw = loadServiceWorker();
    await sw.fire('push', {
      data: { json: () => ({ title: '新剧更新', body: '第 10 集上线', path: '/play/9', unread: 4 }) },
    });
    expect(sw.showNotification).toHaveBeenCalledWith(
      '新剧更新',
      expect.objectContaining({ body: '第 10 集上线', data: { path: '/play/9' } }),
    );
    expect(sw.setAppBadge).toHaveBeenCalledWith(4);

    // 恶意外部链接会被回退为 /following
    await sw.fire('notificationclick', {
      notification: { close: vi.fn(), data: { path: 'https://evil.example/phish' } },
    });
    expect(sw.openWindow).toHaveBeenCalledWith('/following');
  });
});
