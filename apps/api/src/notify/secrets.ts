import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const V2_SALT = 'vodhub-seal-v2';
const IV_LEN = 12;
const TAG_LEN = 16;

const deriveV1 = (secret: string) => createHash('sha256').update(`vodhub-seal:${secret}`).digest();
const deriveV2 = (secret: string, purpose: string) => Buffer.from(hkdfSync('sha256', secret, V2_SALT, purpose, 32));

function tryDecrypt<T>(key: Buffer, iv: Buffer, tag: Buffer, data: Buffer): T | null {
  if (iv.length !== IV_LEN || tag.length !== TAG_LEN) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
    decipher.setAuthTag(tag);
    const text = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function parseSealed(sealed: string): { version: 'v1' | 'v2'; iv: Buffer; tag: Buffer; data: Buffer } | null {
  const parts = sealed.split('.');
  if (parts.length !== 4) return null;
  const [v, iv, tag, data] = parts as [string, string, string, string];
  if ((v !== 'v1' && v !== 'v2') || !iv || !tag) return null;
  return {
    version: v,
    iv: Buffer.from(iv, 'base64url'),
    tag: Buffer.from(tag, 'base64url'),
    data: Buffer.from(data, 'base64url'),
  };
}

/**
 * 敏感配置（2FA 密钥、推送渠道、SMTP、TMDB 等）AES-256-GCM 加密入库。
 * - v2 使用 HKDF-SHA256 按用途（purpose）派生独立子密钥，避免跨子系统密钥复用；
 * - 解密同时兼容历史默认 purpose（'seal'）、历史 v1 格式，以及密钥轮换期传入的 oldSecret。
 */
export class Sealer {
  private readonly keyV2: Buffer;
  private readonly keyV1: Buffer;
  private readonly oldKeyV2: Buffer | null;
  private readonly oldKeyV1: Buffer | null;
  private readonly legacyKeyV2: Buffer | null;
  private readonly oldLegacyKeyV2: Buffer | null;

  constructor(secret: string, oldSecret?: string | null, purpose = 'seal') {
    this.keyV2 = deriveV2(secret, purpose);
    this.keyV1 = deriveV1(secret);
    const old = oldSecret && oldSecret !== secret ? oldSecret : null;
    this.oldKeyV2 = old ? deriveV2(old, purpose) : null;
    this.oldKeyV1 = old ? deriveV1(old) : null;
    this.legacyKeyV2 = purpose !== 'seal' ? deriveV2(secret, 'seal') : null;
    this.oldLegacyKeyV2 = purpose !== 'seal' && old ? deriveV2(old, 'seal') : null;
  }

  seal(value: unknown): string {
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv('aes-256-gcm', this.keyV2, iv, { authTagLength: TAG_LEN });
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return ['v2', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(
      '.',
    );
  }

  /** 解不开（密钥变了 / 数据损坏）时返回 null；兼容 v2（含历史默认 purpose）与历史 v1，并自动回退 oldSecret */
  open<T>(sealed: string): T | null {
    const parsed = parseSealed(sealed);
    if (!parsed) return null;
    if (parsed.version === 'v2') {
      for (const key of [this.keyV2, this.oldKeyV2, this.legacyKeyV2, this.oldLegacyKeyV2]) {
        if (!key) continue;
        const out = tryDecrypt<T>(key, parsed.iv, parsed.tag, parsed.data);
        if (out !== null) return out;
      }
      return null;
    }
    const curV1 = tryDecrypt<T>(this.keyV1, parsed.iv, parsed.tag, parsed.data);
    if (curV1 !== null) return curV1;
    return this.oldKeyV1 ? tryDecrypt<T>(this.oldKeyV1, parsed.iv, parsed.tag, parsed.data) : null;
  }

  /**
   * 该密文是否需要用当前主密钥与当前 purpose 重加密为 v2：
   * - 仍是历史 v1 格式且当前实例能解开；
   * - 或是 v2 格式但只能用 oldSecret 或历史默认 purpose（'seal'）解开。
   */
  needsReseal(sealed: string): boolean {
    const parsed = parseSealed(sealed);
    if (!parsed) return false;
    if (parsed.version === 'v2') {
      if (tryDecrypt(this.keyV2, parsed.iv, parsed.tag, parsed.data) !== null) return false;
      for (const key of [this.oldKeyV2, this.legacyKeyV2, this.oldLegacyKeyV2]) {
        if (key && tryDecrypt(key, parsed.iv, parsed.tag, parsed.data) !== null) return true;
      }
      return false;
    }
    if (tryDecrypt(this.keyV1, parsed.iv, parsed.tag, parsed.data) !== null) return true;
    return this.oldKeyV1 !== null && tryDecrypt(this.oldKeyV1, parsed.iv, parsed.tag, parsed.data) !== null;
  }
}

export const fingerprint = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
