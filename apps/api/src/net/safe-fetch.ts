import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { AppError } from '../errors.ts';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type LookupFn = (host: string) => Promise<{ address: string }[]>;

export type SafeFetchErrorCode = 'INVALID_URL' | 'PROTOCOL' | 'PRIVATE_ADDRESS' | 'DNS' | 'REDIRECT' | 'BODY_TOO_LARGE';

export class SafeFetchError extends AppError {
  constructor(
    message: string,
    status = 400,
    readonly code: SafeFetchErrorCode = 'INVALID_URL',
  ) {
    super(message, status);
  }
}

export interface SafeFetchOptions {
  /** 自定义 fetch（测试注入时默认跳过真实 DNS 私网拦截，除非同时传了 lookup 或 allowPrivate: false） */
  fetch?: FetchLike;
  /** 自定义 DNS 解析函数 */
  lookup?: LookupFn;
  /** 是否允许访问内网/保留地址 */
  allowPrivate?: boolean;
  /** 最大重定向跳数（默认 5） */
  maxRedirects?: number;
  /** 可选超时（毫秒） */
  timeoutMs?: number;
}

const DEFAULT_MAX_REDIRECTS = 5;

function isPrivateIPv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** 将合法 IPv6 字符串解析为 8 个 16 位整数字段 */
function parseIPv6(ip: string): number[] | null {
  const lower = ip.toLowerCase();
  const doubleColon = lower.indexOf('::');
  if (doubleColon !== -1 && lower.indexOf('::', doubleColon + 2) !== -1) return null;

  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = tok.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push(((octets[0]! << 8) | octets[1]!) >>> 0, ((octets[2]! << 8) | octets[3]!) >>> 0);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColon === -1) {
    const groups = parseSide(lower);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(lower.slice(0, doubleColon));
  const right = parseSide(lower.slice(doubleColon + 2));
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** 是否内网 / 本机 / 保留地址（防 SSRF） */
export function isPrivateAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  const ver = isIP(clean);
  if (ver === 0) return true;

  if (ver === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    return isPrivateIPv4(parts[0]!, parts[1]!, parts[2]!);
  }

  const g = parseIPv6(clean);
  if (!g) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = g as [number, number, number, number, number, number, number, number];

  // IPv4-mapped ::ffff:0:0/96：按内嵌 IPv4 判定（公网映射如 ::ffff:8.8.8.8 放行，私网映射拦截）
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPrivateIPv4((h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff);
  }
  // 未指定 ::、环回 ::1 以及已废弃 IPv4-compatible ::/96
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
  // IPv4-translated ::ffff:0:0:0/96
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) return true;
  // NAT64 well-known 64:ff9b::/96 与 local-use 64:ff9b:1::/48
  if (h0 === 0x0064 && h1 === 0xff9b && ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 0x0001)) return true;
  // Discard 100::/64
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  // Teredo 2001::/32、Benchmarking 2001:2::/48、Documentation 2001:db8::/32
  if (h0 === 0x2001 && (h1 === 0 || (h1 === 0x0002 && h2 === 0) || h1 === 0x0db8)) return true;
  // 6to4 2002::/16
  if (h0 === 0x2002) return true;
  // ULA fc00::/7、Link-local fe80::/10、Site-local fec0::/10、Multicast ff00::/8
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
  return false;
}

/**
 * 判断本次请求是否启用 DNS/IP 私网拦截：
 * - allowPrivate === true：跳过；
 * - allowPrivate === false 或显式传入 lookup：严格拦截；
 * - 注入了自定义测试 fetch（!== globalThis.fetch）且未传 lookup / allowPrivate：默认跳过，兼容测试虚拟域名；
 * - 生产默认 fetch：严格拦截。
 */
export function shouldEnforcePrivateCheck(
  opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {},
): boolean {
  if (opts.allowPrivate === true) return false;
  if (opts.allowPrivate === false) return true;
  if (opts.lookup) return true;
  if (opts.fetch && opts.fetch !== globalThis.fetch) return false;
  return true;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** 校验主机名/IP 非内网或保留地址，并返回解析出的合法 IP 列表（供 DNS 固定与 SMTP 等非 HTTP 连接使用） */
export async function assertSafeHost(
  rawHost: string,
  opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {},
): Promise<ResolvedAddress[]> {
  const host = rawHost
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) throw new SafeFetchError('地址无效', 400, 'INVALID_URL');
  if (!shouldEnforcePrivateCheck(opts)) return [];

  if (host === 'localhost' || host.endsWith('.localhost') || host === 'metadata.google.internal') {
    throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
  }

  const ipVer = isIP(host);
  if (ipVer) {
    if (isPrivateAddress(host)) throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
    return [{ address: host, family: ipVer as 4 | 6 }];
  }

  const lookupFn: LookupFn = opts.lookup ?? ((h) => dnsLookup(h, { all: true }));
  let addrs: { address: string }[];
  try {
    addrs = await lookupFn(host);
  } catch (err) {
    throw new SafeFetchError(`域名解析失败：${err instanceof Error ? err.message : String(err)}`, 502, 'DNS');
  }
  if (addrs.length === 0) throw new SafeFetchError('域名无法解析', 502, 'DNS');
  const resolved: ResolvedAddress[] = [];
  for (const a of addrs) {
    const clean = a.address.trim().replace(/^\[|\]$/g, '');
    const fam = isIP(clean);
    if (!fam || isPrivateAddress(clean)) {
      throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
    }
    resolved.push({ address: clean, family: fam as 4 | 6 });
  }
  return resolved;
}

async function resolveSafeUrl(
  raw: string,
  opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {},
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError('地址无效', 400, 'INVALID_URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new SafeFetchError('只支持 http / https 地址', 400, 'PROTOCOL');
  }
  const addresses = await assertSafeHost(u.hostname, opts);
  return { url: u, addresses };
}

/** 校验目标 URL 协议合法，并在需要时通过 DNS 解析核验全部 IP 均非内网/保留地址 */
export async function assertSafeUrl(
  raw: string,
  opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {},
): Promise<URL> {
  return (await resolveSafeUrl(raw, opts)).url;
}

async function bodyToBuffer(body: RequestInit['body'] | undefined): Promise<Buffer | null> {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (body instanceof ReadableStream) {
    const chunks: Uint8Array[] = [];
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  return Buffer.from(String(body));
}

function attachUrl(res: Response, href: string): Response {
  if (!res.url) {
    try {
      Object.defineProperty(res, 'url', { value: href, configurable: true });
    } catch {
      // 忽略只读实现
    }
  }
  return res;
}

/**
 * 使用 node:http / node:https 并将连接固定到 assertSafeHost 已校验的 IP，防止 DNS Rebinding。
 */
async function pinnedRequest(
  parsed: URL,
  method: string,
  body: RequestInit['body'] | undefined,
  headersInit: RequestInit['headers'] | undefined,
  signal: AbortSignal | undefined,
  addresses: ResolvedAddress[],
): Promise<Response> {
  if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  const payload = await bodyToBuffer(body);
  const reqHeaders: Record<string, string> = {};
  if (headersInit) {
    new Headers(headersInit).forEach((v, k) => {
      reqHeaders[k] = v;
    });
  }
  if (!('host' in reqHeaders)) reqHeaders.host = parsed.host;
  if (!('accept-encoding' in reqHeaders)) reqHeaders['accept-encoding'] = 'gzip, deflate, br';
  if (payload && !('content-length' in reqHeaders)) reqHeaders['content-length'] = String(payload.byteLength);

  const isHttps = parsed.protocol === 'https:';
  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const pinnedLookup = (_hostname: string, options: unknown, cb?: unknown) => {
    const callback = (typeof options === 'function' ? options : cb) as (
      err: NodeJS.ErrnoException | null,
      address?: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const optsObj = typeof options === 'object' && options !== null ? (options as { all?: boolean }) : {};
    if (optsObj.all) {
      callback(
        null,
        addresses.map((a) => ({ address: a.address, family: a.family })),
      );
    } else {
      const first = addresses[0]!;
      callback(null, first.address, first.family);
    }
  };

  return new Promise<Response>((resolve, reject) => {
    const reqOpts: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname: rawHost,
      port,
      path: parsed.pathname + parsed.search,
      method,
      headers: reqHeaders,
      lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps && !isIP(rawHost) ? { servername: rawHost.replace(/\.+$/, '') } : {}),
    };

    const req = isHttps ? https.request(reqOpts) : http.request(reqOpts);
    let settled = false;

    const onAbort = () => {
      const err = signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      req.destroy(err instanceof Error ? err : new Error(String(err)));
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(signal?.aborted ? (signal.reason ?? err) : err);
      }
    });

    req.on('response', (incoming) => {
      if (settled) {
        incoming.resume();
        return;
      }
      settled = true;
      const status = incoming.statusCode ?? 502;
      const resHeaders = new Headers();
      for (const [k, v] of Object.entries(incoming.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) resHeaders.append(k, item);
        } else {
          resHeaders.set(k, v);
        }
      }

      const nullBody =
        method === 'HEAD' || status === 204 || status === 205 || status === 304 || (status >= 300 && status < 400);
      if (nullBody) {
        cleanup();
        incoming.resume();
        const res = new Response(null, { status, statusText: incoming.statusMessage ?? '', headers: resHeaders });
        resolve(attachUrl(res, parsed.href));
        return;
      }

      let stream: Readable = incoming;
      const enc = (incoming.headers['content-encoding'] ?? '').toLowerCase().trim();
      if (enc === 'gzip' || enc === 'x-gzip') {
        const dec = createGunzip();
        incoming.on('error', (e) => dec.destroy(e));
        stream = incoming.pipe(dec);
        resHeaders.delete('content-encoding');
        resHeaders.delete('content-length');
      } else if (enc === 'deflate') {
        const dec = createInflate();
        incoming.on('error', (e) => dec.destroy(e));
        stream = incoming.pipe(dec);
        resHeaders.delete('content-encoding');
        resHeaders.delete('content-length');
      } else if (enc === 'br') {
        const dec = createBrotliDecompress();
        incoming.on('error', (e) => dec.destroy(e));
        stream = incoming.pipe(dec);
        resHeaders.delete('content-encoding');
        resHeaders.delete('content-length');
      }

      incoming.once('end', cleanup);
      incoming.once('close', cleanup);
      incoming.once('error', cleanup);
      if (signal) {
        const onBodyAbort = () => {
          const err = signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
          stream.destroy(err instanceof Error ? err : new Error(String(err)));
        };
        signal.addEventListener('abort', onBodyAbort, { once: true });
        incoming.once('close', () => signal.removeEventListener('abort', onBodyAbort));
      }

      const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
      const res = new Response(webStream, { status, statusText: incoming.statusMessage ?? '', headers: resHeaders });
      resolve(attachUrl(res, parsed.href));
    });

    if (payload) req.end(payload);
    else req.end();
  });
}

/** 流式读取文本响应并在超出 maxBytes 时立即中止，避免无界内存膨胀 */
export async function readTextLimited(
  res: Response,
  maxBytes: number,
  tooBigMessage = '响应内容过大',
): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    void res.body?.cancel().catch(() => {});
    throw new SafeFetchError(tooBigMessage, 502, 'BODY_TOO_LARGE');
  }
  if (!res.body) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) throw new SafeFetchError(tooBigMessage, 502, 'BODY_TOO_LARGE');
    return Buffer.from(buf).toString('utf8');
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new SafeFetchError(tooBigMessage, 502, 'BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * 带 SSRF 防护的出站请求：
 * - 手动跟随最多 maxRedirects 次重定向；
 * - 每一跳均校验 http/https 协议及全部解析 IP 非内网/保留地址；
 * - 生产直连时将 TCP 连接固定到已校验 IP，防止 DNS Rebinding；
 * - 跨源重定向时剥离 Authorization / Cookie 头；
 * - 保证返回 Response 的 url 反映重定向后的最终地址。
 */
export async function safeFetch(url: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const fetchFn: FetchLike = opts.fetch ?? globalThis.fetch;
  const usePinned = (!opts.fetch || opts.fetch === globalThis.fetch) && shouldEnforcePrivateCheck(opts);
  const maxRedirects = Math.max(0, Math.min(10, opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS));
  let current = url;
  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;
  let headers = init.headers;

  for (let i = 0; ; i++) {
    const { url: parsed, addresses } = await resolveSafeUrl(current, opts);
    let signal = init.signal ?? undefined;
    if (opts.timeoutMs != null) {
      const timeoutSig = AbortSignal.timeout(opts.timeoutMs);
      signal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    }

    const res =
      usePinned && addresses.length > 0
        ? await pinnedRequest(parsed, method, body, headers, signal, addresses)
        : attachUrl(
            await fetchFn(parsed.href, {
              ...init,
              method,
              body,
              headers,
              redirect: 'manual',
              ...(signal ? { signal } : {}),
            }),
            parsed.href,
          );

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        void res.body?.cancel().catch(() => {});
        if (i >= maxRedirects) throw new SafeFetchError('重定向次数过多', 502, 'REDIRECT');
        let next: URL;
        try {
          next = new URL(loc, parsed);
        } catch {
          throw new SafeFetchError('重定向地址无效', 502, 'REDIRECT');
        }
        if (next.origin !== parsed.origin && headers) {
          const cleanHeaders = new Headers(headers);
          cleanHeaders.delete('authorization');
          cleanHeaders.delete('cookie');
          headers = cleanHeaders;
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          if (headers) {
            const cleanHeaders = new Headers(headers);
            cleanHeaders.delete('content-type');
            cleanHeaders.delete('content-length');
            headers = cleanHeaders;
          }
        }
        current = next.href;
        continue;
      }
    }

    return res;
  }
}
