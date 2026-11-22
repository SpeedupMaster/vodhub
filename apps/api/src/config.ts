import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** 向上找 .env（开发时在仓库根目录），找到就加载，不覆盖已有环境变量 */
function loadDotEnv() {
  let dir = here;
  for (let i = 0; i < 5; i++) {
    const file = resolve(dir, '.env');
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
    dir = resolve(dir, '..');
  }
}

/** 没有 COOKIE_SECRET 时（仅开发环境）加密推送渠道配置用的固定密钥 */
export const DEV_SECRET_KEY = 'vodhub-dev-only-secret-key';

export interface AppConfig {
  isProd: boolean;
  host: string;
  port: number;
  /** postgres://… 用 Postgres；pglite:<目录> 用内嵌 PGlite；memory: 用内存库（测试） */
  databaseUrl: string;
  /** 站点访问密码；为空时只允许在开发环境运行（不鉴权） */
  sitePassword: string;
  /** 启动时清除站长在数据库里的密码（忘记密码时临时打开） */
  resetOwnerPassword: boolean;
  cookieSecret: string;
  /** 只通过 HTTPS 发送登录 Cookie；默认生产环境开启，局域网 http 访问时设 COOKIE_SECURE=false */
  cookieSecure: boolean;
  runScheduler: boolean;
  collectIntervalMin: number;
  /** 加密推送渠道配置的密钥来源（COOKIE_SECRET）；未设置时用固定的开发密钥 */
  secretKey: string;
  /** 站点的对外地址（如 https://vod.example.com），外部推送里的链接用它拼绝对地址 */
  publicUrl: string | null;
  /** Web Push 的 VAPID subject（mailto: 或站点地址） */
  vapidSubject: string | null;
  webDist: string | null;
  /** 每日备份目录、保留份数、几点开始备份（服务器本地时间） */
  backupDir: string;
  backupKeep: number;
  backupHour: number;
  /** 海报图片代理：关闭时直接 302 到原图地址 */
  imageProxy: boolean;
  imageCacheDir: string;
  imageCacheMaxMb: number;
}

export function loadConfig(): AppConfig {
  loadDotEnv();
  const env = process.env;
  const isProd = env.NODE_ENV === 'production';

  const sitePassword = env.SITE_PASSWORD ?? '';
  if (isProd && !sitePassword) throw new Error('生产环境必须设置 SITE_PASSWORD');
  const cookieSecret = env.COOKIE_SECRET ?? '';
  if (isProd && cookieSecret.length < 32) throw new Error('生产环境必须设置至少 32 位的 COOKIE_SECRET');

  const webDistCandidates = [env.WEB_DIST, resolve(here, '../../web/dist'), resolve(here, '../web')].filter(Boolean) as string[];

  return {
    isProd,
    // 没有密码时只监听本机，避免局域网里的人无需登录就能访问
    host: env.HOST ?? (sitePassword ? '0.0.0.0' : '127.0.0.1'),
    port: Number(env.PORT ?? 8787),
    databaseUrl: env.DATABASE_URL || `pglite:${resolve(here, '../../../data/pglite')}`,
    sitePassword,
    resetOwnerPassword: env.RESET_OWNER_PASSWORD === 'true' || env.RESET_OWNER_PASSWORD === '1',
    cookieSecret: cookieSecret || randomBytes(32).toString('hex'),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProd,
    runScheduler: env.RUN_SCHEDULER !== 'false',
    collectIntervalMin: Math.max(5, Number(env.COLLECT_INTERVAL_MIN ?? 20)),
    secretKey: cookieSecret || DEV_SECRET_KEY,
    publicUrl: env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/+$/, '') : null,
    vapidSubject: env.VAPID_SUBJECT || null,
    backupDir: env.BACKUP_DIR ? resolve(env.BACKUP_DIR) : resolve(here, '../../../data/backups'),
    backupKeep: Math.max(1, Math.min(90, Number(env.BACKUP_KEEP ?? 7) || 7)),
    backupHour: Math.max(0, Math.min(23, Number(env.BACKUP_HOUR ?? 4) || 0)),
    imageProxy: env.IMAGE_PROXY !== 'false',
    imageCacheDir: env.IMAGE_CACHE_DIR ? resolve(env.IMAGE_CACHE_DIR) : resolve(here, '../../../data/image-cache'),
    imageCacheMaxMb: Math.max(16, Number(env.IMAGE_CACHE_MAX_MB ?? 1024) || 1024),
    webDist: webDistCandidates.find((d) => existsSync(resolve(d, 'index.html'))) ?? null,
  };
}
