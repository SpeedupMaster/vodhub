import type {
  AdDebugResult,
  AdFilterSettings,
  AdminCreateUserResult,
  AdminDashboard,
  AdminTask,
  AdminVideoDetail,
  AdminVideoRow,
  AdRulesOverview,
  AuthMe,
  BackupFile,
  CalendarWeek,
  Category,
  CategoryPurgeResult,
  CollectRun,
  FavoriteFolder,
  FavoritesData,
  FollowItem,
  FollowingData,
  HealthCheckRow,
  HistoryEntry,
  HomeData,
  KeywordSub,
  LoginResult,
  MergeBatchResult,
  MergeCandidateList,
  MergeMode,
  MergeScanResult,
  MergeSettings,
  NotificationList,
  NotifyPrefs,
  Paged,
  PlayInfo,
  PlayReportInput,
  PushChannelInfo,
  PushSetup,
  RecommendItem,
  SessionItem,
  SessionUser,
  SkipPrefs,
  SmtpInfo,
  SmtpSecurity,
  SourceCategory,
  SourceHealth,
  SourceHealthDetail,
  SourceSummary,
  SourceTestResult,
  StatsRange,
  SystemInfo,
  TmdbMatch,
  TwoFactorLoginResult,
  TwoFactorSetup,
  TwoFactorStatus,
  UserRole,
  UsersOverview,
  VideoCard,
  VideoDetail,
  WatchStats,
  YearReview,
} from '@vodhub/shared';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException ? err.name === 'AbortError' : err instanceof Error && err.name === 'AbortError';
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    // 已经在登录 / 注册页时不再跳转，否则 next 会一层层套下去
    if (!['/login', '/register', '/forgot'].includes(location.pathname)) {
      location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
    }
    throw new ApiError(401, '未登录');
  }
  const text = await res.text();
  let data: { error?: string } | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as { error?: string };
    } catch {
      if (!res.ok) throw new ApiError(res.status, `请求失败（${res.status}）`);
      throw new ApiError(res.status, '服务器返回了非预期格式');
    }
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `请求失败（${res.status}）`);
  return data as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export interface ListQuery {
  category?: string;
  year?: number;
  area?: string;
  status?: 'ongoing' | 'finished';
  sort?: 'updated' | 'year' | 'created';
  page?: number;
  pageSize?: number;
}

export interface HistoryInput {
  videoId: number;
  epKey: string;
  epLabel: string;
  lineId: number | null;
  positionSec: number;
  durationSec: number;
}

export interface SourceInput {
  name: string;
  apiUrl: string;
  format: 'json' | 'xml';
  enabled: boolean;
  weight: number;
  requestIntervalMs: number;
  headers: Record<string, string>;
  adFilter: boolean;
  backupUrls: string[];
}

export interface AdRuleInput {
  name: string;
  kind: 'host' | 'path' | 'regex';
  pattern: string;
  points: number;
  sourceId: number | null;
  enabled: boolean;
}

export interface AdDebugInput {
  url?: string;
  episodeId?: number;
  sourceId?: number | null;
  threshold?: number;
}

export const api = {
  me: () => request<AuthMe>('GET', '/api/auth/me'),
  login: (username: string, password: string) =>
    request<LoginResult>('POST', '/api/auth/login', { username, password }),
  login2fa: (code: string) => request<TwoFactorLoginResult>('POST', '/api/auth/login/2fa', { code }),
  forgot: (login: string) => request<{ ok: true }>('POST', '/api/auth/forgot', { login }),
  resetPassword: (login: string, code: string, password: string) =>
    request<LoginResult>('POST', '/api/auth/reset', { login, code, password }),
  logout: () => request<{ ok: true }>('POST', '/api/auth/logout'),
  register: (body: { username: string; password: string; displayName?: string }) =>
    request<{ ok: true }>('POST', '/api/auth/register', body),

  account: {
    update: (patch: {
      displayName?: string;
      username?: string;
      timezone?: string | null;
      hiddenCategories?: string[];
    }) => request<SessionUser>('PATCH', '/api/account', patch),
    password: (current: string, next: string) =>
      request<{ ok: true }>('POST', '/api/account/password', { current, next }),
    logoutOthers: () => request<{ ok: true }>('POST', '/api/account/logout-others', {}),
    sessions: () => request<SessionItem[]>('GET', '/api/account/sessions'),
    revokeSession: (id: string) =>
      request<{ ok: true; self: boolean }>('DELETE', `/api/account/sessions/${encodeURIComponent(id)}`),
    twoFactor: () => request<TwoFactorStatus>('GET', '/api/account/2fa'),
    twoFactorSetup: (password: string) => request<TwoFactorSetup>('POST', '/api/account/2fa/setup', { password }),
    twoFactorEnable: (code: string) => request<{ codes: string[] }>('POST', '/api/account/2fa/enable', { code }),
    twoFactorDisable: (password: string, code: string) =>
      request<{ ok: true }>('POST', '/api/account/2fa/disable', { password, code }),
    recoveryCodes: (code: string) => request<{ codes: string[] }>('POST', '/api/account/2fa/recovery', { code }),
  },

  categories: () => request<Category[]>('GET', '/api/categories'),
  home: (signal?: AbortSignal) => request<HomeData>('GET', '/api/home', undefined, signal),
  recommend: () => request<RecommendItem[]>('GET', '/api/recommend'),
  similar: (id: number, signal?: AbortSignal) =>
    request<VideoCard[]>('GET', `/api/videos/${id}/similar`, undefined, signal),
  videos: (q: ListQuery, signal?: AbortSignal) =>
    request<Paged<VideoCard>>('GET', `/api/videos${qs({ ...q })}`, undefined, signal),
  filters: (category?: string, signal?: AbortSignal) =>
    request<{ years: number[]; areas: string[] }>('GET', `/api/filters${qs({ category })}`, undefined, signal),
  search: (q: string, page = 1, signal?: AbortSignal) =>
    request<Paged<VideoCard>>('GET', `/api/search${qs({ q, page })}`, undefined, signal),
  detail: (id: number, signal?: AbortSignal) => request<VideoDetail>('GET', `/api/videos/${id}`, undefined, signal),
  play: (id: number, ep?: string, line?: number) => request<PlayInfo>('GET', `/api/play/${id}${qs({ ep, line })}`),
  savePrefs: (videoId: number, prefs: SkipPrefs) => request<{ ok: true }>('PUT', `/api/videos/${videoId}/prefs`, prefs),
  history: () => request<(HistoryEntry & { video: VideoCard })[]>('GET', '/api/history'),
  saveHistory: (h: HistoryInput) => request<{ ok: true }>('PUT', '/api/history', h),
  deleteHistory: (videoId: number) => request<{ ok: true }>('DELETE', `/api/history/${videoId}`),
  /** 页面关闭时保存进度：优先 sendBeacon（text/plain 免预检），不可用或失败时回退 keepalive fetch */
  saveHistoryOnUnload(h: HistoryInput) {
    const body = JSON.stringify(h);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const sent = navigator.sendBeacon('/api/history', new Blob([body], { type: 'text/plain;charset=UTF-8' }));
        if (sent) return;
      }
    } catch {
      // 回退到 keepalive fetch
    }
    void fetch('/api/history', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => {});
  },

  /** 播放器上报（用户层健康检测）；失败不影响播放 */
  report(r: PlayReportInput) {
    void fetch('/api/play/report', {
      method: 'POST',
      body: JSON.stringify(r),
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => {});
  },

  following: () => request<FollowingData>('GET', '/api/following'),
  follow: (videoId: number, notify?: boolean) =>
    request<{ notify: boolean }>('PUT', `/api/follows/${videoId}`, notify === undefined ? {} : { notify }),
  markFollowSeen: (videoId: number, ep: number) => request<FollowItem>('PUT', `/api/follows/${videoId}/seen`, { ep }),
  unfollow: (videoId: number) => request<{ ok: true }>('DELETE', `/api/follows/${videoId}`),
  addKeyword: (keyword: string) => request<KeywordSub[]>('POST', '/api/following/keywords', { keyword }),
  removeKeyword: (id: number) => request<KeywordSub[]>('DELETE', `/api/following/keywords/${id}`),

  calendar: (scope: 'following' | 'all', offset = 0, signal?: AbortSignal) =>
    request<CalendarWeek>('GET', `/api/calendar${qs({ scope, offset })}`, undefined, signal),

  favorites: () => request<FavoritesData>('GET', '/api/favorites'),
  updateFavorite: (videoId: number, patch: { folderId?: number | null; note?: string }) =>
    request<{ ok: true }>('PATCH', `/api/favorites/${videoId}`, patch),
  createFolder: (name: string) => request<FavoriteFolder>('POST', '/api/favorite-folders', { name }),
  renameFolder: (id: number, name: string) => request<{ ok: true }>('PATCH', `/api/favorite-folders/${id}`, { name }),
  deleteFolder: (id: number) => request<{ ok: true }>('DELETE', `/api/favorite-folders/${id}`),
  favorite: (videoId: number) => request<{ favorite: boolean }>('PUT', `/api/favorites/${videoId}`, {}),
  unfavorite: (videoId: number) => request<{ favorite: boolean }>('DELETE', `/api/favorites/${videoId}`),

  stats: (range: StatsRange, signal?: AbortSignal) =>
    request<WatchStats>('GET', `/api/stats${qs({ range })}`, undefined, signal),
  statsYear: (year?: number) => request<YearReview>('GET', `/api/stats/year${qs({ year })}`),
  statsCsvUrl: '/api/stats/export.csv',
  clearStats: () => request<{ ok: true }>('DELETE', '/api/stats'),

  notifications: () => request<NotificationList>('GET', '/api/notifications'),
  unread: () => request<{ unread: number }>('GET', '/api/notifications/unread'),
  readNotifications: (ids: number[]) => request<{ unread: number }>('POST', '/api/notifications/read', { ids }),
  readAllNotifications: () => request<{ unread: number }>('POST', '/api/notifications/read-all', {}),

  push: {
    setup: () => request<PushSetup>('GET', '/api/push/setup'),
    savePrefs: (p: Partial<NotifyPrefs>) => request<NotifyPrefs>('PUT', '/api/push/prefs', p),
    addChannel: (kind: 'bark' | 'webhook', url: string, name = '') =>
      request<PushChannelInfo>('POST', '/api/push/channels', { kind, url, name }),
    updateChannel: (id: number, patch: { name?: string; enabled?: boolean }) =>
      request<PushChannelInfo>('PATCH', `/api/push/channels/${id}`, patch),
    deleteChannel: (id: number) => request<{ ok: true }>('DELETE', `/api/push/channels/${id}`),
    testChannel: (id: number) =>
      request<{ ok: boolean; error: string | null }>('POST', `/api/push/channels/${id}/test`, {}),
    testInbox: () => request<{ id: number }>('POST', '/api/push/inbox/test', {}),
    addEmail: (address: string) => request<PushChannelInfo>('POST', '/api/push/email', { address }),
    verifyEmail: (id: number, code: string) =>
      request<PushChannelInfo>('POST', `/api/push/channels/${id}/verify`, { code }),
    resendEmail: (id: number) => request<PushChannelInfo>('POST', `/api/push/channels/${id}/resend`, {}),
    subscribeWebPush: (subscription: PushSubscriptionJSON, name: string) =>
      request<PushChannelInfo>('POST', '/api/push/webpush', { subscription, name }),
    unsubscribeWebPush: (endpoint: string) => request<{ ok: true }>('DELETE', '/api/push/webpush', { endpoint }),
    telegramBind: () =>
      request<{ code: string; link: string; expiresInSec: number }>('POST', '/api/push/telegram/bind', {}),
    telegramFinish: () => request<PushChannelInfo>('POST', '/api/push/telegram/bind/finish', {}),
    setTelegramToken: (token: string | null) =>
      request<{ configured: boolean; botUsername: string | null }>('PUT', '/api/admin/push/telegram', { token }),
  },

  admin: {
    sources: () => request<SourceSummary[]>('GET', '/api/admin/sources'),
    createSource: (s: SourceInput) => request<{ id: number }>('POST', '/api/admin/sources', s),
    updateSource: (id: number, s: Partial<SourceInput>) =>
      request<{ ok: true }>('PATCH', `/api/admin/sources/${id}`, s),
    deleteSource: (id: number) => request<{ ok: true }>('DELETE', `/api/admin/sources/${id}`),
    testSource: (id: number) => request<SourceTestResult>('POST', `/api/admin/sources/${id}/test`),
    categories: (id: number) => request<SourceCategory[]>('GET', `/api/admin/sources/${id}/categories`),
    refreshCategories: (id: number) =>
      request<{ count: number }>('POST', `/api/admin/sources/${id}/categories/refresh`),
    saveCategories: (id: number, items: { remoteTypeId: number; categoryId: number | null }[]) =>
      request<{ ok: true }>('PUT', `/api/admin/sources/${id}/categories`, items),
    purgeCategories: (id: number, remoteTypeIds: number[]) =>
      request<CategoryPurgeResult>('POST', `/api/admin/sources/${id}/categories/purge`, { remoteTypeIds }),
    collect: (id: number, mode: 'full' | 'incremental', hours?: number) =>
      request<{ runId: number }>('POST', `/api/admin/sources/${id}/collect`, { mode, hours }),
    sourceHealth: (id: number) => request<SourceHealthDetail>('GET', `/api/admin/sources/${id}/health`),
    probeSource: (id: number, play = true) =>
      request<{ api: HealthCheckRow; play: HealthCheckRow[]; health: SourceHealth }>(
        'POST',
        `/api/admin/sources/${id}/probe`,
        { play },
      ),
    resetSource: (id: number) => request<SourceHealth>('POST', `/api/admin/sources/${id}/reset`),
    dashboard: () => request<AdminDashboard>('GET', '/api/admin/dashboard'),
    tasks: () => request<AdminTask[]>('GET', '/api/admin/tasks'),
    runTask: (name: string, wait = false) => request<AdminTask>('POST', `/api/admin/tasks/${name}/run`, { wait }),
    runs: (sourceId?: number) => request<CollectRun[]>('GET', `/api/admin/runs${qs({ sourceId })}`),

    ads: () => request<AdRulesOverview>('GET', '/api/admin/ads'),
    saveAdSettings: (s: Partial<AdFilterSettings>) => request<AdFilterSettings>('PUT', '/api/admin/ads/settings', s),
    createAdRule: (r: AdRuleInput) => request<{ id: number }>('POST', '/api/admin/ads/rules', r),
    updateAdRule: (id: number, r: Partial<AdRuleInput>) =>
      request<{ ok: true }>('PATCH', `/api/admin/ads/rules/${id}`, r),
    deleteAdRule: (id: number) => request<{ ok: true }>('DELETE', `/api/admin/ads/rules/${id}`),
    debugAds: (input: AdDebugInput) => request<AdDebugResult>('POST', '/api/admin/ads/debug', input),

    merges: (limit = 200) => request<MergeCandidateList>('GET', `/api/admin/merges${qs({ limit })}`),
    setMergeSettings: (patch: Partial<MergeSettings>) =>
      request<MergeSettings>('PUT', '/api/admin/merges/settings', patch),
    scanMerges: (autoMerge = false) => request<MergeScanResult>('POST', '/api/admin/merges/scan', { autoMerge }),
    resolveMerge: (
      id: number,
      action: 'merge' | 'reject',
      keep: 'target' | 'video' = 'target',
      mode: MergeMode = 'smart',
    ) => request<{ ok: true; videoId: number | null }>('POST', `/api/admin/merges/${id}`, { action, keep, mode }),
    batchMerges: (ids: number[], action: 'merge' | 'reject', mode: MergeMode = 'smart') =>
      request<MergeBatchResult>('POST', '/api/admin/merges/batch', { ids, action, mode }),

    system: () => request<SystemInfo>('GET', '/api/admin/system'),
    saveSmtp: (p: { host: string; port: number; security: SmtpSecurity; user: string; pass?: string; from: string }) =>
      request<SmtpInfo>('PUT', '/api/admin/smtp', p),
    clearSmtp: () => request<SmtpInfo>('DELETE', '/api/admin/smtp'),
    testSmtp: (to: string) => request<{ ok: true }>('POST', '/api/admin/smtp/test', { to }),
    users: () => request<UsersOverview>('GET', '/api/admin/users'),
    createUser: (body: { username: string; displayName?: string; password?: string; role?: UserRole }) =>
      request<AdminCreateUserResult>('POST', '/api/admin/users', body),
    setRegistration: (enabled: boolean) =>
      request<{ enabled: boolean }>('PUT', '/api/admin/users/registration', { enabled }),
    updateUser: (key: string, patch: { role?: UserRole; disabled?: boolean; displayName?: string }) =>
      request<UsersOverview>('PATCH', `/api/admin/users/${encodeURIComponent(key)}`, patch),
    resetUserPassword: (key: string) =>
      request<{ password: string }>('POST', `/api/admin/users/${encodeURIComponent(key)}/password`, {}),
    resetUserTwoFactor: (key: string) =>
      request<UsersOverview>('POST', `/api/admin/users/${encodeURIComponent(key)}/2fa/reset`, {}),
    deleteUser: (key: string) => request<{ ok: true }>('DELETE', `/api/admin/users/${encodeURIComponent(key)}`),
    saveTmdb: (p: { key?: string | null; apiBase?: string; imageBase?: string; language?: string }) =>
      request<SystemInfo['tmdb']>('PUT', '/api/admin/tmdb', p),
    videoTmdb: (
      id: number,
      body:
        | { action: 'manual'; tmdbId: number; type: 'tv' | 'movie'; season: number | null }
        | { action: 'none' | 'rematch' },
    ) => request<{ tmdb: TmdbMatch | null }>('POST', `/api/admin/videos/${id}/tmdb`, body),
    backup: () => request<BackupFile>('POST', '/api/admin/backups'),
    deleteBackup: (name: string) => request<{ ok: true }>('DELETE', `/api/admin/backups/${encodeURIComponent(name)}`),
    clearImageCache: () => request<{ removed: number }>('DELETE', '/api/admin/images/cache'),

    videos: (q: string, page = 1) => request<Paged<AdminVideoRow>>('GET', `/api/admin/videos${qs({ q, page })}`),
    video: (id: number) => request<AdminVideoDetail>('GET', `/api/admin/videos/${id}`),
    mergeVideo: (targetId: number, fromId: number) =>
      request<{ ok: true }>('POST', `/api/admin/videos/${targetId}/merge`, { fromId }),
    splitSource: (videoSourceId: number) =>
      request<{ videoId: number }>('POST', `/api/admin/video-sources/${videoSourceId}/split`),
  },
};
