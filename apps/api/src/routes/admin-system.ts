import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { BackupError } from '../services/backups.ts';
import { OffsiteError } from '../services/offsite.ts';
import { idParam, userKeyParam } from './schemas.ts';

/** 后台用户与邀请码、仪表盘、定时任务、本地/异地备份与图片缓存管理 */
export function registerAdminSystemRoutes(app: FastifyInstance, ctx: AppContext) {
  const { users, dashboard, tasks, backups, offsite, images, imageEnabled, systemInfo } = ctx;

  // ---------- 用户与注册开关 ----------
  app.get('/api/admin/users', () => users.overview());
  app.put('/api/admin/users/registration', (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    return users.setRegistrationOpen(enabled);
  });
  app.patch('/api/admin/users/:key', (req) => {
    const { key } = userKeyParam.parse(req.params);
    const body = z
      .object({ role: z.enum(['admin', 'user']), disabled: z.boolean(), displayName: z.string().max(40) })
      .partial()
      .parse(req.body);
    return users.adminUpdate(req.userKey, key, body);
  });
  app.post('/api/admin/users/:key/password', async (req) => {
    const { key } = userKeyParam.parse(req.params);
    return { password: await users.adminResetPassword(req.userKey, key) };
  });
  app.post('/api/admin/users/:key/2fa/reset', (req) => {
    const { key } = userKeyParam.parse(req.params);
    return users.adminResetTwoFactor(req.userKey, key);
  });
  app.delete('/api/admin/users/:key', async (req) => {
    const { key } = userKeyParam.parse(req.params);
    await users.adminDelete(req.userKey, key);
    return { ok: true };
  });
  app.post('/api/admin/invites', async (req, reply) => {
    const body = z
      .object({
        role: z.enum(['admin', 'user']).default('user'),
        maxUses: z.number().int().min(1).max(100).default(1),
        expiresDays: z.number().int().min(1).max(365).nullable().default(7),
        note: z.string().max(40).default(''),
      })
      .parse(req.body ?? {});
    return reply.code(201).send({ code: await users.createInvite(req.userKey, body) });
  });
  app.post('/api/admin/invites/:id/revoke', async (req) => {
    const { id: inviteId } = idParam.parse(req.params);
    await users.revokeInvite(inviteId);
    return { ok: true };
  });
  app.delete('/api/admin/invites/:id', async (req) => {
    const { id: inviteId } = idParam.parse(req.params);
    await users.deleteInvite(inviteId);
    return { ok: true };
  });

  // ---------- 仪表盘与定时任务 ----------
  app.get('/api/admin/dashboard', () => dashboard.get());
  app.get('/api/admin/tasks', () => tasks.list());
  app.post('/api/admin/tasks/:name/run', async (req, reply) => {
    const { name } = z.object({ name: z.string().max(40) }).parse(req.params);
    const { wait } = z.object({ wait: z.boolean().default(false) }).parse(req.body ?? {});
    if (!tasks.has(name)) return reply.code(404).send({ error: '任务不存在' });
    const done = tasks.runNow(name);
    if (wait) await done;
    return reply.code(wait ? 200 : 202).send(tasks.get(name));
  });

  // ---------- 系统与备份 ----------
  app.get('/api/admin/system', () => systemInfo());
  app.post('/api/admin/backups', async (_req, reply) => reply.code(201).send(await backups.run()));
  app.get('/api/admin/backups/:name', async (req, reply) => {
    const { name } = z.object({ name: z.string().max(80) }).parse(req.params);
    const file = backups.path(name);
    const stream = createReadStream(file);
    await new Promise<void>((ok, fail) => {
      stream.once('open', () => ok());
      stream.once('error', () => fail(new BackupError('备份文件不存在')));
    });
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${name}"`)
      .send(stream);
  });
  app.delete('/api/admin/backups/:name', async (req) => {
    const { name } = z.object({ name: z.string().max(80) }).parse(req.params);
    await backups.remove(name);
    return { ok: true };
  });

  // ---------- 异地备份 ----------
  app.get('/api/admin/offsite', () => offsite.info());
  app.put('/api/admin/offsite', (req) => {
    const s = z.string().max(500);
    const body = z
      .object({
        kind: z.enum(['none', 's3', 'webdav']),
        keep: z.number().int().min(1).max(100),
        s3: z
          .object({
            endpoint: s,
            region: z.string().max(50),
            bucket: z.string().max(63),
            prefix: z.string().max(200),
            accessKey: z.string().max(200),
            secretKey: s.optional(),
            pathStyle: z.boolean(),
          })
          .optional(),
        webdav: z.object({ url: s, user: z.string().max(200), password: s.optional() }).optional(),
        encrypt: z.boolean().optional(),
        passphrase: z.string().max(200).optional(),
      })
      .parse(req.body);
    return offsite.save(body);
  });
  app.post('/api/admin/offsite/test', () => offsite.test());
  // 大文件上传可能要几分钟：后台进行，页面轮询状态
  app.post('/api/admin/offsite/upload', async (_req, reply) => {
    if (!(await offsite.enabled())) throw new OffsiteError('先配置并保存异地备份');
    if (!(await backups.list()).length) throw new OffsiteError('还没有本地备份，先点“立即备份”');
    offsite.upload(true).catch((err) => app.log.warn({ err }, '异地备份上传失败'));
    return reply.code(202).send({ started: true });
  });
  // 换口令后把远端旧备份改用新口令加密（M10），同样后台进行
  app.post('/api/admin/offsite/rekey', async (_req, reply) => {
    const o = await offsite.info();
    if (o.kind === 'none') throw new OffsiteError('先配置并保存异地备份');
    if (!o.encrypt || !o.hasPassphrase) throw new OffsiteError('先开启加密并设置口令');
    offsite.rekey().catch((err) => app.log.warn({ err }, '重新加密远端备份失败'));
    return reply.code(202).send({ started: true });
  });
  app.delete('/api/admin/images/cache', async () => ({ removed: imageEnabled ? await images.clear() : 0 }));
}
