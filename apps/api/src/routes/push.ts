import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { idParam, notifyPrefsInput } from './schemas.ts';

/** 站内信、个人推送渠道与管理员 Telegram/SMTP 配置 */
export function registerPushRoutes(app: FastifyInstance, ctx: AppContext) {
  const { notify } = ctx;

  // ---------- 站内信 ----------
  app.get('/api/notifications', (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return notify.list(req.userKey, q.limit);
  });
  app.get('/api/notifications/unread', { logLevel: 'warn' }, async (req) => ({
    unread: await notify.unread(req.userKey),
  }));
  app.post('/api/notifications/read', async (req) => {
    const body = z.object({ ids: z.array(z.number().int().positive()).max(500) }).parse(req.body);
    await notify.markRead(req.userKey, body.ids);
    return { unread: await notify.unread(req.userKey) };
  });
  app.post('/api/notifications/read-all', async (req) => {
    await notify.readAll(req.userKey);
    return { unread: 0 };
  });

  // ---------- 推送设置 ----------
  app.get('/api/push/setup', (req) => notify.setup(req.userKey));
  app.put('/api/push/prefs', (req) => notify.savePrefs(req.userKey, notifyPrefsInput.parse(req.body)));

  app.post('/api/push/channels', async (req, reply) => {
    const body = z
      .object({
        kind: z.enum(['bark', 'webhook']),
        url: z.string().trim().min(1).max(1000),
        name: z.string().max(40).default(''),
      })
      .parse(req.body);
    return reply.code(201).send(await notify.addUrlChannel(req.userKey, body.kind, body.url, body.name));
  });
  app.patch('/api/push/channels/:id', (req) => {
    const { id: channelId } = idParam.parse(req.params);
    const body = z
      .object({ name: z.string().trim().min(1).max(40), enabled: z.boolean() })
      .partial()
      .parse(req.body);
    return notify.updateChannel(req.userKey, channelId, body);
  });
  app.delete('/api/push/channels/:id', async (req) => {
    const { id: channelId } = idParam.parse(req.params);
    await notify.deleteChannel(req.userKey, channelId);
    return { ok: true };
  });
  app.post('/api/push/channels/:id/verify', (req) => {
    const { id: channelId } = idParam.parse(req.params);
    const body = z.object({ code: z.string().max(20) }).parse(req.body);
    return notify.verifyEmail(req.userKey, channelId, body.code);
  });
  app.post('/api/push/channels/:id/resend', (req) => {
    const { id: channelId } = idParam.parse(req.params);
    return notify.resendVerify(req.userKey, channelId);
  });
  app.post('/api/push/channels/:id/test', (req) => {
    const { id: channelId } = idParam.parse(req.params);
    return notify.testChannel(req.userKey, channelId);
  });
  app.post('/api/push/inbox/test', async (req) => ({ id: await notify.testInbox(req.userKey) }));
  app.post('/api/push/email', async (req, reply) => {
    const body = z.object({ address: z.string().trim().min(3).max(200) }).parse(req.body);
    return reply.code(201).send(await notify.addEmailChannel(req.userKey, body.address));
  });

  app.post('/api/push/webpush', (req) => {
    const body = z
      .object({
        subscription: z.object({
          endpoint: z.string().url().max(2000),
          keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
        }),
        name: z.string().max(40).default(''),
      })
      .parse(req.body);
    return notify.subscribeWebPush(req.userKey, body.subscription, body.name);
  });
  app.delete('/api/push/webpush', async (req) => {
    const body = z.object({ endpoint: z.string().max(2000) }).parse(req.body);
    await notify.unsubscribeWebPush(req.userKey, body.endpoint);
    return { ok: true };
  });

  app.post('/api/push/telegram/bind', (req) => notify.startTelegramBind(req.userKey));
  app.post('/api/push/telegram/bind/finish', (req) => notify.finishTelegramBind(req.userKey));
  app.put('/api/admin/push/telegram', (req) => {
    const body = z.object({ token: z.string().max(200).nullable() }).parse(req.body);
    return notify.setTelegramToken(body.token);
  });

  // ---------- 邮件服务（SMTP） ----------
  app.put('/api/admin/smtp', (req) => {
    const body = z
      .object({
        host: z.string().trim().min(1).max(200),
        port: z.number().int().min(1).max(65535),
        security: z.enum(['tls', 'starttls', 'none']),
        user: z.string().max(200).default(''),
        pass: z.string().max(500).optional(),
        from: z.string().trim().min(3).max(200),
      })
      .parse(req.body);
    return notify.saveSmtp(body);
  });
  app.delete('/api/admin/smtp', () => notify.clearSmtp());
  app.post('/api/admin/smtp/test', (req) => {
    const body = z.object({ to: z.string().max(200) }).parse(req.body);
    return notify.testSmtp(body.to);
  });
}
