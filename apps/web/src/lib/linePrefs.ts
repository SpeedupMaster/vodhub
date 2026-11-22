import { mergeSpeeds, pruneSpeeds, recordSpeed, type SpeedBook } from '@vodhub/shared';
import { api } from '../api.ts';

/** 这台设备上各线路的速度记录；默认只存在本机，打开同步后才和同一账号的其他设备合并（M11） */
const KEY = 'vh.lineSpeed';
/** 这台设备是否参与同步（每台设备各自决定：家里 Wi-Fi 和手机流量测出来的速度不一定能通用） */
const SYNC_KEY = 'vh.lineSpeedSync';
const SYNCED_AT_KEY = 'vh.lineSpeedSyncedAt';
/** 打开播放页时，距离上次同步超过这么久才再拉一次 */
const PULL_EVERY_MS = 5 * 60_000;
/** 记下新速度后攒一会儿再上传 */
const PUSH_DELAY_MS = 20_000;
const SYNC_URL = '/api/account/line-speeds';

export function loadSpeeds(): SpeedBook {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? pruneSpeeds(raw as SpeedBook, Date.now()) : {};
  } catch {
    return {};
  }
}

function writeSpeeds(book: SpeedBook) {
  try {
    localStorage.setItem(KEY, JSON.stringify(book));
  } catch {
    // 隐私模式 / 存储满了：不记
  }
}

/** 记一次速度；bps 为 0 表示失败 */
export function saveSpeed(key: string, bps: number, alpha?: number) {
  writeSpeeds(recordSpeed(loadSpeeds(), key, bps, Date.now(), alpha));
  if (syncEnabled()) {
    dirty = true;
    schedulePush();
  }
}

/** 清除这台设备的记录；打开了同步时连同服务器上的一起清（其他设备下次同步时也会丢掉更早的记录） */
export async function clearSpeeds(): Promise<void> {
  localStorage.removeItem(KEY);
  dirty = false;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null;
  if (syncEnabled()) await api.account.clearLineSpeeds();
}

// ---------------------------------------------------------------- 多设备同步

let dirty = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<boolean> | null = null;

export function syncEnabled(): boolean {
  try {
    return localStorage.getItem(SYNC_KEY) === '1';
  } catch {
    return false;
  }
}

/** 打开时马上同步一次（先把本机已有的记录传上去，再取回其他设备的） */
export function setSyncEnabled(on: boolean): Promise<boolean> {
  try {
    if (on) localStorage.setItem(SYNC_KEY, '1');
    else {
      localStorage.removeItem(SYNC_KEY);
      localStorage.removeItem(SYNCED_AT_KEY);
    }
  } catch {
    return Promise.resolve(false);
  }
  return on ? syncSpeeds() : Promise.resolve(false);
}

/** 上传本机记录并取回合并结果；失败时什么都不改，下次再试 */
export function syncSpeeds(): Promise<boolean> {
  if (!syncEnabled()) return Promise.resolve(false);
  if (inflight) return inflight;
  dirty = false;
  inflight = api.account
    .syncLineSpeeds(loadSpeeds())
    .then(
      (r) => {
        // 请求期间本机可能又记了新速度：和服务器结果再合并一次，而不是直接覆盖
        writeSpeeds(mergeSpeeds(r.book, loadSpeeds(), Date.now(), r.clearedAt));
        localStorage.setItem(SYNCED_AT_KEY, String(Date.now()));
        return true;
      },
      () => {
        dirty = true;
        return false;
      },
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 播放页加载时调用：距离上次同步够久才拉，正在同步就复用 */
export function syncIfDue(): Promise<boolean> {
  if (!syncEnabled()) return Promise.resolve(false);
  if (inflight) return inflight;
  const last = Number(localStorage.getItem(SYNCED_AT_KEY) ?? 0);
  return Date.now() - last >= PULL_EVERY_MS || dirty ? syncSpeeds() : Promise.resolve(true);
}

/** 最多等 ms 毫秒：同步慢的时候不耽误起播，用本机已有的记录 */
export function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
}

function schedulePush() {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (dirty) void syncSpeeds();
  }, PUSH_DELAY_MS);
}

/** 离开页面时还没传的记录用 keepalive 发出去（拿不到结果，下次同步再取回） */
function flushOnHide() {
  if (!dirty || !syncEnabled()) return;
  dirty = false;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null;
  try {
    void fetch(SYNC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ book: loadSpeeds() }),
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => {});
  } catch {
    // 不支持 keepalive 的浏览器：下次打开播放页时再同步
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnHide();
  });
  window.addEventListener('pagehide', flushOnHide);
}
