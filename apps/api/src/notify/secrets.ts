import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * 推送渠道配置（Bark 地址、Telegram Bot Token、VAPID 私钥等）用 AES-256-GCM 加密后入库。
 * 密钥由 COOKIE_SECRET 派生：更换 COOKIE_SECRET 后已保存的渠道需要重新配置。
 */
export class Sealer {
  private readonly key: Buffer;

  constructor(secret: string) {
    this.key = createHash('sha256').update(`vodhub-seal:${secret}`).digest();
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  /** 解不开（密钥变了 / 数据损坏）时返回 null */
  open<T>(sealed: string): T | null {
    const [v, iv, tag, data] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || data == null) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const text = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }
}

export const fingerprint = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
