import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { id, idParam, sourceFields, sourceInput } from './schemas.ts';

/** 后台采集源管理、分类绑定、采集触发、健康探测与运行日志 */
export function registerAdminSourcesRoutes(app: FastifyInstance, ctx: AppContext) {
  const { admin, collector, health, proxy } = ctx;

  app.get('/api/admin/sources', () => admin.listSources());

  app.post('/api/admin/sources', async (req, reply) => {
    const sourceId = await admin.createSource(sourceInput.parse(req.body));
    return reply.code(201).send({ id: sourceId });
  });

  app.patch('/api/admin/sources/:id', async (req, reply) => {
    const { id: sourceId } = idParam.parse(req.params);
    const ok = await admin.updateSource(sourceId, sourceFields.partial().parse(req.body));
    proxy.invalidate(); // 去广告开关、请求头可能变了
    return ok ? { ok } : reply.code(404).send({ error: '采集源不存在' });
  });

  app.delete('/api/admin/sources/:id', async (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    await admin.deleteSource(sourceId);
    return { ok: true };
  });

  app.post('/api/admin/sources/:id/test', (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    return admin.testSource(sourceId);
  });

  app.get('/api/admin/sources/:id/categories', (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    return admin.sourceCategories(sourceId);
  });

  app.post('/api/admin/sources/:id/categories/refresh', async (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    const count = await collector.refreshCategories(sourceId);
    return { count };
  });

  app.put('/api/admin/sources/:id/categories', async (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    const items = z
      .array(z.object({ remoteTypeId: z.number().int(), categoryId: z.number().int().positive().nullable() }))
      .max(500)
      .parse(req.body);
    await admin.setSourceCategories(sourceId, items);
    return { ok: true };
  });

  // 改成“不采集”后，把这些分类下已经采到的条目一并移除
  app.post('/api/admin/sources/:id/categories/purge', async (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    const { remoteTypeIds } = z.object({ remoteTypeIds: z.array(z.number().int()).min(1).max(500) }).parse(req.body);
    return admin.purgeCategories(sourceId, remoteTypeIds);
  });

  app.post('/api/admin/sources/:id/collect', async (req, reply) => {
    const { id: sourceId } = idParam.parse(req.params);
    const body = z
      .object({
        mode: z.enum(['full', 'incremental']).default('incremental'),
        hours: z
          .number()
          .int()
          .min(1)
          .max(24 * 30)
          .default(24),
      })
      .parse(req.body ?? {});
    const runId = await collector.start(sourceId, body.mode, { hours: body.hours });
    return reply.code(202).send({ runId });
  });

  // 健康检测 / 熔断
  app.get('/api/admin/sources/:id/health', (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    return health.detail(sourceId);
  });
  app.post('/api/admin/sources/:id/probe', async (req, reply) => {
    const { id: sourceId } = idParam.parse(req.params);
    const body = z.object({ play: z.boolean().default(true) }).parse(req.body ?? {});
    try {
      const api = await health.checkApi(sourceId);
      const play = body.play && api.ok ? await health.checkPlay(sourceId) : [];
      return { api, play, health: await health.get(sourceId) };
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.post('/api/admin/sources/:id/reset', async (req) => {
    const { id: sourceId } = idParam.parse(req.params);
    await health.reset(sourceId);
    return health.get(sourceId);
  });

  app.get('/api/admin/runs', (req) => {
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(30), sourceId: id.optional() })
      .parse(req.query);
    return admin.runs(q.limit, q.sourceId);
  });
}
