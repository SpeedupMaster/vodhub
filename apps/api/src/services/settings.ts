import type { AdFilterSettings } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { settings } from '../db/schema.ts';

export const DEFAULT_AD_FILTER: AdFilterSettings = { enabled: true, threshold: 60, maxRemoveRatio: 0.1 };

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
}

export interface TelegramSettings {
  tokenEnc: string | null;
  botUsername: string | null;
}

export interface VapidSettings {
  publicKey: string | null;
  privateKeyEnc: string | null;
}
