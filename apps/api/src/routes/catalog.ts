import { createReadStream } from 'node:fs';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { id, idParam, page } from './schemas.ts';

/** 前台目录、推荐、日历、海报代理与探活路由 */
export function registerCatalogRoutes(app: FastifyInstance, ctx: AppContext) {
  const { catalog, recommend, calendar, users, images, db } = ctx;

  app.get('/api/categories', () => catalog.categories());

  app.get('/api/home', (req) => catalog.home(req.userKey));

  app.get('/api/videos', (req) => {
    const q = z
      .object({
        category: z.string().max(20).optional(),
        year: z.coerce.number().int().min(1900).max(2100).optional(),
        area: z.string().max(20).optional(),
        status: z.enum(['ongoing', 'finished']).optional(),
        sort: z.enum(['updated', 'year', 'created']).default('updated'),
        page,
        pageSize: z.coerce.number().int().min(1).max(60).default(24),
      })
      .parse(req.query);
    return catalog.list(q);
  });

  app.get('/api/filters', (req) => {
    const q = z.object({ category: z.string().max(20).optional() }).parse(req.query);
    return catalog.filters(q.category);
  });

  app.get('/api/search', async (req) => {
    const q = z
      .object({ q: z.string().max(50).default(''), page, pageSize: z.coerce.number().int().min(1).max(60).default(24) })
      .parse(req.query);
    return catalog.search(q.q, q.page, q.pageSize, await users.hiddenCategories(req.userKey));
  });

  app.get('/api/videos/:id', async (req, reply) => {
    const { id: videoId } = idParam.parse(req.params);
    const detail = await catalog.detail(videoId, req.userKey);
    return detail ?? reply.code(404).send({ error: '影片不存在' });
  });

  // 相似影片和为你推荐（M10）：单独请求，不拖慢详情页和首页
  app.get('/api/videos/:id/similar', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    return recommend.similar(videoId, req.userKey);
  });
  app.get('/api/recommend', (req) => recommend.forYou(req.userKey));

  // 更新日历
  app.get('/api/calendar', async (req) => {
    const q = z
      .object({
        scope: z.enum(['following', 'all']).default('following'),
        offset: z.coerce.number().int().min(-8).max(4).default(0),
      })
      .parse(req.query);
    return calendar.week(
      req.userKey,
      q.scope,
      q.offset,
      await users.timezone(req.userKey),
      await users.hiddenCategories(req.userKey),
    );
  });

  // 海报 / 背景图代理
  app.get('/api/img/:kind/:id', { logLevel: 'warn' }, async (req, reply) => {
    const p = z.object({ kind: z.enum(['poster', 'backdrop']), id }).parse(req.params);
    const q = z
      .object({ w: z.coerce.number().int().min(1).max(4000).optional() })
      .passthrough()
      .parse(req.query);
    if (!images.enabled) {
      const url = await images.redirect(p.kind, p.id);
      return url ? reply.redirect(url, 302) : reply.code(404).send({ error: '没有图片' });
    }
    const img = await images.get(p.kind, p.id, q.w);
    if (!img) return reply.code(404).header('cache-control', 'private, max-age=600').send({ error: '图片不可用' });
    if (req.headers['if-none-match'] === img.etag) return reply.code(304).send();
    return reply
      .header('content-type', img.contentType)
      .header('cache-control', 'private, max-age=2592000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('etag', img.etag)
      .send(createReadStream(img.file));
  });

  // 健康检查：数据库连不上时返回 503，供 Docker / 反代探活
  app.get('/api/health', { logLevel: 'warn' }, async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false, error: '数据库不可用' });
    }
  });
}
