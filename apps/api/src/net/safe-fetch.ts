import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { FetchLike } from '../collector/applecms.ts';
import { AppError } from '../errors.ts';

export type LookupFn = (host: string) => Promise<{ address: string }[]>;

export type SafeFetchErrorCode = 'INVALID_URL' | 'PROTOCOL' | 'PRIVATE_ADDRESS' | 'DNS' | 'REDIRECT';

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

/** 是否内网 / 本机 / 保留地址（防 SSRF） */
export function isPrivateAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  const ver = isIP(clean);
  if (ver === 0) return true;

  let v4 = ver === 4 ? clean : null;
  const lower = clean.toLowerCase();
  if (!v4) {
    const mappedDot = lower.match(/^(?:(?:0{1,4}:){0,5}|::)ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDot) {
      v4 = mappedDot[1]!;
    } else {
      const mappedHex = lower.match(/^(?:(?:0{1,4}:){0,5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (mappedHex) {
        const hi = Number.parseInt(mappedHex[1]!, 16);
        const lo = Number.parseInt(mappedHex[2]!, 16);
        v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }
  if (v4) {
    const parts = v4.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts as [number, number, number, number];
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
  // IPv6：未指定、环回、ULA (fc00::/7)、链路本地 (fe80::/10)、多播 (ff00::/8)、丢弃/映射前缀
  if (lower === '::' || lower === '::1') return true;
  if (/^(?:0{1,4}:){7}0{0,3}[01]$/.test(lower)) return true;
  return (
    /^f[cd]/.test(lower) ||
    /^fe[89ab]/.test(lower) ||
    /^ff/.test(lower) ||
    /^::ffff:/i.test(lower) ||
    /^100::/.test(lower) ||
    /^64:ff9b::/.test(lower)
  );
}

/**
 * 判断本次请求是否启用 DNS/IP 私网拦截：
 * - allowPrivate === true：跳过；
 * - allowPrivate === false 或显式传入 lookup：严格拦截；
 * - 注入了自定义测试 fetch（!== globalThis.fetch）且未传 lookup / allowPrivate：默认跳过，兼容测试虚拟域名；
 * - 生产默认 fetch：严格拦截。
 */
export function shouldEnforcePrivateCheck(opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {}): boolean {
  if (opts.allowPrivate === true) return false;
  if (opts.allowPrivate === false) return true;
  if (opts.lookup) return true;
  if (opts.fetch && opts.fetch !== globalThis.fetch) return false;
  return true;
}

/** 校验目标 URL 协议合法，并在需要时通过 DNS 解析核验全部 IP 均非内网/保留地址 */
export async function assertSafeUrl(raw: string, opts: Pick<SafeFetchOptions, 'fetch' | 'lookup' | 'allowPrivate'> = {}): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError('地址无效', 400, 'INVALID_URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new SafeFetchError('只支持 http / https 地址', 400, 'PROTOCOL');
  }
  if (!shouldEnforcePrivateCheck(opts)) return u;

  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === 'metadata.google.internal') {
    throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
  }

  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
    return u;
  }

  const lookupFn: LookupFn = opts.lookup ?? ((h) => dnsLookup(h, { all: true }));
  let addrs: { address: string }[];
  try {
    addrs = await lookupFn(host);
  } catch (err) {
    throw new SafeFetchError(`域名解析失败：${err instanceof Error ? err.message : String(err)}`, 502, 'DNS');
  }
  if (addrs.length === 0) throw new SafeFetchError('域名无法解析', 502, 'DNS');
  if (addrs.some((a) => isPrivateAddress(a.address))) {
    throw new SafeFetchError('不允许访问内网或保留地址', 400, 'PRIVATE_ADDRESS');
  }
  return u;
}

/**
 * 带 SSRF 防护的出站请求：
 * - 手动跟随最多 maxRedirects 次重定向；
 * - 每一跳均校验 http/https 协议及全部解析 IP 非内网/保留地址；
 * - 跨源重定向时剥离 Authorization / Cookie 头。
 */
export async function safeFetch(url: string, init: RequestInit = {}, opts: SafeFetchOptions = {}): Promise<Response> {
  const fetchFn: FetchLike = opts.fetch ?? globalThis.fetch;
  const maxRedirects = Math.max(0, Math.min(10, opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS));
  let current = url;
  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;
  let headers = init.headers;

  for (let i = 0; ; i++) {
    const parsed = await assertSafeUrl(current, opts);
    let signal = init.signal ?? undefined;
    if (opts.timeoutMs != null) {
      const timeoutSig = AbortSignal.timeout(opts.timeoutMs);
      signal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    }

    const res = await fetchFn(parsed.href, {
      ...init,
      method,
      body,
      headers,
      redirect: 'manual',
      ...(signal ? { signal } : {}),
    });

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
