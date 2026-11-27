import type { OffsiteInfo, OffsiteInput } from '@vodhub/shared';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable, type Transform } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { AppError } from '../errors.ts';
import { Sealer } from '../notify/secrets.ts';
import { createEncryptStream, DecryptStream, ENC_SUFFIX, encryptedSize, MIN_PASSPHRASE, opensWith, PROBE_LEN } from './backup-crypto.ts';
import type { BackupService } from './backups.ts';
import type { OffsiteSettings, SettingsService } from './settings.ts';

export class OffsiteError extends AppError {}

/** 本地备份的文件名（远端也只管理这种名字的文件） */
const NAME_RE = /^vodhub-\d{8}-\d{6}\.(tar\.gz|dump)(\.enc)?$/;
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TIMEOUT_MS = 30_000;
/** 上传大文件的超时 */
const UPLOAD_TIMEOUT_MS = 30 * 60_000;
/** 最多记住几个旧口令（只为重新加密远端旧备份） */
const MAX_OLD_PASSES = 20;
/** remoteKeys 里的特殊值：未加密 / 还没确认过用的哪个口令 */
const PLAIN = 'plain';
const UNKNOWN = '?';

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
  /** 下载（M10）；head 时只要开头这么多字节 */
  get(name: string, head?: number): Promise<Response>;
  /** 覆盖已有文件，中途失败不能把原文件弄坏（M10） */
  replace(name: string, body: { stream: () => ReadableStream; size: number }): Promise<void>;
}

/** 远端文件的总长度（206 看 Content-Range，200 看 Content-Length） */
function totalSize(res: Response): number {
  const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1];
  const n = Number(range ?? res.headers.get('content-length') ?? NaN);
  if (!Number.isFinite(n) || n < 0) throw new OffsiteError('远端没有返回文件大小，无法重新加密');
  return n;
}

/** 读响应开头 n 字节，然后断开 */
async function readHead(res: Response, n: number): Promise<Buffer> {
  const reader = res.body!.getReader();
  const parts: Uint8Array[] = [];
  let len = 0;
  while (len < n) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    len += value.length;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(parts).subarray(0, n);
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
    async get(name, head) {
      const url = objectUrl(name);
      const headers = { ...sign('GET', url), ...(head ? { range: `bytes=0-${head - 1}` } : {}) };
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(head ? TIMEOUT_MS : UPLOAD_TIMEOUT_MS) });
      await check(res, '下载');
      return res;
    },
    // S3 的 PUT 本身是原子的：上传不完整时原对象不变
    async replace(name, body) {
      await this.put(name, body);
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
    async get(name, head) {
      const headers = { ...auth, ...(head ? { range: `bytes=0-${head - 1}` } : {}) };
      const res = await fetchImpl(fileUrl(name), { headers, signal: AbortSignal.timeout(head ? TIMEOUT_MS : UPLOAD_TIMEOUT_MS) });
      await check(res, '下载');
      return res;
    },
    // 先传到临时文件，传完整了再 MOVE 覆盖：中途失败原文件还在
    async replace(name, body) {
      const tmp = `${name}.part`;
      try {
        await this.put(tmp, body);
        const res = await fetchImpl(fileUrl(tmp), {
          method: 'MOVE',
          headers: { ...auth, destination: fileUrl(name), overwrite: 'T' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await check(res, '替换文件');
      } catch (err) {
        await this.remove(tmp).catch(() => undefined);
        throw err;
      }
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
  private rekeying: Promise<string> | null = null;
  /** 上传和重新加密排队进行，不会同时改远端 */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly settings: SettingsService,
    private readonly backups: BackupService,
    opts: { secretKey: string; oldSecretKey?: string | null; fetch?: Fetch; now?: () => number },
  ) {
    this.sealer = new Sealer(opts.secretKey, opts.oldSecretKey);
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
      staleCount: staleNames(s).length,
      rekeying: this.rekeying !== null,
      lastRekey: s.lastRekey,
    };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => undefined);
    return p;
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
      const same = !!p && !!cur.passEnc && this.sealer.open<string>(cur.passEnc) === p;
      if (!same) {
        // 旧口令另存一份（同样加密），之后可以把远端用旧口令加密的备份换成新口令
        const oldId = passIdOf(cur);
        if (cur.passEnc && oldId) next.oldPasses = [...cur.oldPasses.filter((o) => o.id !== oldId), { id: oldId, enc: cur.passEnc }].slice(-MAX_OLD_PASSES);
        next.passEnc = p ? this.sealer.seal(p) : null;
        next.passId = p ? randomBytes(6).toString('hex') : null;
      }
    }
    next.encrypt = input.encrypt ?? cur.encrypt;
    if (next.encrypt && !next.passEnc) throw new OffsiteError('开启加密需要设置口令');
    // 换了存储位置、开关加密或换了口令，之前的上传记录不再适用（下次重新上传最新备份）
    const where = (o: OffsiteSettings) =>
      o.kind === 's3' ? `s3|${o.s3.endpoint}|${o.s3.bucket}|${o.s3.prefix}` : o.kind === 'webdav' ? `webdav|${o.webdav.url}` : 'none';
    if (where(next) !== where(cur)) Object.assign(next, { remoteKeys: {}, oldPasses: [], lastRekey: null });
    if (where(next) !== where(cur) || next.encrypt !== cur.encrypt || (next.encrypt && next.passId !== cur.passId)) {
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
    this.running ??= this.serial(() => this.doUpload(force)).finally(() => (this.running = null));
    return this.running;
  }

  /** 加密口令（M10） */
  private passphrase(s: OffsiteSettings): string {
    const pass = s.passEnc ? this.sealer.open<string>(s.passEnc) : null;
    if (!pass) throw new OffsiteError('加密口令无法读取（COOKIE_SECRET 变了？），请重新设置口令');
    return pass;
  }

  /** 记下远端现有文件各用的哪个口令，删掉已经不在远端的记录，不再需要的旧口令也一起忘掉 */
  private async recordRemote(names: string[], set: Record<string, string> = {}) {
    const s = await this.settings.offsite();
    const keys: Record<string, string> = {};
    for (const n of names) keys[n] = set[n] ?? s.remoteKeys[n] ?? (n.endsWith(ENC_SUFFIX) ? UNKNOWN : PLAIN);
    const used = new Set(Object.values(keys));
    // 还有没确认过的文件时旧口令都留着，说不定用得上
    const oldPasses = used.has(UNKNOWN) ? s.oldPasses : s.oldPasses.filter((o) => used.has(o.id));
    await this.settings.setOffsite({ ...s, remoteKeys: keys, oldPasses, remoteCount: names.length });
  }

  /**
   * 把远端不是用当前口令加密的备份（旧口令加密的、没加密的）都换成当前口令（M10）。
   * 下载、解密、再加密、上传都是流式的，不落本地盘；解不开的文件原样留着并报告。
   */
  rekey(): Promise<string> {
    this.rekeying ??= this.serial(() => this.doRekey()).finally(() => (this.rekeying = null));
    return this.rekeying;
  }

  private async doRekey(): Promise<string> {
    const s = await this.settings.offsite();
    const r = await this.remote();
    if (!r) return '未配置异地备份';
    if (!s.encrypt || !s.passEnc) throw new OffsiteError('先开启加密并设置口令');
    const passId = passIdOf(s)!;
    const pass = this.passphrase(s);
    const olds = s.oldPasses.flatMap((o) => {
      const p = this.sealer.open<string>(o.enc);
      return p ? [{ id: o.id, pass: p }] : [];
    });
    const done = { rekeyed: 0, encrypted: 0, ok: 0 };
    const failed: string[] = [];
    const broken: string[] = [];
    try {
      let files = (await r.list()).filter((f) => NAME_RE.test(f));
      const set: Record<string, string> = {};
      /** 处理明文时已经顺带处理过的 .enc */
      const handled = new Set<string>();
      const keyOf = async (name: string) => {
        const known = set[name] ?? s.remoteKeys[name];
        if (known && known !== UNKNOWN) return known;
        // 不知道用的哪个口令：读开头一块挨个试，当前口令优先
        const res = await r.get(name, PROBE_LEN);
        const total = totalSize(res);
        const head = await readHead(res, Math.min(PROBE_LEN, total));
        for (const c of [{ id: passId, pass }, ...olds]) if (await opensWith(head, total, c.pass)) return (set[name] = c.id);
        return null;
      };
      // 未加密的备份：加密后传成 .enc，再删掉明文
      for (const name of files.filter((f) => !f.endsWith(ENC_SUFFIX))) {
        const target = name + ENC_SUFFIX;
        try {
          if (!(files.includes(target) && (await keyOf(target)) === passId)) {
            const res = await r.get(name);
            const size = encryptedSize(totalSize(res));
            const enc = await createEncryptStream(pass);
            await r.replace(target, { stream: () => pipeThrough(res, enc), size });
            set[target] = passId;
            done.encrypted++;
          } else done.ok++;
          await r.remove(name);
          handled.add(target);
          files = [...files.filter((f) => f !== name && f !== target), target];
          await this.recordRemote(files, set);
        } catch (err) {
          broken.push(`${name}：${errText(err)}`);
        }
      }
      for (const name of files.filter((f) => f.endsWith(ENC_SUFFIX))) {
        if (handled.has(name)) continue;
        try {
          const id = await keyOf(name);
          if (id === passId) {
            done.ok++;
            continue;
          }
          const old = olds.find((o) => o.id === id);
          if (!old) {
            failed.push(name);
            continue;
          }
          const res = await r.get(name);
          // 分块方式不变，所以重新加密后大小和原文件一样
          const size = totalSize(res);
          const enc = await createEncryptStream(pass);
          await r.replace(name, { stream: () => pipeThrough(res, new DecryptStream(old.pass), enc), size });
          set[name] = passId;
          done.rekeyed++;
          // 每完成一份就记下来：中途断了下次不用重来
          await this.recordRemote(files, set);
        } catch (err) {
          // 文件损坏（解到一半认证失败）或者网络出错：原文件不动，接着处理下一份
          broken.push(`${name}：${errText(err)}`);
        }
      }
      await this.recordRemote(files, set);
      const parts = [
        done.rekeyed ? `重新加密 ${done.rekeyed} 份` : '',
        done.encrypted ? `加密了 ${done.encrypted} 份原来没加密的` : '',
        done.ok ? `${done.ok} 份本来就是当前口令` : '',
        failed.length ? `${failed.length} 份用现有的口令都解不开（${failed.join('、')}），原样保留` : '',
        broken.length ? `${broken.length} 份没处理成功，原文件没动（${broken.join('；')}）` : '',
      ].filter(Boolean);
      const message = parts.length ? parts.join('，') : '远端没有备份';
      const ok = !failed.length && !broken.length;
      await this.settings.setOffsite({ ...(await this.settings.offsite()), lastRekey: { at: new Date(this.now()).toISOString(), message, ok } });
      return message;
    } catch (err) {
      const message = `重新加密中断：${errText(err)}${done.rekeyed + done.encrypted ? `（已完成 ${done.rekeyed + done.encrypted} 份）` : ''}`;
      await this.settings.setOffsite({ ...(await this.settings.offsite()), lastRekey: { at: new Date(this.now()).toISOString(), message, ok: false } });
      throw new OffsiteError(message);
    }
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
        const enc = await createEncryptStream(this.passphrase(s));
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
      await this.recordRemote(remote.slice(0, s.keep), { [remoteName]: s.encrypt ? passIdOf(s)! : PLAIN });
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

// ---------------------------------------------------------------- 口令记录（M10）

/** 当前口令的编号；M10 之前设置的口令没有编号，记作 p0 */
function passIdOf(s: OffsiteSettings): string | null {
  return s.passEnc ? (s.passId ?? 'p0') : null;
}

/** 远端不是用当前口令加密的文件（加密关着时不算） */
function staleNames(s: OffsiteSettings): string[] {
  if (!s.encrypt || !s.passEnc) return [];
  const id = passIdOf(s);
  return Object.entries(s.remoteKeys)
    .filter(([, k]) => k !== id)
    .map(([n]) => n);
}

/** 把下载的响应体接到 first（→ last）上，返回给 fetch 当请求体；任何一段出错整条流都报错，上传随之中止 */
function pipeThrough(res: Response, first: Transform, last: Transform = first): ReadableStream {
  const src = Readable.fromWeb(res.body as WebReadableStream);
  src.once('error', (e) => first.destroy(e));
  if (first !== last) {
    first.once('error', (e) => last.destroy(e));
    first.pipe(last);
  }
  src.pipe(first);
  return Readable.toWeb(last) as ReadableStream;
}

/** 错误说明；fetch 的请求体出错时真正的原因在 cause 里 */
function errText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return '连接超时';
  const cause = err.cause instanceof Error ? err.cause : null;
  return cause && err.message === 'fetch failed' ? cause.message : err.message;
}
