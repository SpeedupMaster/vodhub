import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import { registerAuth } from './auth.ts';
import type { Collector } from './collector/collector.ts';
import { type AppDeps, createAppContext } from './context.ts';
import { AppError } from './errors.ts';
import type { FollowService } from './follow/service.ts';
import type { HealthService } from './health/service.ts';
import type { TaskRunner } from './jobs/runner.ts';
import type { NotifyService } from './notify/service.ts';
import { registerAdminContentRoutes } from './routes/admin-content.ts';
import { registerAdminSourcesRoutes } from './routes/admin-sources.ts';
import { registerAdminSystemRoutes } from './routes/admin-system.ts';
import { registerCatalogRoutes } from './routes/catalog.ts';
import { registerLibraryRoutes } from './routes/library.ts';
import { registerPlayRoutes } from './routes/play.ts';
import { registerPushRoutes } from './routes/push.ts';

export type { AppDeps };

declare module 'fastify' {
  interface FastifyInstance {
    collector: Collector;
    health: HealthService;
    tasks: TaskRunner;
    notify: NotifyService;
    follow: FollowService;
    resealSecrets: () => Promise<number>;
  }
}

function resolveTrustProxy(tp: AppDeps['trustProxy']): FastifyServerOptions['trustProxy'] {
  if (typeof tp === 'number') {
    const hops = Math.max(0, Math.floor(tp));
    return hops > 0 ? (_address: string, hop: number) => hop < hops : false;
  }
  return tp ?? false;
}

export async function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: resolveTrustProxy(deps.trustProxy) });
  const ctx = await createAppContext(app, deps);

  app.decorate('collector', ctx.collector);
  app.decorate('health', ctx.health);
  app.decorate('notify', ctx.notify);
  app.decorate('follow', ctx.follow);
  app.decorate('tasks', ctx.tasks);
  app.decorate('resealSecrets', ctx.resealSecrets);
  app.addHook('onClose', async () => ctx.tasks.stop());

  await app.register(cookie, { secret: deps.cookieSecret });
  registerAuth(app, {
    users: ctx.users,
    secureCookie: deps.cookieSecure,
    recovery: ctx.recovery,
    sessions: ctx.sessions,
    twoFactor: ctx.twoFactor,
    publicUrl: deps.publicUrl,
    now: deps.now,
  });

  // 兼容页面关闭时 sendBeacon 以 text/plain 发送的 JSON 字符串（/api/history、/api/play/report）
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      // 自定义校验（如“正则表达式无效 / 回溯安全风险”）直接把提示返回给用户
      const custom = err.issues.find((i) => i.code === 'custom');
      return reply.code(400).send({
        error: custom?.message ?? '参数错误',
        issues: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? '服务器内部错误' : (err as Error).message });
  });

  // 按领域注册全部 API 路由
  registerCatalogRoutes(app, ctx);
  registerPlayRoutes(app, ctx);
  registerLibraryRoutes(app, ctx);
  registerPushRoutes(app, ctx);
  registerAdminSourcesRoutes(app, ctx);
  registerAdminContentRoutes(app, ctx);
  registerAdminSystemRoutes(app, ctx);

  // ---------- 前端静态文件（生产环境，SPA 回退到 index.html） ----------
  if (deps.webDist) {
    await app.register(fastifyStatic, {
      root: deps.webDist,
      wildcard: false,
      // 带 hash 的资源长期缓存；index.html 每次都重新验证，保证发版后能拿到新资源
      setHeaders: (res, filePath) => {
        res.header(
          'cache-control',
          /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      // 只有前端路由（无扩展名）才回退到 index.html；缺失的 js/css 返回 404，避免浏览器把 HTML 当脚本执行
      if (req.method === 'GET' && !path.startsWith('/api/') && !/\.[a-z0-9]+$/i.test(path)) {
        return reply.header('cache-control', 'no-cache').sendFile('index.html');
      }
      return reply.code(404).send({ error: path.startsWith('/api/') ? '接口不存在' : '文件不存在' });
    });
  }

  return app;
}
