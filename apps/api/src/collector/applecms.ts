import { XMLParser } from 'fast-xml-parser';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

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
  /** 只决定请求用的 ac 参数；解析时按返回内容自动识别 JSON / XML */
  format: 'json' | 'xml';
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  fetch?: FetchLike;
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
const stripHtml = (s: string | null) =>
  s
    ? s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() || null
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

export class CmsError extends Error {
  constructor(message: string, readonly url: string) {
    super(message);
  }
}

export class AppleCmsClient {
  private readonly fetchImpl: FetchLike;
  private readonly xml = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    parseTagValue: false,
    isArray: (name) => ['video', 'ty', 'dd'].includes(name),
  });

  constructor(private readonly opts: AppleCmsOptions) {
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  buildUrl(params: Record<string, string | number | undefined>): string {
    const url = new URL(this.opts.apiUrl);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  private async getText(url: string): Promise<string> {
    const retries = this.opts.retries ?? 2;
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          headers: { 'user-agent': 'Mozilla/5.0 (VodHub collector)', accept: '*/*', ...this.opts.headers },
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15000),
        });
        if (!res.ok) throw new CmsError(`HTTP ${res.status}`, url);
        return await res.text();
      } catch (err) {
        lastError = err;
        if (err instanceof CmsError && /^HTTP 4/.test(err.message)) break; // 4xx 不重试
        if (attempt < retries) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    const reason = lastError instanceof Error ? lastError.message : String(lastError);
    throw new CmsError(`请求失败：${reason}`, url);
  }

  private parse(text: string, url: string): { kind: 'json'; data: any } | { kind: 'xml'; data: any } {
    const t = text.trim().replace(/^﻿/, '');
    if (t.startsWith('{')) {
      try {
        return { kind: 'json', data: JSON.parse(t) };
      } catch {
        throw new CmsError('返回内容不是合法的 JSON', url);
      }
    }
    if (t.startsWith('<')) return { kind: 'xml', data: this.xml.parse(t) };
    throw new CmsError('返回内容既不是 JSON 也不是 XML（可能是被拦截的网页）', url);
  }

  async categories(): Promise<CmsCategory[]> {
    const url = this.buildUrl({ ac: 'list' });
    const parsed = this.parse(await this.getText(url), url);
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

  /** 拉一页带播放地址的列表。hours：只要最近 N 小时更新的；typeId：只要某个分类 */
  async page(params: { pg: number; hours?: number; typeId?: number; ids?: string[] }): Promise<CmsPage> {
    const url = this.buildUrl({
      ac: this.opts.format === 'xml' ? 'videolist' : 'detail',
      pg: params.pg,
      h: params.hours,
      t: params.typeId,
      ids: params.ids?.join(','),
    });
    const parsed = this.parse(await this.getText(url), url);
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
      aliases: (str(v.vod_sub) ?? '').split(/[,，/、]/).map((s) => s.trim()).filter((s) => s && s !== title),
      remoteTypeId: int(v.type_id) ?? 0,
      typeName: str(v.type_name) ?? '',
      poster: str(v.vod_pic),
      year: int(v.vod_year),
      area: str(v.vod_area),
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
      year: int(v.year),
      area: str(v.area),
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
