import type { OffsiteInfo, OffsiteInput } from '@vodhub/shared';
import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Sealer } from '../notify/secrets.ts';
import { createEncryptStream, ENC_SUFFIX, encryptedSize, MIN_PASSPHRASE } from './backup-crypto.ts';
import type { BackupService } from './backups.ts';
import type { OffsiteSettings, SettingsService } from './settings.ts';

export class OffsiteError extends Error {}

/** 本地备份的文件名（远端也只管理这种名字的文件） */
const NAME_RE = /^vodhub-\d{8}-\d{6}\.(tar\.gz|dump)(\.enc)?$/;
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TIMEOUT_MS = 30_000;
/** 上传大文件的超时 */
const UPLOAD_TIMEOUT_MS = 30 * 60_000;

type Fetch = (url: string, init?: RequestInit & { duplex?: 'half' }) => Promise<Response>;

// ---------------------------------------------------------------- AWS Signature V4

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s).digest();
/** RFC 3986 编码（S3 要求连 ! ' ( ) * 也编码） */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** 额外参与签名的请求头（小写名） */
  headers?: Record<string, string>;
  /** 请求体的 SHA-256；流式上传用 UNSIGNED-PAYLOAD */
  payloadHash?: string;
  now: Date;
  service?: string;
}

/** 生成 S3 请求要带的头（Authorization、x-amz-date、x-amz-content-sha256） */
export function signV4(i: SignInput): Record<string, string> {
  const u = new URL(i.url);
  const amzDate = i.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const date = amzDate.slice(0, 8);
  const payloadHash = i.payloadHash ?? EMPTY_SHA256;
  const headers: Record<string, string> = {
    host: u.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...Object.fromEntries(Object.entries(i.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
  };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]!.trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const path = u.pathname
    .split('/')
    .map((seg) => rfc3986(decodeURIComponent(seg)))
    .join('/');
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [i.method, path || '/', query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const service = i.service ?? 's3';
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secretKey}`, date), i.region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _host, ...rest } = headers;
  return {
    ...rest,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

// ---------------------------------------------------------------- 存储后端

interface Remote {
  /** 上传前的准备（WebDAV 建目录） */
  prepare(): Promise<void>;
  put(name: string, body: { stream: () => ReadableStream; size: number } | string): Promise<void>;
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
}

function decodeXml(s: string) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

async function check(res: Response, what: string) {
  if (res.ok) return;
  const text = (await res.text().catch(() => '')).slice(0, 300);
  const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
  throw new OffsiteError(`${what}失败：HTTP ${res.status}${code ? ` ${code}` : ''}`);
}

function s3Remote(cfg: OffsiteSettings['s3'], secretKey: string, fetchImpl: Fetch, now: () => number): Remote {
  const endpoint = new URL(cfg.endpoint);
  const prefix = cfg.prefix.replace(/^\/+/, '').replace(/\/*$/, cfg.prefix.trim() ? '/' : '');
  const base = cfg.pathStyle
    ? `${endpoint.origin}${endpoint.pathname.replace(/\/$/, '')}/${cfg.bucket}`
    : `${endpoint.protocol}//${cfg.bucket}.${endpoint.host}${endpoint.pathname.replace(/\/$/, '')}`;
  const objectUrl = (name: string) => `${base}/${(prefix + name).split('/').map(rfc3986).join('/')}`;
  const sign = (method: string, url: string, extra: Record<string, string> = {}, payloadHash?: string) =>
    signV4({ method, url, region: cfg.region || 'us-east-1', accessKey: cfg.accessKey, secretKey, headers: extra, payloadHash, now: new Date(now()) });

  return {
    async prepare() {},
    async put(name, body) {
      const url = objectUrl(name);
      if (typeof body === 'string') {
        const headers = sign('PUT', url, { 'content-type': 'text/plain; charset=utf-8' }, sha256hex(body));
        await check(await fetchImpl(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) }), '上传');
        return;
      }
      const headers = { ...sign('PUT', url, {}, 'UNSIGNED-PAYLOAD'), 'content-length': String(body.size), 'content-type': 'application/octet-stream' };
      await check(
        await fetchImpl(url, { method: 'PUT', headers, body: body.stream(), duplex: 'half', signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) }),
        '上传',
      );
    },
    async list() {
      const url = `${base}/?list-type=2&prefix=${rfc3986(prefix)}`;
      const res = await fetchImpl(url, { headers: sign('GET', url), signal: AbortSignal.timeout(TIMEOUT_MS) });
      await check(res, '列出文件');
      const xml = await res.text();
      return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => decodeXml(m[1]!).slice(prefix.length)).filter((n) => !n.includes('/'));
    },
    async remove(name) {
      const url = objectUrl(name);
      const res = await fetchImpl(url, { method: 'DELETE', headers: sign('DELETE', url), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status !== 404) await check(res, '删除');
    },
  };
}

function webdavRemote(cfg: OffsiteSettings['webdav'], password: string, fetchImpl: Fetch): Remote {
  const dir = cfg.url.replace(/\/*$/, '/');
  const auth: Record<string, string> = cfg.user ? { authorization: `Basic ${Buffer.from(`${cfg.user}:${password}`).toString('base64')}` } : {};
  const fileUrl = (name: string) => dir + encodeURIComponent(name);
  return {
    async prepare() {
      // 目录不存在时建一层；已存在返回 405，忽略
      const res = await fetchImpl(dir, { method: 'MKCOL', headers: auth, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok && res.status !== 405 && res.status !== 301) await check(res, '创建目录');
    },
    async put(name, body) {
      if (typeof body === 'string') {
        await check(await fetchImpl(fileUrl(name), { method: 'PUT', headers: { ...auth, 'content-type': 'text/plain; charset=utf-8' }, body, signal: AbortSignal.timeout(TIMEOUT_MS) }), '上传');
        return;
      }
      await check(
        await fetchImpl(fileUrl(name), {
          method: 'PUT',
          headers: { ...auth, 'content-length': String(body.size), 'content-type': 'application/octet-stream' },
          body: body.stream(),
          duplex: 'half',
          signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        }),
        '上传',
      );
    },
    async list() {
      const res = await fetchImpl(dir, {
        method: 'PROPFIND',
        headers: { ...auth, depth: '1', 'content-type': 'application/xml; charset=utf-8' },
        body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await check(res, '列出文件');
      const xml = await res.text();
      return [...xml.matchAll(/<(?:[\w-]+:)?href>([^<]+)<\/(?:[\w-]+:)?href>/gi)]
        .map((m) => decodeURIComponent(decodeXml(m[1]!)).replace(/\/+$/, '').split('/').pop() ?? '')
        .filter(Boolean);
    },
    async remove(name) {
      const res = await fetchImpl(fileUrl(name), { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status !== 404) await check(res, '删除');
    },
  };
}

// ---------------------------------------------------------------- 服务

const isHttp = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * 异地备份：每日备份完成后上传到 S3 兼容存储（AWS S3、Cloudflare R2、MinIO、Backblaze B2 等）
 * 或 WebDAV（Nextcloud、坚果云等），远端只保留最近 keep 份。密钥加密后保存在数据库。
 */
export class OffsiteService {
  private readonly sealer: Sealer;
  private readonly fetchImpl: Fetch;
  private readonly now: () => number;
  private running: Promise<string> | null = null;

  constructor(
    private readonly settings: SettingsService,
    private readonly backups: BackupService,
    opts: { secretKey: string; fetch?: Fetch; now?: () => number },
  ) {
    this.sealer = new Sealer(opts.secretKey);
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init as RequestInit));
    this.now = opts.now ?? Date.now;
  }

  async info(): Promise<OffsiteInfo> {
    const s = await this.settings.offsite();
    return {
      kind: s.kind,
      s3: { endpoint: s.s3.endpoint, region: s.s3.region, bucket: s.s3.bucket, prefix: s.s3.prefix, accessKey: s.s3.accessKey, pathStyle: s.s3.pathStyle, hasSecret: !!s.s3.secretEnc },
      webdav: { url: s.webdav.url, user: s.webdav.user, hasPassword: !!s.webdav.passEnc },
      keep: s.keep,
      lastUploadAt: s.lastUploadAt,
      lastFile: s.lastFile,
      lastError: s.lastError,
      remoteCount: s.remoteCount,
      encrypt: s.encrypt,
      hasPassphrase: !!s.passEnc,
      uploading: this.running !== null,
    };
  }

  /** 保存配置；密钥 / 密码不传表示不改，传空串表示清除 */
  async save(input: OffsiteInput): Promise<OffsiteInfo> {
    const cur = await this.settings.offsite();
    const next: OffsiteSettings = { ...cur, kind: input.kind, keep: input.keep, lastError: null };
    if (input.s3) {
      const endpoint = input.s3.endpoint.trim().replace(/\/+$/, '');
      if (input.kind === 's3' && !isHttp(endpoint)) throw new OffsiteError('S3 服务地址应以 http:// 或 https:// 开头');
      const bucket = input.s3.bucket.trim();
      if (input.kind === 's3' && !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(bucket)) throw new OffsiteError('存储桶名称不对（小写字母、数字、点和短横线）');
      next.s3 = {
        endpoint,
        region: input.s3.region.trim() || 'us-east-1',
        bucket,
        prefix: input.s3.prefix.trim().replace(/^\/+/, ''),
        accessKey: input.s3.accessKey.trim(),
        pathStyle: input.s3.pathStyle,
        secretEnc: input.s3.secretKey === undefined ? cur.s3.secretEnc : input.s3.secretKey ? this.sealer.seal(input.s3.secretKey) : null,
      };
      if (input.kind === 's3' && (!next.s3.accessKey || !next.s3.secretEnc)) throw new OffsiteError('请填写 Access Key 和 Secret Key');
    }
    if (input.webdav) {
      const url = input.webdav.url.trim();
      if (input.kind === 'webdav' && !isHttp(url)) throw new OffsiteError('WebDAV 地址应以 http:// 或 https:// 开头');
      next.webdav = {
        url,
        user: input.webdav.user.trim(),
        passEnc: input.webdav.password === undefined ? cur.webdav.passEnc : input.webdav.password ? this.sealer.seal(input.webdav.password) : null,
      };
    }
    if (input.passphrase !== undefined) {
      const p = input.passphrase;
      if (p && [...p].length < MIN_PASSPHRASE) throw new OffsiteError(`加密口令至少 ${MIN_PASSPHRASE} 个字符`);
      next.passEnc = p ? this.sealer.seal(p) : null;
    }
    next.encrypt = input.encrypt ?? cur.encrypt;
    if (next.encrypt && !next.passEnc) throw new OffsiteError('开启加密需要设置口令');
    // 换了存储位置、开关加密或换了口令，之前的上传记录不再适用（下次重新上传最新备份）
    const where = (o: OffsiteSettings) =>
      o.kind === 's3' ? `s3|${o.s3.endpoint}|${o.s3.bucket}|${o.s3.prefix}` : o.kind === 'webdav' ? `webdav|${o.webdav.url}` : 'none';
    if (where(next) !== where(cur) || next.encrypt !== cur.encrypt || (next.encrypt && input.passphrase)) {
      Object.assign(next, { lastFile: null, lastUploadAt: null, remoteCount: null });
    }
    await this.settings.setOffsite(next);
    return this.info();
  }

  private async remote(): Promise<Remote | null> {
    const s = await this.settings.offsite();
    if (s.kind === 's3') {
      const secret = s.s3.secretEnc ? this.sealer.open<string>(s.s3.secretEnc) : null;
      if (!secret) throw new OffsiteError('S3 密钥无法读取（COOKIE_SECRET 变了？），请重新填写');
      return s3Remote(s.s3, secret, this.fetchImpl, this.now);
    }
    if (s.kind === 'webdav') {
      const pass = s.webdav.passEnc ? (this.sealer.open<string>(s.webdav.passEnc) ?? '') : '';
      return webdavRemote(s.webdav, pass, this.fetchImpl);
    }
    return null;
  }

  async enabled() {
    return (await this.settings.offsite()).kind !== 'none';
  }

  /** 上传一个测试文件、列出、再删掉，确认配置可用 */
  async test(): Promise<{ ok: true; files: number }> {
    const r = await this.remote();
    if (!r) throw new OffsiteError('先选择存储类型并保存');
    const name = `vodhub-test-${this.now()}.txt`;
    await r.prepare();
    await r.put(name, `VodHub 异地备份测试文件，可以删除。${new Date(this.now()).toISOString()}`);
    const files = await r.list();
    await r.remove(name);
    if (!files.includes(name)) throw new OffsiteError('上传成功但列不出文件：检查前缀 / 目录和权限');
    return { ok: true, files: files.filter((f) => NAME_RE.test(f)).length };
  }

  /** 把最新的本地备份传上去（已经传过就跳过，force 时重传），再清理远端多余的备份 */
  upload(force = false): Promise<string> {
    this.running ??= this.doUpload(force).finally(() => (this.running = null));
    return this.running;
  }

  private async doUpload(force: boolean): Promise<string> {
    const s = await this.settings.offsite();
    const r = await this.remote();
    if (!r) return '未配置异地备份';
    const [latest] = await this.backups.list();
    if (!latest) return '还没有本地备份';
    if (!force && s.lastFile === latest.name) return `最新备份 ${latest.name} 已上传`;
    try {
      const path = this.backups.path(latest.name);
      const st = await stat(path);
      let remoteName = latest.name;
      let body = { stream: () => Readable.toWeb(createReadStream(path)) as ReadableStream, size: st.size };
      if (s.encrypt) {
        const pass = s.passEnc ? this.sealer.open<string>(s.passEnc) : null;
        if (!pass) throw new OffsiteError('加密口令无法读取（COOKIE_SECRET 变了？），请重新设置口令');
        const enc = await createEncryptStream(pass);
        remoteName += ENC_SUFFIX;
        body = {
          stream: () => {
            const src = createReadStream(path);
            src.once('error', (e) => enc.destroy(e));
            return Readable.toWeb(src.pipe(enc)) as ReadableStream;
          },
          size: encryptedSize(st.size),
        };
      }
      await r.prepare();
      await r.put(remoteName, body);
      const remote = (await r.list()).filter((f) => NAME_RE.test(f)).sort((a, b) => b.localeCompare(a));
      for (const old of remote.slice(s.keep)) await r.remove(old);
      await this.settings.setOffsite({
        ...(await this.settings.offsite()),
        lastFile: latest.name,
        lastUploadAt: new Date(this.now()).toISOString(),
        lastError: null,
        remoteCount: Math.min(remote.length, s.keep),
      });
      return `已上传 ${remoteName}（${(body.size / 1024 / 1024).toFixed(1)} MB${s.encrypt ? '，已加密' : ''}），远端保留 ${Math.min(remote.length, s.keep)} 份`;
    } catch (err) {
      const msg = err instanceof Error ? (err.name === 'TimeoutError' ? '连接超时' : err.message) : String(err);
      await this.settings.setOffsite({ ...(await this.settings.offsite()), lastError: msg });
      throw new OffsiteError(`异地备份失败：${msg}`);
    }
  }
}
