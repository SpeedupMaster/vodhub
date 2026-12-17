import { createReadStream, type Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function mimeOf(filePath: string): string {
  return MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function sendFile(req: FastifyRequest, reply: FastifyReply, filePath: string, st: Stats, cacheControl: string) {
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  reply.header('cache-control', cacheControl).header('etag', etag);

  const inm = req.headers['if-none-match'];
  if (typeof inm === 'string' && (inm === '*' || inm.split(',').some((t) => t.trim() === etag))) {
    return reply.code(304).send();
  }

  reply.type(mimeOf(filePath)).header('content-length', st.size);
  if (req.method === 'HEAD') return reply.code(200).send();
  return reply.send(createReadStream(filePath));
}

/**
 * 轻量前端静态资源与 SPA 回退处理：
 * 替代 @fastify/static（避免启动时 glob 扫描数百个字体文件并注册大量路由），
 * 零额外依赖，按需流式读取磁盘文件。
 */
export function registerStaticWeb(app: FastifyInstance, webDist: string) {
  const root = resolve(webDist);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const indexFile = resolve(root, 'index.html');

  app.setNotFoundHandler(async (req, reply) => {
    const rawPath = req.url.split('?')[0] ?? '/';
    if (rawPath.startsWith('/api/')) {
      return reply.code(404).send({ error: '接口不存在' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply.code(404).send({ error: '文件不存在' });
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      return reply.code(400).send({ error: '请求路径无效' });
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      return reply.code(400).send({ error: '请求路径无效' });
    }

    const rel = decoded.replace(/^\/+/, '') || 'index.html';
    const full = resolve(root, rel);
    if (full !== root && !full.startsWith(rootPrefix)) {
      return reply.code(404).send({ error: '文件不存在' });
    }

    const st = await stat(full).catch(() => null);
    if (st?.isFile()) {
      // 带 hash 的资源长期缓存；index.html / sw.js / manifest 每次重新验证，保证发版后及时更新
      const cc = /[\\/]assets[\\/]/.test(full) ? 'public, max-age=31536000, immutable' : 'no-cache';
      return sendFile(req, reply, full, st, cc);
    }

    // 只有前端路由（无扩展名）才回退到 index.html；缺失的 js/css 返回 404，避免浏览器把 HTML 当脚本执行
    if (!/\.[a-z0-9]+$/i.test(decoded)) {
      const idx = await stat(indexFile).catch(() => null);
      if (idx?.isFile()) return sendFile(req, reply, indexFile, idx, 'no-cache');
    }
    return reply.code(404).send({ error: '文件不存在' });
  });
}
