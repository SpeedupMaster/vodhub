import { createReadStream } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { BackupError } from '../services/backups.ts';
import { userKeyParam } from './schemas.ts';

/** 后台用户管理、仪表盘、定时任务、本地备份与图片缓存管理 */
export function registerAdminSystemRoutes(app: FastifyInstance, ctx: AppContext) {
  const { users, dashboard, tasks, backups, images, imageEnabled, systemInfo } = ctx;

  // ---------- 用户与注册开关 ----------
  app.get('/api/admin/users', () => users.overview());
  app.post('/api/admin/users', async (req, reply) => {
    const body = z
      .object({
        username: z.string().min(1).max(64),
        displayName: z.string().max(40).optional(),
        password: z.string().max(200).optional(),
        role: z.enum(['admin', 'user']).default('user'),
      })
      .parse(req.body);
    return reply.code(201).send(await users.adminCreate(req.userKey, body));
  });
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

  app.delete('/api/admin/images/cache', async () => ({ removed: imageEnabled ? await images.clear() : 0 }));
}
