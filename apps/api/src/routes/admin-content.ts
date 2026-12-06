import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { adRuleInput, adRulePatch, idParam, page } from './schemas.ts';

/** 后台内容治理：去广告规则、待合并队列、TMDB、影片合并拆分 */
export function registerAdminContentRoutes(app: FastifyInstance, ctx: AppContext) {
  const { adsAdmin, proxy, merges, tmdb, videosAdmin, systemInfo } = ctx;

  // ---------- 去广告规则 ----------
  app.get('/api/admin/ads', () => adsAdmin.overview());
  app.put('/api/admin/ads/settings', (req) => {
    const body = z
      .object({
        enabled: z.boolean(),
        threshold: z.number().int().min(10).max(200),
        maxRemoveRatio: z.number().min(0.01).max(0.5),
      })
      .partial()
      .parse(req.body);
    return adsAdmin.updateSettings(body);
  });
  app.post('/api/admin/ads/rules', async (req, reply) => {
    const ruleId = await adsAdmin.createRule(adRuleInput.parse(req.body));
    return reply.code(201).send({ id: ruleId });
  });
  app.patch('/api/admin/ads/rules/:id', async (req, reply) => {
    const { id: ruleId } = idParam.parse(req.params);
    const ok = await adsAdmin.updateRule(ruleId, adRulePatch.parse(req.body));
    return ok ? { ok } : reply.code(404).send({ error: '规则不存在' });
  });
  app.delete('/api/admin/ads/rules/:id', async (req) => {
    const { id: ruleId } = idParam.parse(req.params);
    await adsAdmin.deleteRule(ruleId);
    return { ok: true };
  });
  app.post('/api/admin/ads/debug', (req) => {
    const body = z
      .object({
        url: z.string().trim().url().optional(),
        episodeId: z.number().int().positive().optional(),
        sourceId: z.number().int().positive().nullable().optional(),
        threshold: z.number().int().min(10).max(200).optional(),
      })
      .refine((b) => b.url || b.episodeId, '请提供 m3u8 地址或剧集 ID')
      .parse(req.body);
    return proxy.debug(body);
  });

  // ---------- 待确认合并队列 ----------
  app.get('/api/admin/merges', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(300).default(200) }).parse(req.query);
    return merges.list(q.limit);
  });
  app.put('/api/admin/merges/settings', (req) => {
    const body = z.object({ autoMergeSafe: z.boolean() }).parse(req.body);
    return merges.updateSettings(body);
  });
  app.post('/api/admin/merges/scan', (req) => {
    const body = z.object({ autoMerge: z.boolean().optional() }).optional().parse(req.body);
    return merges.scan({ autoMerge: body?.autoMerge ?? false });
  });
  app.post('/api/admin/merges/batch', (req) => {
    const body = z
      .object({
        ids: z.array(z.number().int().positive()).min(1).max(200),
        action: z.enum(['merge', 'reject']),
        mode: z.enum(['smart', 'keep-target']).default('smart'),
      })
      .parse(req.body);
    return merges.resolveBatch(body.ids, body.action, body.mode);
  });
  app.post('/api/admin/merges/:id', (req) => {
    const { id: mergeId } = idParam.parse(req.params);
    const body = z
      .object({
        action: z.enum(['merge', 'reject']),
        keep: z.enum(['target', 'video']).default('target'),
        mode: z.enum(['smart', 'keep-target']).default('smart'),
      })
      .parse(req.body);
    return merges.resolve(mergeId, body.action, body.keep, body.mode);
  });

  // ---------- TMDB 元数据 ----------
  app.put('/api/admin/tmdb', async (req) => {
    const httpUrl = z
      .string()
      .trim()
      .url()
      .refine((u) => /^https?:\/\//i.test(u), '只支持 http / https 地址');
    const body = z
      .object({
        key: z.string().trim().max(400).nullable(),
        apiBase: httpUrl,
        imageBase: httpUrl,
        language: z
          .string()
          .trim()
          .regex(/^[a-z]{2}(-[A-Z]{2})?$/, '语言格式如 zh-CN'),
      })
      .partial()
      .parse(req.body);
    await tmdb.configure(body);
    return (await systemInfo()).tmdb;
  });
  app.post('/api/admin/videos/:id/tmdb', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    const body = z
      .discriminatedUnion('action', [
        z.object({
          action: z.literal('manual'),
          tmdbId: z.number().int().positive(),
          type: z.enum(['tv', 'movie']),
          season: z.number().int().min(0).max(100).nullable().default(null),
        }),
        z.object({ action: z.literal('none') }),
        z.object({ action: z.literal('rematch') }),
      ])
      .parse(req.body);
    if (body.action === 'rematch') return { tmdb: await tmdb.rematch(videoId) };
    return { tmdb: await tmdb.setManual(videoId, body.action === 'none' ? null : body) };
  });

  // ---------- 影片管理：合并 / 拆分 ----------
  app.get('/api/admin/videos', (req) => {
    const q = z
      .object({
        q: z.string().max(50).default(''),
        page,
        pageSize: z.coerce.number().int().min(1).max(100).default(30),
      })
      .parse(req.query);
    return videosAdmin.list(q.q, q.page, q.pageSize);
  });
  app.get('/api/admin/videos/:id', async (req, reply) => {
    const { id: videoId } = idParam.parse(req.params);
    return (await videosAdmin.detail(videoId)) ?? reply.code(404).send({ error: '影片不存在' });
  });
  app.post('/api/admin/videos/:id/merge', async (req) => {
    const { id: targetId } = idParam.parse(req.params);
    const { fromId } = z.object({ fromId: z.number().int().positive() }).parse(req.body);
    await videosAdmin.merge(targetId, fromId);
    return { ok: true };
  });
  app.post('/api/admin/video-sources/:id/split', async (req) => {
    const { id: vsId } = idParam.parse(req.params);
    return { videoId: await videosAdmin.split(vsId) };
  });
}
