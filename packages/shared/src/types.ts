/** API 响应类型，前后端共用 */

export interface Category {
  id: number;
  slug: string;
  name: string;
}

export interface VideoCard {
  id: number;
  title: string;
  poster: string | null;
  year: number | null;
  area: string | null;
  remarks: string | null;
  isFinished: boolean;
  latestEp: number | null;
  totalEps: number | null;
  categoryId: number | null;
  updatedAt: string;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EpisodeRef {
  key: string;
  label: string;
}

export interface LineInfo {
  id: number;
  name: string;
  sourceId: number;
  sourceName: string;
  episodes: EpisodeRef[];
}

export interface HistoryEntry {
  videoId: number;
  epKey: string;
  epLabel: string;
  lineId: number | null;
  positionSec: number;
  durationSec: number;
  updatedAt: string;
}

export interface VideoDetail {
  video: VideoCard & {
    aliases: string[];
    lang: string | null;
    genres: string | null;
    director: string | null;
    actors: string | null;
    description: string | null;
    category: Category | null;
  };
  lines: LineInfo[];
  history: HistoryEntry | null;
}

export interface PlayCandidate {
  lineId: number;
  lineName: string;
  sourceName: string;
  episodeId: number;
  /** 实际播放地址：开启去广告时是本站代理地址 */
  url: string;
  /** 资源站原始地址（代理失败或关闭去广告时直连） */
  rawUrl: string;
  adFiltered: boolean;
}

export interface SkipPrefs {
  /** 片头长度：从 0 秒到片头结束的秒数 */
  introSec: number | null;
  /** 片尾长度：距离结尾的秒数（各集时长略有差异，用倒数更稳） */
  outroSec: number | null;
}

export interface PlayInfo {
  video: { id: number; title: string };
  episode: EpisodeRef;
  /** 按优先级排序：指定线路 → 上次线路 → 源权重 */
  candidates: PlayCandidate[];
  prev: EpisodeRef | null;
  next: EpisodeRef | null;
  /** 仅当历史记录正好是这一集时返回，用于续播 */
  resumeSec: number | null;
  skip: SkipPrefs;
}

export interface HomeData {
  continueWatching: (HistoryEntry & { video: VideoCard })[];
  latest: { category: Category; items: VideoCard[] }[];
}

export interface SourceSummary {
  id: number;
  name: string;
  apiUrl: string;
  format: 'json' | 'xml';
  enabled: boolean;
  weight: number;
  requestIntervalMs: number;
  headers: Record<string, string>;
  adFilter: boolean;
  lastCollectedAt: string | null;
  categoriesTotal: number;
  categoriesMapped: number;
  videoCount: number;
  running: boolean;
}

export interface SourceCategory {
  remoteTypeId: number;
  remoteName: string;
  remoteParentId: number | null;
  categoryId: number | null;
}

export interface CollectRun {
  id: number;
  sourceId: number;
  sourceName: string;
  mode: 'full' | 'incremental';
  status: 'running' | 'ok' | 'error';
  pages: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SourceTestResult {
  ok: boolean;
  latencyMs: number;
  categories: number;
  total: number;
  pageCount: number;
  sample: { title: string; lines: number; hlsLines: number }[];
  error?: string;
}

// ---------------------------------------------------------------- 去广告

export interface AdFilterSettings {
  enabled: boolean;
  threshold: number;
  maxRemoveRatio: number;
}

export interface AdRuleItem {
  id: number;
  name: string;
  kind: 'host' | 'path' | 'regex';
  pattern: string;
  points: number;
  sourceId: number | null;
  sourceName: string | null;
  enabled: boolean;
  hits7d: number;
}

export interface AdRulesOverview {
  settings: AdFilterSettings;
  builtin: { id: string; name: string; points: number; desc: string; hits7d: number }[];
  rules: AdRuleItem[];
}

export interface AdDebugResult {
  /** 实际分析的 media playlist 地址（输入是 master 时会自动选最高码率） */
  mediaUrl: string;
  note: string | null;
  report: import('./hls.ts').AdReport;
  /** 原始 m3u8 的行（地址已转为绝对地址），标出被移除的行 */
  lines: { text: string; removed: boolean }[];
}

// ---------------------------------------------------------------- 影片管理

export interface AdminVideoRow {
  id: number;
  title: string;
  year: number | null;
  category: string | null;
  latestEp: number | null;
  sourceCount: number;
  updatedAt: string;
}

export interface AdminVideoSource {
  id: number;
  sourceId: number;
  sourceName: string;
  remoteVodId: string;
  remoteTitle: string;
  remarks: string | null;
  lines: number;
  episodes: number;
}

export interface AdminVideoDetail {
  video: AdminVideoRow & { aliases: string[] };
  sources: AdminVideoSource[];
}
