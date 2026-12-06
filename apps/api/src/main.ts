import { createServer } from 'node:net';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db/client.ts';
import { seed } from './db/seed.ts';

/** PGlite 不允许双进程并发打开同一目录：先探端口是否被占用，避免打开后才 EADDRINUSE 写坏 WAL */
function assertPortAvailable(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.once('listening', () => probe.close(() => resolve()));
    probe.listen(port, host);
  });
}

const config = loadConfig();
if (config.databaseUrl.startsWith('pglite:')) {
  await assertPortAvailable(config.host, config.port);
}
const handle = await openDb(config.databaseUrl);
await handle.migrate();
await seed(handle.db);

const app = await buildApp({
  db: handle.db,
  sitePassword: config.sitePassword,
  resetOwnerPassword: config.resetOwnerPassword,
  cookieSecret: config.cookieSecret,
  cookieSecure: config.cookieSecure,
  trustProxy: config.trustProxy,
  allowPrivateUrls: config.allowPrivateUrls,
  webDist: config.webDist,
  logger: { level: config.isProd ? 'info' : 'debug' },
  collectIntervalMin: config.collectIntervalMin,
  secretKey: config.secretKey,
  oldSecretKey: config.oldSecretKey,
  publicUrl: config.publicUrl,
  vapidSubject: config.vapidSubject,
  images: {
    dir: config.imageCacheDir,
    maxMb: config.imageCacheMaxMb,
    enabled: config.imageProxy,
    allowPrivate: config.allowPrivateUrls,
  },
  backup: { driver: handle, dir: config.backupDir, keep: config.backupKeep, hour: config.backupHour },
});

if (!config.sitePassword) app.log.warn('未设置 SITE_PASSWORD：站长没有在后台设置密码时不需要登录，仅限本机开发使用');
if (!process.env.COOKIE_SECRET && !process.env.SECRET_KEY)
  app.log.warn('未设置 COOKIE_SECRET / SECRET_KEY：敏感配置用开发密钥加密，生产环境请务必设置');
if (!config.webDist) app.log.info('未找到前端构建产物，只提供 API（开发时请用 Vite 开发服务器访问前端）');
app.log.info({ database: handle.kind }, '数据库已就绪');

// 在定时任务和接口开始之前收尾：上个进程被打断的采集不会再完成，旧密钥/旧算法密文自动升级重加密
const interrupted = await app.collector.markInterrupted();
if (interrupted) app.log.warn({ runs: interrupted }, '上次没跑完的采集已标为中断');
const resealed = await app.resealSecrets().catch((err) => {
  app.log.warn({ err }, '敏感配置重加密失败');
  return 0;
});
if (resealed) app.log.info({ count: resealed }, '已使用当前主密钥重加密历史敏感配置');

// 定时任务：增量采集、接口层 / 播放层健康检测、清理。关闭时后台仍可手动触发
if (config.runScheduler) app.tasks.start();
else app.log.info('RUN_SCHEDULER=false：定时任务未启动');

let startupCleanup: Promise<void> = Promise.resolve();
let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, '正在关闭');
  const forceExit = setTimeout(() => {
    app.log.error('优雅关闭超时，强制退出');
    process.exit(1);
  }, 20_000);
  forceExit.unref?.();
  try {
    await app.close();
    await Promise.race([
      startupCleanup,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 3_000);
        t.unref?.();
      }),
    ]);
    await handle.close();
    clearTimeout(forceExit);
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, '关闭过程发生错误');
    clearTimeout(forceExit);
    process.exit(1);
  }
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.host, port: config.port });

// 耗时的数据清洗放到监听端口之后异步执行，避免阻塞冷启动与容器探活
startupCleanup = (async () => {
  const badYears = await app.collector.clearBadYears();
  if (badYears) app.log.info({ videos: badYears }, '已清掉资源站填错的年份（今年以后或 1900 以前）');
  const areas = await app.collector.normalizeAreas();
  if (areas) app.log.info({ videos: areas }, '已统一地区写法');
})().catch((err) => {
  app.log.warn({ err }, '启动后数据清洗失败');
});
