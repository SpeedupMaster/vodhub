import type { XMLParser } from 'fast-xml-parser';
import { type FetchLike, type LookupFn, readTextLimited, SafeFetchError, safeFetch } from '../net/safe-fetch.ts';
import { normalizeArea } from './area.ts';

export type { FetchLike };

/** 统一后的影片条目（JSON / XML 两种格式都转成这个） */
export interface CmsVod {
  remoteId: string;
  title: string;
  aliases: string[];
  remoteTypeId: number;
  typeName: string;
  poster: string | null;
  year: number | null;
  area: string | null;
  lang: string | null;
  remarks: string | null;
  actors: string | null;
  director: string | null;
  description: string | null;
  genres: string | null;
  doubanId: string | null;
  /** 源明确给出的完结标记；没有给出时为 null，由备注推断 */
  isEnd: boolean | null;
  totalEps: number | null;
  playFrom: string;
  playUrl: string;
  updatedAt: Date | null;
}

export interface CmsCategory {
  id: number;
  name: string;
  parentId: number | null;
}

export interface CmsPage {
  page: number;
  pageCount: number;
  total: number;
  list: CmsVod[];
}

export interface AppleCmsOptions {
  apiUrl: string;
  /** 备用接口地址：主地址请求失败时依次尝试 */
  backupUrls?: string[];
  /** 只决定请求用的 ac 参数；解析时按返回内容自动识别 JSON / XML */
  format: 'json' | 'xml';
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  fetch?: FetchLike;
  allowPrivate?: boolean;
  lookup?: LookupFn;
}

const str = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};
const int = (v: unknown): number | null => {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) ? n : null;
};
/** 资源站年份经常乱填（2030、0、19xx 之外的都有）：今年以后、1900 以前的都当作不知道 */
export const MIN_YEAR = 1900;
export function validYear(v: unknown, now = new Date()): number | null {
  const n = int(v);
  return n != null && n >= MIN_YEAR && n <= now.getFullYear() ? n : null;
}
const stripHtml = (s: string | null) =>
  s
    ? s
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim() || null
    : null;

/** 资源站的 vod_time 是北京时间，没有时区 */
export function parseCmsTime(v: unknown): Date | null {
  const s = str(v);
  if (!s) return null;
  if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
  const d = m ? new Date(`${m[1]}T${m[2]}+08:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 健康检测用的轻量探测结果 */
export interface CmsProbe {
  /** 实际成功的接口地址（可能是备用地址） */
  baseUrl: string;
  usedBackup: boolean;
  status: number;
  categories: number;
  listCount: number;
  /** 列表里最新一条的更新时间 */
  newest: Date | null;
}

export class CmsError extends Error {
  constructor(
    message: string,
    readonly url: string,
  ) {
    super(message);
  }
}

const MAX_CMS_BYTES = 16 * 1024 * 1024;

export class AppleCmsClient {
  private xml: XMLParser | null = null;

  constructor(private readonly opts: AppleCmsOptions) {
    this.lastBaseUrl = opts.apiUrl;
  }

  private async xmlParser(): Promise<XMLParser> {
    if (!this.xml) {
      const { XMLParser: Parser } = await import('fast-xml-parser');
      this.xml = new Parser({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        textNodeName: '#text',
        parseTagValue: false,
        isArray: (name) => ['video', 'ty', 'dd'].includes(name),
      });
    }
    return this.xml;
  }

  /** 最近一次请求成功用的接口地址 */
  lastBaseUrl: string;

  buildUrl(params: Record<string, string | number | undefined>, base = this.opts.apiUrl): string {
    const url = new URL(base);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  private async getOnce(url: string, retries: number): Promise<{ text: string; status: number }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await safeFetch(
          url,
          {
            headers: { 'user-agent': 'Mozilla/5.0 (VodHub collector)', accept: '*/*', ...this.opts.headers },
            signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15000),
          },
          {
            fetch: this.opts.fetch,
            allowPrivate: this.opts.allowPrivate,
            lookup: this.opts.lookup,
            maxRedirects: 5,
          },
        );
        if (!res.ok) throw new CmsError(`HTTP ${res.status}`, url);
        const text = await readTextLimited(res, MAX_CMS_BYTES, '资源站响应过大');
        return { text, status: res.status };
      } catch (err) {
        lastError = err;
        if (err instanceof CmsError && /^HTTP 4/.test(err.message)) break; // 4xx 不重试
        if (
          err instanceof SafeFetchError &&
          (err.code === 'INVALID_URL' ||
            err.code === 'PROTOCOL' ||
            err.code === 'PRIVATE_ADDRESS' ||
            err.code === 'BODY_TOO_LARGE')
        ) {
          break;
        }
        if (attempt < retries) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    const reason =
      lastError instanceof Error
        ? lastError.name === 'TimeoutError'
          ? `超时（>${this.opts.timeoutMs ?? 15000}ms）`
          : lastError.message
        : String(lastError);
    throw new CmsError(reason, url);
  }

  /**
   * 请求并解析：先试主地址（按 retries 重试），失败后依次试备用地址（各一次）。
   * 内容解析失败（被拦截成网页等）也会换下一个地址。
   */
  private async request(params: Record<string, string | number | undefined>) {
    const bases = [this.opts.apiUrl, ...(this.opts.backupUrls ?? [])];
    const errors: string[] = [];
    for (const [i, base] of bases.entries()) {
      const url = this.buildUrl(params, base);
      try {
        const { text, status } = await this.getOnce(url, i === 0 ? (this.opts.retries ?? 2) : 0);
        const parsed = await this.parse(text, url);
        this.lastBaseUrl = base;
        return { parsed, url, status, base, usedBackup: i > 0 };
      } catch (err) {
        errors.push(`${i === 0 ? '主地址' : `备用${i}`} ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new CmsError(`请求失败：${errors.join('；')}`, this.buildUrl(params));
  }

  private async parse(text: string, url: string): Promise<{ kind: 'json'; data: any } | { kind: 'xml'; data: any }> {
    const t = text.trim().replace(/^﻿/, '');
    if (t.startsWith('{')) {
      try {
        return { kind: 'json', data: JSON.parse(t) };
      } catch {
        throw new CmsError('返回内容不是合法的 JSON', url);
      }
    }
    if (t.startsWith('<')) {
      if (/^<(?:!doctype\s+html|html\b|head\b|body\b|script\b)/i.test(t)) {
        throw new CmsError('返回内容是网页而非接口 XML（可能是被拦截的网页）', url);
      }
      const data = (await this.xmlParser()).parse(t);
      if (!data || typeof data !== 'object' || !('rss' in data)) {
        throw new CmsError('返回内容不是合法的接口 XML（缺少 rss 节点）', url);
      }
      return { kind: 'xml', data };
    }
    throw new CmsError('返回内容既不是 JSON 也不是 XML（可能是被拦截的网页）', url);
  }

  async categories(): Promise<CmsCategory[]> {
    const { parsed } = await this.request({ ac: 'list' });
    if (parsed.kind === 'json') {
      const cls: any[] = Array.isArray(parsed.data.class) ? parsed.data.class : [];
      return cls
        .map((c) => ({ id: int(c.type_id)!, name: str(c.type_name) ?? '', parentId: int(c.type_pid) || null }))
        .filter((c) => c.id != null && c.name);
    }
    const tys: any[] = parsed.data?.rss?.class?.ty ?? [];
    return tys
      .map((t) => ({ id: int(t['@_id'])!, name: str(t['#text']) ?? '', parentId: null }))
      .filter((c) => c.id != null && c.name);
  }

  /** 健康检测：请求 ac=list&pg=1（不带播放地址，最轻），检查结构和最新数据时间 */
  async probe(): Promise<CmsProbe> {
    const { parsed, status, base, usedBackup, url } = await this.request({ ac: 'list', pg: 1 });
    let categories = 0;
    let times: unknown[] = [];
    if (parsed.kind === 'json') {
      const d = parsed.data;
      if (!d || typeof d !== 'object') throw new CmsError('返回结构异常', url);
      categories = Array.isArray(d.class) ? d.class.length : 0;
      const list: any[] = Array.isArray(d.list) ? d.list : [];
      times = list.map((v) => v?.vod_time);
    } else {
      const rss = parsed.data?.rss;
      if (!rss) throw new CmsError('返回结构异常（没有 rss 节点）', url);
      categories = (rss.class?.ty ?? []).length;
      times = ((rss.list?.video ?? []) as any[]).map((v) => v?.last);
    }
    const dates = times.map(parseCmsTime).filter((d): d is Date => d !== null);
    return {
      baseUrl: base,
      usedBackup,
      status,
      categories,
      listCount: times.length,
      newest: dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null,
    };
  }

  /** 拉一页带播放地址的列表。hours：只要最近 N 小时更新的；typeId：只要某个分类 */
  async page(params: { pg: number; hours?: number; typeId?: number; ids?: string[] }): Promise<CmsPage> {
    const { parsed } = await this.request({
      ac: this.opts.format === 'xml' ? 'videolist' : 'detail',
      pg: params.pg,
      h: params.hours,
      t: params.typeId,
      ids: params.ids?.join(','),
    });
    if (parsed.kind === 'json') {
      const d = parsed.data;
      const list: any[] = Array.isArray(d.list) ? d.list : [];
      return {
        page: int(d.page) ?? params.pg,
        pageCount: int(d.pagecount) ?? 1,
        total: int(d.total) ?? list.length,
        list: list.map((v) => this.fromJson(v)).filter((v): v is CmsVod => v !== null),
      };
    }
    const l = parsed.data?.rss?.list ?? {};
    const videos: any[] = l.video ?? [];
    return {
      page: int(l['@_page']) ?? params.pg,
      pageCount: int(l['@_pagecount']) ?? 1,
      total: int(l['@_recordcount']) ?? videos.length,
      list: videos.map((v) => this.fromXml(v)).filter((v): v is CmsVod => v !== null),
    };
  }

  private fromJson(v: any): CmsVod | null {
    const title = str(v.vod_name);
    const remoteId = str(v.vod_id);
    if (!title || !remoteId) return null;
    const isEndRaw = v.vod_isend;
    return {
      remoteId,
      title,
      aliases: (str(v.vod_sub) ?? '')
        .split(/[,，/、]/)
        .map((s) => s.trim())
        .filter((s) => s && s !== title),
      remoteTypeId: int(v.type_id) ?? 0,
      typeName: str(v.type_name) ?? '',
      poster: str(v.vod_pic),
      year: validYear(v.vod_year),
      area: normalizeArea(str(v.vod_area)),
      lang: str(v.vod_lang),
      remarks: str(v.vod_remarks),
      actors: str(v.vod_actor),
      director: str(v.vod_director),
      description: stripHtml(str(v.vod_content) ?? str(v.vod_blurb)),
      genres: str(v.vod_class),
      doubanId: int(v.vod_douban_id) ? String(int(v.vod_douban_id)) : null,
      isEnd: isEndRaw == null || isEndRaw === '' ? null : String(isEndRaw) === '1',
      totalEps: int(v.vod_total) || null,
      playFrom: str(v.vod_play_from) ?? '',
      playUrl: str(v.vod_play_url) ?? '',
      updatedAt: parseCmsTime(v.vod_time),
    };
  }

  private fromXml(v: any): CmsVod | null {
    const title = str(v.name);
    const remoteId = str(v.id);
    if (!title || !remoteId) return null;
    const dds: any[] = v.dl?.dd ?? [];
    return {
      remoteId,
      title,
      aliases: [],
      remoteTypeId: int(v.tid) ?? 0,
      typeName: str(v.type) ?? '',
      poster: str(v.pic),
      year: validYear(v.year),
      area: normalizeArea(str(v.area)),
      lang: str(v.lang),
      remarks: str(v.note),
      actors: str(v.actor),
      director: str(v.director),
      description: stripHtml(str(v.des)),
      genres: null,
      doubanId: null,
      isEnd: null,
      totalEps: null,
      playFrom: dds.map((d) => str(d['@_flag']) ?? '').join('$$$'),
      playUrl: dds.map((d) => str(typeof d === 'string' ? d : d['#text']) ?? '').join('$$$'),
      updatedAt: parseCmsTime(v.last),
    };
  }
}
