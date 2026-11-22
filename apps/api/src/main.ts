import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db/client.ts';
import { seed } from './db/seed.ts';
import { startScheduler } from './jobs/scheduler.ts';

const config = loadConfig();
const handle = await openDb(config.databaseUrl);
await handle.migrate();
await seed(handle.db);

const app = await buildApp({
  db: handle.db,
  sitePassword: config.sitePassword,
  cookieSecret: config.cookieSecret,
  cookieSecure: config.cookieSecure,
  webDist: config.webDist,
  logger: { level: config.isProd ? 'info' : 'debug' },
});

if (!config.sitePassword) app.log.warn('未设置 SITE_PASSWORD：当前不需要登录，仅限本机开发使用');
if (!config.webDist) app.log.info('未找到前端构建产物，只提供 API（开发时请用 Vite 开发服务器访问前端）');
app.log.info({ database: handle.kind }, '数据库已就绪');

const stopScheduler = config.runScheduler ? startScheduler(handle.db, app.collector, app.log, config.collectIntervalMin) : () => {};

const shutdown = async (signal: string) => {
  app.log.info({ signal }, '正在关闭');
  stopScheduler();
  await app.close();
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.host, port: config.port });
