import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { historyInput, idParam, parseTextBody } from './schemas.ts';

/** 观看历史、追剧与关键词预约、收藏夹、观看统计 */
export function registerLibraryRoutes(app: FastifyInstance, ctx: AppContext) {
  const { catalog, follow, recommend, stats } = ctx;

  // ---------- 历史 ----------
  app.get('/api/history', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return catalog.history(req.userKey, q.limit);
  });

  // PUT 用于正常保存；POST 用于页面关闭时 sendBeacon
  const saveHistory = async (req: { body: unknown; userKey: string }) => {
    const body = historyInput.parse(parseTextBody(req.body));
    await catalog.saveHistory(req.userKey, body);
    recommend.forget(req.userKey);
    return { ok: true };
  };
  app.put('/api/history', saveHistory);
  app.post('/api/history', saveHistory);

  app.delete('/api/history/:id', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    await catalog.deleteHistory(req.userKey, videoId);
    return { ok: true };
  });

  // ---------- 追剧 ----------
  app.get('/api/following', (req) => follow.list(req.userKey));

  app.put('/api/follows/:id', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    const body = z.object({ notify: z.boolean().optional() }).parse(req.body ?? {});
    await follow.follow(req.userKey, videoId);
    recommend.forget(req.userKey);
    if (body.notify != null) return follow.setNotify(req.userKey, videoId, body.notify);
    return follow.status(req.userKey, videoId);
  });

  app.put('/api/follows/:id/seen', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    const body = z.object({ ep: z.number().int().min(0) }).parse(req.body);
    const item = await follow.markSeen(req.userKey, videoId, body.ep, {
      saveHistory: (u, h) => catalog.saveHistory(u, h),
      deleteHistory: (u, v) => catalog.deleteHistory(u, v),
    });
    recommend.forget(req.userKey);
    return item;
  });

  app.delete('/api/follows/:id', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    await follow.unfollow(req.userKey, videoId);
    return { ok: true };
  });

  app.post('/api/following/keywords', async (req) => {
    const body = z.object({ keyword: z.string().max(40) }).parse(req.body);
    return follow.addKeyword(req.userKey, body.keyword);
  });

  app.delete('/api/following/keywords/:id', (req) => {
    const { id: kwId } = idParam.parse(req.params);
    return follow.removeKeyword(req.userKey, kwId);
  });

  // ---------- 收藏 ----------
  app.get('/api/favorites', (req) => catalog.favorites(req.userKey));

  app.put('/api/favorites/:id', async (req, reply) => {
    const { id: videoId } = idParam.parse(req.params);
    if (!(await catalog.addFavorite(req.userKey, videoId))) return reply.code(404).send({ error: '影片不存在' });
    recommend.forget(req.userKey);
    return { favorite: true };
  });

  app.patch('/api/favorites/:id', async (req, reply) => {
    const { id: videoId } = idParam.parse(req.params);
    const body = z
      .object({ folderId: z.number().int().positive().nullable().optional(), note: z.string().max(400).optional() })
      .parse(req.body);
    if (!(await catalog.updateFavorite(req.userKey, videoId, body)))
      return reply.code(404).send({ error: '没有收藏这部影片' });
    return { ok: true };
  });

  app.post('/api/favorite-folders', async (req, reply) => {
    const body = z.object({ name: z.string().max(100) }).parse(req.body);
    return reply.code(201).send(await catalog.createFolder(req.userKey, body.name));
  });

  app.patch('/api/favorite-folders/:id', async (req) => {
    const { id: folderId } = idParam.parse(req.params);
    const body = z.object({ name: z.string().max(100) }).parse(req.body);
    await catalog.renameFolder(req.userKey, folderId, body.name);
    return { ok: true };
  });

  app.delete('/api/favorite-folders/:id', async (req) => {
    const { id: folderId } = idParam.parse(req.params);
    await catalog.deleteFolder(req.userKey, folderId);
    return { ok: true };
  });

  app.delete('/api/favorites/:id', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    await catalog.removeFavorite(req.userKey, videoId);
    return { favorite: false };
  });

  // ---------- 观看统计 ----------
  app.get('/api/stats', (req) => {
    const q = z
      .object({
        range: z.coerce
          .number()
          .pipe(z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.literal(0)]))
          .default(30),
      })
      .parse(req.query);
    return stats.summary(req.userKey, q.range);
  });

  app.get('/api/stats/year', (req) => {
    const q = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }).parse(req.query);
    return stats.year(req.userKey, q.year);
  });

  app.get('/api/stats/export.csv', async (req, reply) => {
    const csv = await stats.exportCsv(req.userKey);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="vodhub-stats-${day}.csv"`)
      .header('cache-control', 'no-store')
      .send(csv);
  });

  app.delete('/api/stats', async (req) => {
    await stats.clear(req.userKey);
    return { ok: true };
  });
}
