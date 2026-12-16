// VodHub Service Worker：
// - 外壳与带哈希静态资源：按构建版本分桶缓存；升级时等待页面确认（SKIP_WAITING）避免旧页加载新分片失败。
// - 同源图片代理（/api/img/）：独立持久缓存桶（FIFO 上限 160 张），跨发版保留。
// - 接口与跨域视频流（m3u8 / ts）：一律直连网络不经过 SW。
// - 页面导航：网络优先，离线回退缓存首页，若首页未缓存则回退预缓存的 /offline.html。
// - 浏览器推送：展示通知、按需更新应用角标，并校验点击跳转路径为站内相对路径。
const VERSION = 'vodhub-shell-v3';
const IMG_CACHE = 'vodhub-img-v1';
const MAX_IMG_ENTRIES = 160;
const SHELL = ['/', '/offline.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/favicon-32.png'];

function sanitizePath(raw) {
  if (typeof raw !== 'string') return '/following';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/following';
  return trimmed;
}

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  const overflow = keys.length - maxEntries;
  if (overflow <= 0) return;
  await Promise.all(keys.slice(0, overflow).map((k) => cache.delete(k)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => {
        // 首次安装立即激活；已有旧版在运行时等待页面用户点击「立即刷新」再接管
        if (!self.registration || !self.registration.active) {
          return self.skipWaiting();
        }
      }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== VERSION && k !== IMG_CACHE && k.startsWith('vodhub-'))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 同源代理海报/背景图：独立缓存桶缓存优先，不阻塞非图片接口
  if (url.pathname.startsWith('/api/img/')) {
    event.respondWith(
      caches.open(IMG_CACHE).then((cache) =>
        cache.match(req).then((hit) => {
          if (hit) return hit;
          return fetch(req).then((res) => {
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.startsWith('image/')) {
              const copy = res.clone();
              void cache.put(req, copy).then(() => trimCache(cache, MAX_IMG_ENTRIES));
            }
            return res;
          });
        }),
      ),
    );
    return;
  }

  // 其他 API 请求全部直连网络
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('text/html')) {
            const copy = res.clone();
            void caches.open(VERSION).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() =>
          caches
            .match('/')
            .then((r) => r ?? caches.match('/offline.html'))
            .then((r) => r ?? Response.error()),
        ),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.open(VERSION).then((cache) =>
        cache.match(req).then(
          (hit) =>
            hit ??
            fetch(req).then((res) => {
              if (res.ok) {
                const copy = res.clone();
                void cache.put(req, copy);
              }
              return res;
            }),
        ),
      ),
    );
  }
});

// 追剧提醒：服务器推来的消息 { title, body, path, tag, unread? }
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'VodHub', body: event.data ? event.data.text() : '' };
  }
  const tasks = [
    self.registration.showNotification(data.title || 'VodHub', {
      body: data.body || '',
      tag: data.tag || undefined,
      icon: '/icons/icon-192.png',
      badge: '/icons/favicon-32.png',
      data: { path: sanitizePath(data.path) },
    }),
  ];
  if (typeof data.unread === 'number' && self.navigator && typeof self.navigator.setAppBadge === 'function') {
    tasks.push(
      Promise.resolve(
        data.unread > 0
          ? self.navigator.setAppBadge(Math.floor(data.unread))
          : typeof self.navigator.clearAppBadge === 'function'
            ? self.navigator.clearAppBadge()
            : undefined,
      ).catch(() => {}),
    );
  }
  event.waitUntil(Promise.all(tasks));
});

// 点通知：已经打开的页面就切过去，否则新开一个
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = sanitizePath(event.notification.data && event.notification.data.path);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
          return c.focus().then((w) => (w && 'navigate' in w ? w.navigate(path) : w));
        }
      }
      return self.clients.openWindow(path);
    }),
  );
});
