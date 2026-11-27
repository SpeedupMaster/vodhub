import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { speedBookSchema } from '../services/linespeeds.ts';
import { id, idParam, parseTextBody, seconds } from './schemas.ts';

const sendPlaylist = (reply: FastifyReply, p: { body: string; adsHeader: string | null }) => {
  reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'private, max-age=300');
  if (p.adsHeader) reply.header('x-vodhub-ads', p.adsHeader);
  return reply.send(p.body);
};

const noad = z.object({ noad: z.enum(['0', '1']).optional() });

/** 播放信息、上报、片头片尾设置、m3u8 去广告代理与线路测速同步 */
export function registerPlayRoutes(app: FastifyInstance, ctx: AppContext) {
  const { catalog, health, proxy, lineSpeedSync } = ctx;

  // ---------- 线路测速记录的多设备同步（M11）：只有在设备上打开同步才会调用 ----------
  app.get('/api/account/line-speeds', (req) => lineSpeedSync.get(req.userKey));
  app.post('/api/account/line-speeds', (req) => {
    const { book } = z.object({ book: speedBookSchema }).parse(req.body);
    return lineSpeedSync.merge(req.userKey, book);
  });
  app.delete('/api/account/line-speeds', (req) => lineSpeedSync.clear(req.userKey));

  app.get('/api/play/:id', async (req, reply) => {
    const { id: videoId } = idParam.parse(req.params);
    const q = z.object({ ep: z.string().regex(/^[ns]\d+$/).optional(), line: id.optional() }).parse(req.query);
    const info = await catalog.play(videoId, q.ep, q.line, req.userKey);
    return info ?? reply.code(404).send({ error: '没有可播放的线路' });
  });

  // 播放器上报（用户层检测）：成功 / 失败 / 卡顿
  app.post('/api/play/report', { logLevel: 'warn' }, async (req) => {
    const body = z
      .object({
        lineId: z.number().int().positive(),
        episodeId: z.number().int().positive().optional(),
        kind: z.enum(['ok', 'fail', 'stall']),
        reason: z.string().max(200).optional(),
      })
      .parse(parseTextBody(req.body));
    return { ok: await health.report(req.userKey, body) };
  });

  app.put('/api/videos/:id/prefs', async (req) => {
    const { id: videoId } = idParam.parse(req.params);
    const body = z.object({ introSec: seconds, outroSec: seconds }).parse(req.body);
    await catalog.savePrefs(req.userKey, videoId, body);
    return { ok: true };
  });

  // ---------- m3u8 代理（去广告） ----------
  app.get('/api/hls/ep/:id/index.m3u8', async (req, reply) => {
    const { id: episodeId } = idParam.parse(req.params);
    const q = noad.parse(req.query);
    return sendPlaylist(reply, await proxy.episode(episodeId, q.noad === '1'));
  });

  app.get('/api/hls/sub.m3u8', async (req, reply) => {
    const q = noad.extend({ e: id, u: z.string().min(1).max(4000), s: z.string().min(1).max(64) }).parse(req.query);
    return sendPlaylist(reply, await proxy.nested(q.e, q.u, q.s, q.noad === '1'));
  });
}
