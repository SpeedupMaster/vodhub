import type { AdFilterSettings, MergeSettings, SmtpSecurity } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { settings } from '../db/schema.ts';

export const DEFAULT_AD_FILTER: AdFilterSettings = { enabled: true, threshold: 60, maxRemoveRatio: 0.2 };

export const DEFAULT_TMDB: TmdbSettings = {
  keyEnc: null,
  apiBase: 'https://api.themoviedb.org/3',
  imageBase: 'https://image.tmdb.org/t/p',
  language: 'zh-CN',
  lastError: null,
};

/** 站点设置，读多写少，进程内缓存 */
export class SettingsService {
  private cache = new Map<string, unknown>();

  constructor(private db: Db) {}

  private async get<T>(key: string, fallback: T): Promise<T> {
    if (this.cache.has(key)) return this.cache.get(key) as T;
    const [row] = await this.db.select().from(settings).where(eq(settings.key, key));
    const value = row ? { ...fallback, ...(row.value as object) } : fallback;
    this.cache.set(key, value);
    return value as T;
  }

  private async set<T>(key: string, value: T) {
    await this.db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    this.cache.set(key, value);
  }

  adFilter() {
    return this.get('adFilter', DEFAULT_AD_FILTER);
  }

  async setAdFilter(patch: Partial<AdFilterSettings>) {
    const next = { ...(await this.adFilter()), ...patch };
    await this.set('adFilter', next);
    return next;
  }

  /** Telegram Bot：token 加密保存 */
  telegram() {
    return this.get<TelegramSettings>('telegram', { tokenEnc: null, botUsername: null });
  }

  async setTelegram(value: TelegramSettings) {
    await this.set('telegram', value);
  }

  /** Web Push 的 VAPID 密钥：私钥加密保存，首次使用时生成 */
  vapid() {
    return this.get<VapidSettings>('vapid', { publicKey: null, privateKeyEnc: null });
  }

  async setVapid(value: VapidSettings) {
    await this.set('vapid', value);
  }

  /** TMDB：API Key 加密保存；apiBase / imageBase 可以换成反向代理地址 */
  tmdb() {
    return this.get<TmdbSettings>('tmdb', DEFAULT_TMDB);
  }

  async setTmdb(patch: Partial<TmdbSettings>) {
    const next = { ...(await this.tmdb()), ...patch };
    await this.set('tmdb', next);
    return next;
  }

  /** 邮件推送用的 SMTP：密码加密保存 */
  smtp() {
    return this.get<SmtpSettings>('smtp', DEFAULT_SMTP);
  }

  async setSmtp(patch: Partial<SmtpSettings>) {
    const next = { ...(await this.smtp()), ...patch };
    await this.set('smtp', next);
    return next;
  }

  /** 疑似重复扫描的进度：扫描过的最大影片 ID */
  async mergeScanCursor() {
    return (await this.get<{ lastId: number }>('mergeScan', { lastId: 0 })).lastId;
  }

  async setMergeScanCursor(lastId: number) {
    await this.set('mergeScan', { lastId });
  }

  /** 影片自动合并策略（默认开启安全项后台自动合并） */
  mergeSettings() {
    return this.get<MergeSettings>('mergeSettings', { autoMergeSafe: true });
  }

  async setMergeSettings(patch: Partial<MergeSettings>) {
    const next = { ...(await this.mergeSettings()), ...patch };
    await this.set('mergeSettings', next);
    return next;
  }

  /** 站点开放注册开关（默认关闭） */
  registration() {
    return this.get<{ enabled: boolean }>('registration', { enabled: false });
  }

  async setRegistration(enabled: boolean) {
    const next = { enabled };
    await this.set('registration', next);
    return next;
  }
}

export interface TmdbSettings {
  keyEnc: string | null;
  apiBase: string;
  imageBase: string;
  language: string;
  lastError: string | null;
}

export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  user: string;
  passEnc: string | null;
  from: string;
  lastError: string | null;
}

export const DEFAULT_SMTP: SmtpSettings = {
  host: '',
  port: 465,
  security: 'tls',
  user: '',
  passEnc: null,
  from: '',
  lastError: null,
};

export interface TelegramSettings {
  tokenEnc: string | null;
  botUsername: string | null;
}

export interface VapidSettings {
  publicKey: string | null;
  privateKeyEnc: string | null;
}
