<script setup lang="ts">
import { preferFastest, speedKey, type PlayCandidate, type PlayInfo, type VideoCard, type VideoDetail } from '@vodhub/shared';
import Hls, { ErrorDetails, ErrorTypes, Events } from 'hls.js';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api, type HistoryInput } from '../api.ts';
import EpisodeGrid from '../components/EpisodeGrid.vue';
import PlayerControls from '../components/PlayerControls.vue';
import { clearSpeeds, loadSpeeds, saveSpeed, setSyncEnabled, syncEnabled, syncIfDue, within } from '../lib/linePrefs.ts';
import { measure, speedText, type SpeedResult } from '../lib/speedtest.ts';

/** 首帧超时：超过这个时间还没加载出画面，就换下一条线路 */
const FIRST_FRAME_TIMEOUT_MS = 15_000;
/** 同步测速记录最多等这么久，慢了就先用本机的记录起播 */
const SYNC_WAIT_MS = 1_500;
const SAVE_INTERVAL_MS = 15_000;
const PREFS_KEY = 'vh.player';

interface PlayerPrefs {
  adFilter: boolean;
  skip: boolean;
  autoNext: boolean;
  /** 优先用这台设备上测得较快的线路（M9） */
  preferFast: boolean;
}

function loadPrefs(): PlayerPrefs {
  const base: PlayerPrefs = { adFilter: true, skip: true, autoNext: true, preferFast: true };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return base;
  }
}

interface AdInfo {
  removed: number;
  seconds: number;
  skipped: boolean;
}

/** 解析代理返回的 x-vodhub-ads 响应头，例如 "removed=2; seconds=20.62" */
function parseAdsHeader(v: string | null | undefined): AdInfo | null {
  if (!v) return null;
  const kv = Object.fromEntries(v.split(';').map((p) => p.trim().split('=') as [string, string]));
  return { removed: Number(kv.removed ?? 0), seconds: Number(kv.seconds ?? 0), skipped: kv.skipped === '1' };
}

/** hls.js 的 networkDetails 可能是 XMLHttpRequest（默认加载器）或 fetch 的 Response */
function headerFrom(details: unknown): string | null {
  const d = details as { getResponseHeader?: (n: string) => string | null; headers?: Headers } | null;
  if (!d) return null;
  if (typeof d.getResponseHeader === 'function') return d.getResponseHeader('x-vodhub-ads');
  return d.headers?.get?.('x-vodhub-ads') ?? null;
}

const fmt = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

const route = useRoute();
const router = useRouter();
const playerEl = ref<HTMLElement | null>(null);
const videoEl = ref<HTMLVideoElement | null>(null);
const info = ref<PlayInfo | null>(null);
const detail = ref<VideoDetail | null>(null);
const error = ref('');
const candIdx = ref(0);
const state = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle');
const failures = ref<{ name: string; reason: string }[]>([]);
const switchedNotice = ref('');
const hls = shallowRef<Hls | null>(null);
const prefs = reactive(loadPrefs());
const adInfo = ref<AdInfo | null>(null);
/** 已经因代理失败而改走原始地址的候选（按下标） */
const rawFallback = ref(new Set<number>());
const toast = ref('');
const skipBusy = ref(false);
/** 线路测速结果（按 lineId）；'pending' 表示正在测 */
const speed = ref<Record<number, SpeedResult | 'pending'>>({});
const speedBusy = ref(false);
let speedCtl: AbortController | null = null;
/** 因为本机记录较快而挪到第一位的线路 */
const preferred = ref<number | null>(null);
/** 这条候选的速度记录用哪个键：走代理和直连分开记 */
const keyOf = (c: PlayCandidate, proxied: boolean) => speedKey(c.sourceId, proxied);
/** 播放器旁边的栏：选集或线路 */
const sideTab = ref<'eps' | 'lines'>('eps');
/** 当前播放位置和片长（秒），片头片尾时间轴和选集进度用 */
const pos = ref(0);
const dur = ref(0);
/** 这次加载从哪里开始，连接中提示“将从 xx 续播” */
const resumeFrom = ref(0);
const similar = ref<VideoCard[]>([]);
const descOpen = ref(false);
const followBusy = ref(false);
/** 自动下一集倒数（秒）；null 表示没有在倒数 */
const countdown = ref<number | null>(null);
/** 倒数是片尾触发的（视频还在放），取消后接着看片尾 */
const countdownFromOutro = ref(false);
let countdownTimer: ReturnType<typeof setInterval> | undefined;
const NEXT_COUNTDOWN_SEC = 5;

let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let seekShowTimer: ReturnType<typeof setTimeout> | undefined;
let seekWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
let seekSeq = 0;
let scrubPointerId: number | null = null;
let mediaRecovered = false;
let loadSeq = 0;
let introDone = false;
/** 本次加载要从哪里开始；线路加载失败时 video 还没有进度，靠它接着原来的位置 */
let pendingStart = 0;
let outroDone = false;
/** 正在定位的目标时间点（seeked 后清空）与延迟显示的加载态 */
const seekingTo = ref<number | null>(null);
const seekPending = ref(false);
/** 拖动时间轴时的即时预览位置（松开后再真正 seek，避免频繁打断分片下载） */
const scrubSec = ref<number | null>(null);
/** 自定义播放器控件状态 */
const playing = ref(false);
const buffering = ref(false);
const buffered = ref<{ start: number; end: number }[]>([]);
const volume = ref(1);
const muted = ref(false);
const rate = ref(1);
const webFullscreen = ref(false);
const fullscreen = ref(false);
const pipSupported = typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled;
const pipActive = ref(false);
const controlsVisible = ref(true);
const shutterFlash = ref(false);
let hideControlsTimer: ReturnType<typeof setTimeout> | undefined;
let clickToggleTimer: ReturnType<typeof setTimeout> | undefined;
let shutterTimer: ReturnType<typeof setTimeout> | undefined;

const videoId = computed(() => Number(route.params.id));
const current = computed<PlayCandidate | undefined>(() => info.value?.candidates[candIdx.value]);
const candName = (c: PlayCandidate) => c.label;
const usesProxy = (i: number) => {
  const c = info.value?.candidates[i];
  return !!c && prefs.adFilter && c.adFiltered && !rawFallback.value.has(i);
};
const proxied = computed(() => usesProxy(candIdx.value));
const episodeLine = computed(() => {
  const d = detail.value;
  if (!d) return null;
  return d.lines.find((l) => l.id === current.value?.lineId) ?? d.lines.reduce((a, b) => (b.episodes.length > a.episodes.length ? b : a), d.lines[0]!);
});
const skip = computed(() => info.value?.skip ?? { introSec: null, outroSec: null });
/** 当前集在选集线路里的位置；它前面的集算看过（和追剧页的算法一致） */
const curEpIdx = computed(() => episodeLine.value?.episodes.findIndex((e) => e.key === info.value?.episode.key) ?? -1);
const displayPos = computed(() => scrubSec.value ?? seekingTo.value ?? pos.value);
const posPct = computed(() => (dur.value > 0 ? Math.max(0, Math.min(1, displayPos.value / dur.value)) : 0));
/** 去广告失败时可以提供“关掉去广告再试” */
const canDropAdFilter = computed(() => prefs.adFilter && (info.value?.candidates ?? []).some((c) => c.adFiltered));
const meta = computed(() => {
  const v = detail.value?.video;
  if (!v) return '';
  const status = !v.isFinished && v.latestEp && v.latestEp > 1 ? `更新至 ${v.latestEp} 集` : v.isFinished && v.totalEps && v.totalEps > 1 ? `全 ${v.totalEps} 集` : v.remarks;
  return [v.year, v.area, v.genres?.split(/[,，/]/).slice(0, 2).join(' / '), status].filter(Boolean).join(' · ');
});
/** 侧栏底部：“第 13 集预计” / “11 月 28 日 周五更新” */
const nextAir = computed(() => {
  const n = detail.value?.video.nextAir;
  if (!n) return null;
  const d = new Date(`${n.date}T00:00:00`);
  const wd = '日一二三四五六'[d.getDay()];
  return { head: `${n.ep ? `第 ${n.ep} 集` : '下一集'}预计`, date: `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${wd}更新` };
});
/** 选集标题：“ikun极速源 · 更新至 12 集” */
const epCountText = computed(() => {
  const line = episodeLine.value;
  if (!line) return '';
  const v = detail.value?.video;
  const n = line.episodes.length;
  return `${line.label} · ${v && !v.isFinished ? `更新至 ${n} 集` : `共 ${n} 集`}`;
});
const failedReason = (c: PlayCandidate) => failures.value.find((f) => f.name === candName(c))?.reason;
function lineNote(c: PlayCandidate, i: number) {
  const parts = [c.sourceName !== c.label ? c.sourceName : '', HEALTH_TEXT[c.health]];
  if (i === candIdx.value && proxied.value) parts.push('去广告代理');
  const why = failedReason(c);
  if (why) return `这一集打不开：${why}`;
  if (c.demoted) return '最近 10 分钟播放失败较多，已排到后面';
  return parts.filter(Boolean).join(' · ');
}
/** 测速最快的线路 */
const fastest = computed(() => {
  let best: { lineId: number; bps: number } | null = null;
  for (const c of info.value?.candidates ?? []) {
    const r = speed.value[c.lineId];
    if (r && r !== 'pending' && r.ok && (!best || r.bytesPerSec > best.bps)) best = { lineId: c.lineId, bps: r.bytesPerSec };
  }
  return best?.lineId ?? null;
});
function speedLabel(r: SpeedResult | 'pending') {
  if (r === 'pending') return '测速中…';
  return r.ok ? `${speedText(r.bytesPerSec)} · ${r.latencyMs} ms` : (r.error ?? '失败');
}

async function forgetSpeeds() {
  const synced = syncSpeedsOn.value;
  preferred.value = null;
  try {
    await clearSpeeds();
    showToast(synced ? '已清除测速记录，其他设备同步后也会清除' : '已清除这台设备的测速记录');
  } catch {
    showToast('这台设备的记录已清除，服务器上的没清掉，稍后再试');
  }
}

/** 这台设备是否和同一账号的其他设备同步测速记录（M11，默认关） */
const syncSpeedsOn = ref(syncEnabled());
async function toggleSpeedSync(e: Event) {
  const on = (e.target as HTMLInputElement).checked;
  syncSpeedsOn.value = on;
  if (!on) {
    await setSyncEnabled(false);
    showToast('已停止同步，这台设备的记录只留在本机');
    return;
  }
  const ok = await setSyncEnabled(true);
  showToast(ok ? `已同步：共 ${Object.keys(loadSpeeds()).length} 条线路的记录` : '同步失败，下次打开播放页时再试');
}

function cancelSpeed() {
  speedCtl?.abort();
  speedCtl = null;
  speedBusy.value = false;
}

/** 依次测每条线路（并发会互相抢带宽，测不准）；用的是播放器实际会请求的地址 */
async function speedTest() {
  const list = info.value?.candidates ?? [];
  if (!list.length) return;
  cancelSpeed();
  const ctl = new AbortController();
  speedCtl = ctl;
  speedBusy.value = true;
  speed.value = {};
  for (const [i, c] of list.entries()) {
    speed.value = { ...speed.value, [c.lineId]: 'pending' };
    const r = await measure(usesProxy(i) ? c.url : c.rawUrl, ctl.signal);
    if (ctl.signal.aborted) return;
    speed.value = { ...speed.value, [c.lineId]: r };
    saveSpeed(keyOf(c, usesProxy(i)), r.ok ? r.bytesPerSec : 0, 0.7);
  }
  speedBusy.value = false;
  speedCtl = null;
  const best = list.find((c) => c.lineId === fastest.value);
  if (!best) showToast('所有线路都测不通');
  else if (best.lineId === current.value?.lineId) showToast('当前线路就是最快的');
  else showToast(`最快：${candName(best)}，点它就能切换`);
}

watch(prefs, (p) => localStorage.setItem(PREFS_KEY, JSON.stringify(p)));

function showToast(text: string) {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

function clearTimers() {
  clearTimeout(firstFrameTimer);
  firstFrameTimer = undefined;
}

/** 每次 start 绑定在 video 上的监听器；换线路时一起解绑，避免旧线路的回调在新线路上触发 */
let listeners: AbortController | null = null;

function clearSeekState() {
  clearTimeout(seekShowTimer);
  clearTimeout(seekWatchdogTimer);
  seekShowTimer = undefined;
  seekWatchdogTimer = undefined;
  seekingTo.value = null;
  seekPending.value = false;
}

function isTimeBuffered(v: HTMLVideoElement, sec: number) {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= sec + 0.15 && sec <= v.buffered.end(i) - 0.05) return true;
  }
  return false;
}

/** 暂停态或去广告断点后可能存在微小 PTS 偏移（如目标 110.0s，实际缓冲从 110.18s 起），找出紧邻目标后的已缓冲起点 */
function findNearbyBufferedStart(v: HTMLVideoElement, sec: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < v.buffered.length; i++) {
    const start = v.buffered.start(i);
    const end = v.buffered.end(i);
    if (start > sec && start - sec <= 2.5 && end - start > 0.1) {
      if (best === null || start < best) best = start;
    }
  }
  return best !== null ? best + 0.02 : null;
}

function teardown() {
  clearTimers();
  clearSeekState();
  scrubSec.value = null;
  scrubPointerId = null;
  playing.value = false;
  buffering.value = false;
  buffered.value = [];
  listeners?.abort();
  listeners = null;
  hls.value?.destroy();
  hls.value = null;
  const v = videoEl.value;
  if (v) {
    v.removeAttribute('src');
    v.load();
  }
}

function snapshot(): HistoryInput | null {
  const v = videoEl.value;
  const i = info.value;
  if (!v || !i || state.value !== 'ready' || v.currentTime < 1) return null;
  return {
    videoId: i.video.id,
    epKey: i.episode.key,
    epLabel: i.episode.label,
    lineId: current.value?.lineId ?? null,
    positionSec: Math.floor(v.currentTime),
    durationSec: Number.isFinite(v.duration) ? Math.floor(v.duration) : 0,
  };
}

function save() {
  const s = snapshot();
  if (s) void api.saveHistory(s).catch(() => {});
}

function saveOnUnload() {
  const s = snapshot();
  if (s) api.saveHistoryOnUnload(s);
}

/**
 * 当前线路失败：走代理的先退回原始地址再试一次（排除是去广告本身出了问题），
 * 仍失败就记录原因并切到下一条，从当前进度继续。
 */
function fail(reason: string) {
  const c = current.value;
  if (!c || state.value === 'failed') return;
  const at = videoEl.value?.currentTime ?? 0;
  const resumeAt = at > 1 ? at : pendingStart;
  if (usesProxy(candIdx.value)) {
    rawFallback.value = new Set(rawFallback.value).add(candIdx.value);
    switchedNotice.value = `${candName(c)} 经去广告代理加载失败（${reason}），已改用原始地址重试`;
    start(candIdx.value, resumeAt);
    return;
  }
  failures.value.push({ name: candName(c), reason });
  api.report({ lineId: c.lineId, episodeId: c.episodeId, kind: 'fail', reason });
  saveSpeed(keyOf(c, usesProxy(candIdx.value)), 0);
  // 往后找还没失败过的线路，到末尾再从头找（手动选了后面的线路时也能回到前面能用的）
  const all = info.value?.candidates ?? [];
  const failed = new Set(failures.value.map((f) => f.name));
  const order = all.map((_, k) => (candIdx.value + 1 + k) % all.length);
  const next = order.find((k) => !failed.has(candName(all[k]!))) ?? -1;
  if (next >= 0) {
    switchedNotice.value = `${candName(c)} 无法播放（${reason}），已自动切换到 ${candName(info.value!.candidates[next]!)}`;
    start(next, resumeAt);
  } else {
    teardown();
    state.value = 'failed';
  }
}

let lastStallAt = 0;

const HEALTH_TEXT: Record<PlayCandidate['health'], string> = { healthy: '健康', degraded: '降级', down: '不可用', unknown: '未检测' };
function candTitle(c: PlayCandidate) {
  return `${c.sourceName} · 源状态：${HEALTH_TEXT[c.health]}${c.demoted ? ' · 最近多次播放失败，已排到后面' : ''}`;
}

function start(i: number, startAt: number) {
  const c = info.value?.candidates[i];
  const v = videoEl.value;
  if (!c || !v) return;
  teardown();
  candIdx.value = i;
  pendingStart = startAt;
  resumeFrom.value = startAt;
  state.value = 'loading';
  adInfo.value = null;
  mediaRecovered = false;
  const url = usesProxy(i) ? c.url : c.rawUrl;

  firstFrameTimer = setTimeout(() => fail('加载超时'), FIRST_FRAME_TIMEOUT_MS);
  const onReady = () => {
    clearTimers();
    state.value = 'ready';
    api.report({ lineId: c.lineId, episodeId: c.episodeId, kind: 'ok' });
  };
  listeners = new AbortController();
  const { signal } = listeners;
  v.addEventListener('loadeddata', onReady, { once: true, signal });

  if (Hls.isSupported()) {
    const h = new Hls({ startPosition: startAt > 0 ? startAt : -1, enableWorker: true });
    // 代理在响应头里报告去掉了多少广告；master 列表的数字在子列表（LEVEL_LOADED）上
    const readAds = (_e: unknown, data: { networkDetails?: unknown }) => {
      const parsed = parseAdsHeader(headerFrom(data.networkDetails));
      if (parsed) adInfo.value = parsed;
    };
    if (url !== c.rawUrl) {
      h.on(Events.MANIFEST_LOADED, readAds);
      h.on(Events.LEVEL_LOADED, readAds);
    }
    // 播放时顺便记下分片下载速度（太小的分片主要是延迟，不算）
    const sampleKey = keyOf(c, url !== c.rawUrl);
    h.on(Events.FRAG_LOADED, (_e, data) => {
      const st = data.frag.stats;
      const ms = st.loading.end - st.loading.start;
      if (st.loaded >= 256 * 1024 && ms > 0) saveSpeed(sampleKey, st.loaded / (ms / 1000));
    });
    // 暂停态 seek 到去广告断点附近时，新分片缓冲好后若目标点落在微小空洞前，主动对齐到已缓冲起点让浏览器立刻出帧
    h.on(Events.FRAG_BUFFERED, () => {
      syncBuffered();
      if (seekingTo.value === null || !v.seeking) return;
      if (!isTimeBuffered(v, v.currentTime)) {
        const holeStart = findNearbyBufferedStart(v, v.currentTime);
        if (holeStart !== null) v.currentTime = holeStart;
      }
    });
    h.on(Events.ERROR, (_e, data) => {
      if (!data.fatal) {
        // 卡顿上报：同一线路每分钟最多一次
        if (data.details === ErrorDetails.BUFFER_STALLED_ERROR && Date.now() - lastStallAt > 60_000) {
          lastStallAt = Date.now();
          api.report({ lineId: c.lineId, episodeId: c.episodeId, kind: 'stall' });
        }
        return;
      }
      if (data.type === ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
        mediaRecovered = true;
        h.recoverMediaError();
        return;
      }
      fail(data.details);
    });
    h.loadSource(url);
    h.attachMedia(v);
    hls.value = h;
  } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
    // Safari / iOS 原生 HLS：另外请求一次列表来读响应头（服务端有缓存）
    v.src = url;
    if (url !== c.rawUrl) {
      void fetch(url, { credentials: 'same-origin' })
        .then((r) => (adInfo.value = parseAdsHeader(r.headers.get('x-vodhub-ads'))))
        .catch(() => {});
    }
    v.addEventListener('loadedmetadata', () => startAt > 0 && (v.currentTime = startAt), { once: true, signal });
    v.addEventListener('error', () => fail('播放器错误'), { once: true, signal });
  } else {
    clearTimers();
    error.value = '当前浏览器不支持 HLS 播放';
    return;
  }
  v.play().catch(() => {
    // 浏览器可能禁止自动播放，等用户点击
  });
}

async function load() {
  const seq = ++loadSeq;
  teardown();
  cancelSpeed();
  cancelCountdown();
  pos.value = 0;
  dur.value = 0;
  descOpen.value = false;
  if (detail.value?.video.id !== videoId.value) {
    similar.value = [];
    const id = videoId.value;
    void api
      .similar(id)
      .then((r) => id === videoId.value && (similar.value = r))
      .catch(() => undefined);
  }
  speed.value = {};
  error.value = '';
  failures.value = [];
  switchedNotice.value = '';
  rawFallback.value = new Set();
  introDone = false;
  outroDone = false;
  state.value = 'idle';
  const ep = typeof route.query.ep === 'string' ? route.query.ep : undefined;
  const line = route.query.line ? Number(route.query.line) : undefined;
  // 和请求播放信息同时进行；新设备第一次打开也能用上其他设备测出的速度
  const synced = prefs.preferFast && line == null ? syncIfDue() : null;
  try {
    const [fetched, d] = await Promise.all([
      api.play(videoId.value, ep, line),
      detail.value?.video.id === videoId.value ? Promise.resolve(detail.value) : api.detail(videoId.value),
    ]);
    if (seq !== loadSeq) return;
    let p = fetched;
    preferred.value = null;
    // 没有手动指定线路时，把这台设备上明显更快的线路挪到第一位（只影响自己，不改服务器上的排序）
    if (prefs.preferFast && line == null) {
      if (synced) {
        await within(synced, SYNC_WAIT_MS);
        if (seq !== loadSeq) return;
      }
      const r = preferFastest(
        p.candidates,
        (c) => keyOf(c, prefs.adFilter && c.adFiltered),
        (c) => c.health !== 'down' && !c.demoted,
        loadSpeeds(),
        Date.now(),
      );
      if (r.moved) {
        p = { ...p, candidates: r.order };
        preferred.value = r.moved.lineId;
      }
    }
    info.value = p;
    detail.value = d;
    document.title = `${p.video.title} ${p.episode.label} - VodHub`;
    if (!p.candidates.length) {
      state.value = 'failed';
      return;
    }
    start(0, p.resumeSec ?? 0);
  } catch (e) {
    if (seq === loadSeq) error.value = (e as Error).message;
  }
}

function pick(i: number) {
  save();
  cancelCountdown();
  failures.value = [];
  switchedNotice.value = '';
  start(i, videoEl.value?.currentTime ?? 0);
}

/** 全部线路都失败时：关掉去广告，用原始地址从头再试 */
function retryWithoutAds() {
  prefs.adFilter = false;
  retry();
}

function retry() {
  failures.value = [];
  switchedNotice.value = '';
  rawFallback.value = new Set();
  state.value = 'idle';
  start(0, info.value?.resumeSec ?? 0);
}

/** 切换去广告：从当前位置用另一种地址重新加载 */
function toggleAdFilter() {
  prefs.adFilter = !prefs.adFilter;
  rawFallback.value = new Set();
  if (current.value?.adFiltered && state.value !== 'idle') start(candIdx.value, videoEl.value?.currentTime ?? 0);
}

function goPrev() {
  const i = info.value;
  save();
  if (i?.prev) void router.replace({ query: { ep: i.prev.key, line: current.value?.lineId } });
}

function goNext() {
  const i = info.value;
  save();
  if (i?.next) void router.replace({ query: { ep: i.next.key, line: current.value?.lineId } });
}

function syncBuffered() {
  const v = videoEl.value;
  if (!v) return;
  const list: { start: number; end: number }[] = [];
  for (let i = 0; i < v.buffered.length; i++) {
    list.push({ start: v.buffered.start(i), end: v.buffered.end(i) });
  }
  buffered.value = list;
}

function bumpControls() {
  controlsVisible.value = true;
  clearTimeout(hideControlsTimer);
  if (playing.value) {
    hideControlsTimer = setTimeout(() => {
      if (playing.value) controlsVisible.value = false;
    }, 2800);
  }
}

function onPlayerLeave() {
  clearTimeout(hideControlsTimer);
  if (playing.value) controlsVisible.value = false;
}

function togglePlay() {
  const v = videoEl.value;
  if (!v || state.value === 'loading' || state.value === 'failed') return;
  if (v.paused) {
    v.play().catch(() => {});
  } else {
    v.pause();
  }
  bumpControls();
}

function onPlayerClick() {
  if (state.value !== 'ready') return;
  clearTimeout(clickToggleTimer);
  clickToggleTimer = setTimeout(() => togglePlay(), 180);
}

function onPlayerDblClick() {
  if (state.value !== 'ready') return;
  clearTimeout(clickToggleTimer);
  void toggleFullscreen();
}

function setVolume(val: number) {
  const v = videoEl.value;
  const next = Math.max(0, Math.min(1, val));
  volume.value = next;
  muted.value = next === 0;
  if (v) {
    v.volume = next;
    v.muted = next === 0;
  }
}

function toggleMute() {
  const v = videoEl.value;
  if (muted.value || volume.value === 0) {
    const restored = volume.value > 0 ? volume.value : 0.7;
    volume.value = restored;
    muted.value = false;
    if (v) {
      v.volume = restored;
      v.muted = false;
    }
  } else {
    muted.value = true;
    if (v) v.muted = true;
  }
  bumpControls();
}

function setRate(r: number) {
  rate.value = r;
  if (videoEl.value) videoEl.value.playbackRate = r;
  showToast(`播放倍速 ${r}x`);
}

function onVolumeChange() {
  const v = videoEl.value;
  if (!v) return;
  volume.value = v.volume;
  muted.value = v.muted;
}

function onPlay() {
  playing.value = true;
  if (videoEl.value && videoEl.value.playbackRate !== rate.value) {
    videoEl.value.playbackRate = rate.value;
  }
  bumpControls();
}

function onPlaying() {
  playing.value = true;
  buffering.value = false;
  bumpControls();
}

function onPause() {
  playing.value = false;
  buffering.value = false;
  controlsVisible.value = true;
  clearTimeout(hideControlsTimer);
  save();
}

async function togglePip() {
  const v = videoEl.value;
  if (!v || !pipSupported) return;
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await v.requestPictureInPicture();
    }
  } catch {
    showToast('当前无法切换画中画');
  }
}

async function toggleWebFullscreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen().catch(() => {});
  }
  webFullscreen.value = !webFullscreen.value;
  bumpControls();
}

async function toggleFullscreen() {
  const el = playerEl.value;
  const v = videoEl.value as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (el?.requestFullscreen) {
      webFullscreen.value = false;
      await el.requestFullscreen();
    } else if (v?.webkitEnterFullscreen) {
      v.webkitEnterFullscreen();
    }
  } catch {
    showToast('当前浏览器不支持全屏');
  }
  bumpControls();
}

function onFullscreenChange() {
  fullscreen.value = !!document.fullscreenElement;
  bumpControls();
}

function captureScreenshot() {
  const v = videoEl.value;
  if (!v || v.videoWidth === 0 || v.videoHeight === 0) {
    showToast('画面尚未就绪，稍后再试');
    return;
  }
  const w = v.videoWidth;
  const h = v.videoHeight;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  try {
    ctx.drawImage(v, 0, 0, w, h);
    canvas.toBlob((blob) => {
      if (!blob) {
        showToast('截图失败，请重试');
        return;
      }
      const clean = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
      const t = fmt(v.currentTime).replace(/:/g, '-');
      const name = [clean(info.value?.video.title ?? 'VodHub'), clean(info.value?.episode.label ?? ''), t].filter(Boolean).join('-') + '.png';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      shutterFlash.value = true;
      clearTimeout(shutterTimer);
      shutterTimer = setTimeout(() => (shutterFlash.value = false), 220);
      showToast(`已保存截图（${w}×${h}）`);
    }, 'image/png');
  } catch {
    showToast('当前播放源受跨域限制，无法直接截图');
  }
}

function onGlobalKey(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;

  if (e.key === 'Escape' && webFullscreen.value) {
    e.preventDefault();
    webFullscreen.value = false;
    return;
  }
  if (state.value !== 'ready') return;
  const k = e.key.toLowerCase();
  if (e.key === ' ' || k === 'k') {
    if (e.key === ' ' && target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return;
    e.preventDefault();
    togglePlay();
  } else if (k === 'f') {
    e.preventDefault();
    void toggleFullscreen();
  } else if (k === 't') {
    e.preventDefault();
    void toggleWebFullscreen();
  } else if (k === 's') {
    e.preventDefault();
    captureScreenshot();
  } else if (k === 'm') {
    e.preventDefault();
    toggleMute();
  } else if (e.shiftKey && k === 'p' && info.value?.prev) {
    e.preventDefault();
    goPrev();
  } else if (e.shiftKey && k === 'n' && info.value?.next) {
    e.preventDefault();
    goNext();
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && target?.getAttribute('role') !== 'slider') {
    e.preventDefault();
    const step = e.shiftKey ? 15 : 5;
    seekTo(displayPos.value + (e.key === 'ArrowRight' ? step : -step));
    bumpControls();
  } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (webFullscreen.value || fullscreen.value)) {
    e.preventDefault();
    const next = Math.max(0, Math.min(1, (muted.value ? 0 : volume.value) + (e.key === 'ArrowUp' ? 0.1 : -0.1)));
    setVolume(next);
    showToast(`音量 ${Math.round(next * 100)}%`);
    bumpControls();
  }
}

watch(webFullscreen, (on) => {
  document.body.style.overflow = on ? 'hidden' : '';
});

function cancelCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = undefined;
  countdown.value = null;
}

/** 自动下一集前倒数几秒，给用户留出“取消 / 看完片尾”的机会 */
function startCountdown(fromOutro: boolean) {
  if (countdown.value !== null || !info.value?.next) return;
  countdownFromOutro.value = fromOutro;
  countdown.value = NEXT_COUNTDOWN_SEC;
  countdownTimer = setInterval(() => {
    if (countdown.value === null) return;
    countdown.value -= 1;
    if (countdown.value <= 0) {
      cancelCountdown();
      goNext();
    }
  }, 1000);
}

function playNextNow() {
  cancelCountdown();
  goNext();
}

function onEnded() {
  // 看完了：进度记为片长；开了自动连播就倒数后进入下一集
  save();
  if (prefs.autoNext && info.value?.next) startCountdown(false);
}

function syncMediaTime() {
  const v = videoEl.value;
  if (!v) return;
  if (Number.isFinite(v.duration) && v.duration > 0) dur.value = v.duration;
  if (seekingTo.value === null) pos.value = v.currentTime;
  if (v.playbackRate !== rate.value) v.playbackRate = rate.value;
  syncBuffered();
}

function onSeeking() {
  const v = videoEl.value;
  if (!v) return;
  if (Number.isFinite(v.duration) && v.duration > 0) dur.value = v.duration;
  if (seekingTo.value === null) pos.value = v.currentTime;
}

function onSeeked() {
  const v = videoEl.value;
  clearSeekState();
  buffering.value = false;
  if (!v) return;
  pos.value = v.currentTime;
  if (Number.isFinite(v.duration) && v.duration > 0) dur.value = v.duration;
  syncBuffered();
}

/** 跳过片头 / 片尾：每集只自动跳一次，用户手动拖回去不会再被跳走 */
function onTimeUpdate() {
  const v = videoEl.value;
  if (v) {
    if (seekingTo.value === null) pos.value = v.currentTime;
    if (Number.isFinite(v.duration) && v.duration > 0) dur.value = v.duration;
  }
  if (!v || state.value !== 'ready' || !prefs.skip) return;
  const { introSec, outroSec } = skip.value;
  if (!introDone && introSec && v.currentTime < introSec - 1) {
    introDone = true;
    v.currentTime = introSec;
    showToast(`已跳过片头 ${fmt(introSec)}`);
    return;
  }
  if (v.currentTime > 5) introDone = true;
  if (!outroDone && outroSec && Number.isFinite(v.duration) && v.duration > outroSec + 30 && v.currentTime >= v.duration - outroSec) {
    outroDone = true;
    if (prefs.autoNext && info.value?.next) {
      startCountdown(true);
    } else {
      showToast('片尾开始了');
    }
  }
}

async function savePrefs(patch: Partial<PlayInfo['skip']>, feedback?: string) {
  const i = info.value;
  if (!i) return;
  const next = { ...skip.value, ...patch };
  skipBusy.value = true;
  try {
    await api.savePrefs(i.video.id, next);
    i.skip = next;
    // 刚标记的位置就是当前位置，不要立刻触发自动跳转
    introDone = true;
    outroDone = true;
    if (feedback) showToast(feedback);
  } catch (e) {
    showToast(`保存失败：${(e as Error).message}`);
  } finally {
    skipBusy.value = false;
  }
}

const INTRO_PRESETS = [60, 90, 120] as const;
const OUTRO_PRESETS = [90, 120, 180] as const;
const introDraft = ref('');
const outroDraft = ref('');
const tlHover = ref<{ pct: number; sec: number } | null>(null);

watch(
  skip,
  (s) => {
    introDraft.value = s.introSec ? fmt(s.introSec) : '';
    outroDraft.value = s.outroSec ? fmt(s.outroSec) : '';
  },
  { immediate: true, deep: true },
);

const remainingAtPos = computed(() => (dur.value > 0 ? Math.max(0, Math.floor(dur.value - pos.value)) : 0));
const outroStartSec = computed(() => (skip.value.outroSec && dur.value > skip.value.outroSec ? Math.floor(dur.value - skip.value.outroSec) : null));

/** 解析 "1:30"、"01:30"、"1:02:13" 或纯秒数 "90" */
function parseClock(raw: string): number | null {
  const s = raw.trim().replace(/：/g, ':');
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

function clampSkip(sec: number) {
  const max = dur.value > 60 ? Math.floor(dur.value * 0.45) : 3600;
  return Math.max(0, Math.min(Math.round(sec), max));
}

function commitDraft(kind: 'introSec' | 'outroSec') {
  const raw = kind === 'introSec' ? introDraft.value : outroDraft.value;
  const parsed = parseClock(raw);
  if (parsed === null) {
    introDraft.value = skip.value.introSec ? fmt(skip.value.introSec) : '';
    outroDraft.value = skip.value.outroSec ? fmt(skip.value.outroSec) : '';
    showToast('时间格式支持 1:30 或秒数 90');
    return;
  }
  const val = parsed <= 0 ? null : clampSkip(parsed);
  if (val === skip.value[kind]) {
    if (kind === 'introSec') introDraft.value = val ? fmt(val) : '';
    else outroDraft.value = val ? fmt(val) : '';
    return;
  }
  const label = kind === 'introSec' ? (val ? `片头已设为 0:00 – ${fmt(val)}` : '已清除片头') : val ? `片尾已设为最后 ${fmt(val)}` : '已清除片尾';
  void savePrefs({ [kind]: val }, label);
}

function stepSkip(kind: 'introSec' | 'outroSec', delta: number) {
  const cur = skip.value[kind] ?? 0;
  const base = cur === 0 && delta > 0 ? 30 : cur + delta;
  const val = base <= 0 ? null : clampSkip(base);
  const label = kind === 'introSec' ? (val ? `片头已调至 ${fmt(val)}` : '已清除片头') : val ? `片尾已调至最后 ${fmt(val)}` : '已清除片尾';
  void savePrefs({ [kind]: val }, label);
}

function applyPreset(kind: 'introSec' | 'outroSec', sec: number) {
  const val = clampSkip(sec);
  const label = kind === 'introSec' ? `片头已设为 0:00 – ${fmt(val)}` : `片尾已设为最后 ${fmt(val)}`;
  void savePrefs({ [kind]: val }, label);
}

function markIntro() {
  const v = videoEl.value;
  if (!v || v.currentTime <= 1) return;
  const sec = Math.floor(v.currentTime);
  void savePrefs({ introSec: sec }, `片头已设为 0:00 – ${fmt(sec)}`);
}

function markOutro() {
  const v = videoEl.value;
  if (!v || !Number.isFinite(v.duration)) return;
  const sec = Math.max(1, Math.floor(v.duration - v.currentTime));
  void savePrefs({ outroSec: sec }, `片尾已设为最后 ${fmt(sec)}`);
}

function seekTo(sec: number) {
  const v = videoEl.value;
  const total = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : dur.value;
  if (!v || total <= 0) return;
  const target = Math.max(0, Math.min(sec, Math.max(0, total - 0.5)));
  introDone = true;
  outroDone = true;
  clearSeekState();
  seekingTo.value = target;
  pos.value = target;
  const seq = ++seekSeq;

  // 延迟 150ms 显示定位提示：已缓冲区间瞬间出帧不闪烁，未缓冲的远程分片拉取时给出清晰反馈
  seekShowTimer = setTimeout(() => {
    if (seekSeq === seq && seekingTo.value !== null) seekPending.value = true;
  }, 150);

  // 兜底：若 3.5 秒后仍卡在 seeking（如 backward seek 被旧分片阻塞、或断点处有微小 PTS 空洞），主动唤醒加载或对齐到已缓冲起点
  seekWatchdogTimer = setTimeout(() => {
    if (seekSeq !== seq || seekingTo.value === null) return;
    const cur = videoEl.value;
    if (!cur || !cur.seeking) {
      clearSeekState();
      return;
    }
    const holeStart = findNearbyBufferedStart(cur, target);
    if (holeStart !== null) {
      cur.currentTime = holeStart;
      return;
    }
    if (hls.value) {
      hls.value.startLoad(target);
      cur.currentTime = target;
    }
  }, 3500);

  v.currentTime = target;
  if (!v.seeking && isTimeBuffered(v, target)) clearSeekState();
}

function timelineSecAt(el: HTMLElement, clientX: number) {
  const rect = el.getBoundingClientRect();
  const pct = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
  return { pct, sec: pct * dur.value };
}

function onTimelineDown(e: PointerEvent) {
  if (!dur.value || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  scrubPointerId = e.pointerId;
  const { pct, sec } = timelineSecAt(el, e.clientX);
  scrubSec.value = sec;
  tlHover.value = { pct, sec: Math.floor(sec) };
}

function onTimelineMove(e: PointerEvent) {
  if (!dur.value) return;
  const { pct, sec } = timelineSecAt(e.currentTarget as HTMLElement, e.clientX);
  tlHover.value = { pct, sec: Math.floor(sec) };
  if (scrubPointerId === e.pointerId) scrubSec.value = sec;
}

function onTimelineUp(e: PointerEvent) {
  if (scrubPointerId !== e.pointerId) return;
  const el = e.currentTarget as HTMLElement;
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  scrubPointerId = null;
  const { sec } = timelineSecAt(el, e.clientX);
  scrubSec.value = null;
  seekTo(sec);
}

function onTimelineCancel(e: PointerEvent) {
  if (scrubPointerId !== e.pointerId) return;
  scrubPointerId = null;
  scrubSec.value = null;
}

function onTimelineLeave() {
  if (scrubPointerId === null) tlHover.value = null;
}

function onTimelineKey(e: KeyboardEvent) {
  if (!dur.value) return;
  const step = e.shiftKey ? 15 : 5;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    seekTo(displayPos.value - step);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    seekTo(displayPos.value + step);
  } else if (e.key === 'Home') {
    e.preventDefault();
    seekTo(0);
  } else if (e.key === 'End') {
    e.preventDefault();
    seekTo(dur.value - 1);
  }
}

async function toggleFollow() {
  const d = detail.value;
  if (!d || followBusy.value) return;
  followBusy.value = true;
  try {
    if (d.follow) {
      await api.unfollow(d.video.id);
      d.follow = null;
      showToast('已取消追剧');
    } else {
      await api.follow(d.video.id);
      d.follow = { notify: true };
      showToast('已追剧，出了新集会提醒你');
    }
  } catch (e) {
    showToast((e as Error).message);
  } finally {
    followBusy.value = false;
  }
}

async function toggleFavorite() {
  const d = detail.value;
  if (!d || followBusy.value) return;
  followBusy.value = true;
  try {
    d.favorite = (d.favorite ? await api.unfavorite(d.video.id) : await api.favorite(d.video.id)).favorite;
  } catch (e) {
    showToast((e as Error).message);
  } finally {
    followBusy.value = false;
  }
}

watch(
  () => [route.params.id, route.query.ep, route.query.line],
  (_n, old) => {
    if (old) save();
    void load();
  },
);

/** 窄屏（≤960）时侧栏放到标题和按钮下面，和手机稿一致 */
const narrowMq = matchMedia('(max-width: 960px)');
const narrow = ref(narrowMq.matches);
const onNarrow = () => (narrow.value = narrowMq.matches);

onMounted(() => {
  narrowMq.addEventListener('change', onNarrow);
  void load();
  saveTimer = setInterval(() => {
    if (videoEl.value && !videoEl.value.paused) save();
  }, SAVE_INTERVAL_MS);
  window.addEventListener('pagehide', saveOnUnload);
  window.addEventListener('keydown', onGlobalKey);
  document.addEventListener('fullscreenchange', onFullscreenChange);
});

onBeforeRouteLeave(() => {
  save();
});

onBeforeUnmount(() => {
  narrowMq.removeEventListener('change', onNarrow);
  clearInterval(saveTimer);
  clearTimeout(toastTimer);
  clearTimeout(hideControlsTimer);
  clearTimeout(clickToggleTimer);
  clearTimeout(shutterTimer);
  window.removeEventListener('pagehide', saveOnUnload);
  window.removeEventListener('keydown', onGlobalKey);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  document.body.style.overflow = '';
  teardown();
  cancelSpeed();
  cancelCountdown();
  document.title = 'VodHub';
});
</script>

<template>
  <div class="play-page">
    <section class="theater">
      <div class="container">
        <p v-if="error" class="error-box top">{{ error }}</p>
        <div class="layout">
          <div class="stage">
            <div
              ref="playerEl"
              class="player"
              :class="{ 'web-fs': webFullscreen, 'hide-cursor': playing && !controlsVisible && state === 'ready' }"
              @pointermove="bumpControls"
              @pointerleave="onPlayerLeave"
              @click="onPlayerClick"
              @dblclick="onPlayerDblClick"
            >
              <video
                ref="videoEl"
                playsinline
                preload="auto"
                @loadedmetadata="syncMediaTime"
                @durationchange="syncMediaTime"
                @loadeddata="syncMediaTime"
                @progress="syncBuffered"
                @seeking="onSeeking"
                @seeked="onSeeked"
                @play="onPlay"
                @playing="onPlaying"
                @pause="onPause"
                @waiting="buffering = true"
                @canplay="buffering = false"
                @volumechange="onVolumeChange"
                @enterpictureinpicture="pipActive = true"
                @leavepictureinpicture="pipActive = false"
                @ended="onEnded"
                @timeupdate="onTimeUpdate"
              />
              <div v-if="shutterFlash" class="shutter" aria-hidden="true" />
              <PlayerControls
                v-if="state !== 'loading' && state !== 'failed'"
                :visible="controlsVisible"
                :playing="playing"
                :buffering="buffering && !seekPending"
                :pos="displayPos"
                :dur="dur"
                :buffered="buffered"
                :intro-sec="skip.introSec"
                :outro-sec="skip.outroSec"
                :volume="volume"
                :muted="muted"
                :rate="rate"
                :has-prev="!!info?.prev"
                :has-next="!!info?.next"
                :prev-label="info?.prev?.label"
                :next-label="info?.next?.label"
                :title="info?.video.title"
                :ep-label="info?.episode.label"
                :web-fullscreen="webFullscreen"
                :fullscreen="fullscreen"
                :pip-supported="pipSupported"
                :pip-active="pipActive"
                @toggle-play="togglePlay"
                @seek="seekTo"
                @prev="goPrev"
                @next="goNext"
                @set-volume="setVolume"
                @toggle-mute="toggleMute"
                @set-rate="setRate"
                @screenshot="captureScreenshot"
                @toggle-pip="togglePip"
                @toggle-web-fullscreen="toggleWebFullscreen"
                @toggle-fullscreen="toggleFullscreen"
                @interact="bumpControls"
              />
              <div v-if="state === 'loading'" class="overlay loading" aria-live="polite" @click.stop @dblclick.stop>
                <svg class="spinner" viewBox="0 0 50 50" aria-hidden="true">
                  <circle class="track" cx="25" cy="25" r="20" />
                  <circle class="arc" cx="25" cy="25" r="20" />
                </svg>
                <template v-if="current">
                  <span class="ltext">正在连接 <strong>{{ candName(current) }}</strong></span>
                  <span class="pills">
                    <span v-if="info && info.candidates.length > 1">线路 {{ candIdx + 1 }} / {{ info.candidates.length }}</span>
                    <span v-if="proxied">去广告代理</span>
                    <span v-if="resumeFrom > 1">将从 {{ fmt(resumeFrom) }} 续播</span>
                  </span>
                  <span v-if="info && info.candidates.length > 1" class="lsub">连不上会自动换下一条线路</span>
                </template>
                <span v-else class="ltext">正在加载…</span>
              </div>
              <div v-else-if="state === 'failed'" class="overlay failed" role="alert" @click.stop @dblclick.stop>
                <div class="fail-box">
                  <strong>{{ failures.length ? `${failures.length} 条线路都没能播放` : '这一集没有可用的播放地址' }}</strong>
                  <ul v-if="failures.length" class="fails">
                    <li v-for="f in failures" :key="f.name"><span>{{ f.name }}</span><span>{{ f.reason }}</span></li>
                  </ul>
                  <div v-if="info?.candidates.length" class="fail-actions">
                    <button type="button" class="btn primary pill" @click="retry">全部重试</button>
                    <button v-if="canDropAdFilter" type="button" class="btn pill glass" @click="retryWithoutAds">关掉去广告再试</button>
                    <button type="button" class="link-btn" @click="sideTab = 'lines'">看线路详情</button>
                  </div>
                </div>
              </div>
              <div v-if="countdown !== null && info?.next" class="next-card" role="status" @click.stop @dblclick.stop>
                <div class="next-row">
                  <span class="next-thumb mono" aria-hidden="true">{{ info.next.label.replace(/\D/g, '').slice(-3) || '›' }}</span>
                  <span class="next-text">
                    <span class="next-sub">下一集 · <b>{{ countdown }}</b> 秒后播放</span>
                    <strong>{{ info.next.label }}</strong>
                  </span>
                </div>
                <span class="next-bar" aria-hidden="true"><i :style="{ width: `${((NEXT_COUNTDOWN_SEC - countdown) / NEXT_COUNTDOWN_SEC) * 100}%` }" /></span>
                <div class="next-actions">
                  <button type="button" class="btn primary pill" @click="playNextNow">立即播放</button>
                  <button type="button" class="btn pill glass" @click="cancelCountdown">{{ countdownFromOutro ? '看完片尾' : '取消' }}</button>
                </div>
              </div>
              <p v-if="seekPending && seekingTo !== null && state === 'ready'" class="seek-pill mono" role="status" aria-live="polite">
                <i class="mini-spin" aria-hidden="true" />
                正在定位 {{ fmt(seekingTo) }}…
              </p>
              <p v-if="toast" class="toast" role="status">{{ toast }}</p>
            </div>
          </div>

          <Teleport v-if="info" defer to="#side-narrow" :disabled="!narrow">
          <aside class="side" aria-label="选集与线路">
            <div class="side-in">
              <div class="tabs" role="group" aria-label="切换">
                <button type="button" :aria-pressed="sideTab === 'eps'" @click="sideTab = 'eps'">
                  选集<span v-if="episodeLine" class="mono">{{ episodeLine.episodes.length }}</span>
                </button>
                <button type="button" :aria-pressed="sideTab === 'lines'" @click="sideTab = 'lines'">
                  线路<span class="mono">{{ info.candidates.length }}</span>
                </button>
              </div>

              <div v-show="sideTab === 'eps'" class="pane">
                <EpisodeGrid
                  v-if="episodeLine"
                  :key="episodeLine.id"
                  class="side-eps"
                  variant="side"
                  :episodes="episodeLine.episodes"
                  :current="info.episode.key"
                  :watched="curEpIdx > 0 ? curEpIdx : undefined"
                  :progress="posPct"
                  :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
                >
                  <template #head>
                    <span class="side-sub">{{ epCountText }}</span>
                  </template>
                </EpisodeGrid>
                <div v-if="curEpIdx > 0 || posPct > 0" class="legend" aria-hidden="true">
                  <span><i class="lg watched" />看过</span>
                  <span><i class="lg now" />正在看</span>
                </div>
                <div v-if="detail" class="side-foot">
                  <span class="foot-text">
                    <template v-if="nextAir">
                      <span class="faint-2">{{ nextAir.head }}</span>
                      <strong>{{ nextAir.date }}</strong>
                    </template>
                    <span v-else class="faint-2">{{ detail.video.isFinished ? '已完结' : '下一集更新时间未知' }}</span>
                  </span>
                  <button type="button" class="btn pill small follow-btn" :class="{ on: !!detail.follow }" :aria-pressed="!!detail.follow" :disabled="followBusy" @click="toggleFollow">
                    {{ detail.follow ? '在追 · 新集会提醒' : '追剧' }}
                  </button>
                </div>
              </div>

              <div v-show="sideTab === 'lines'" class="pane lines-pane">
                <ul class="lines">
                  <li v-for="(c, i) in info.candidates" :key="c.lineId">
                    <button type="button" :class="{ on: i === candIdx, dead: !!failedReason(c) }" :aria-pressed="i === candIdx" :title="candTitle(c)" @click="pick(i)">
                      <span class="hdot" :class="c.health" aria-hidden="true"></span>
                      <span class="l-text">
                        <span class="l-name">{{ candName(c) }}</span>
                        <span class="l-note">{{ lineNote(c, i) }}</span>
                      </span>
                      <span v-if="fastest === c.lineId && !speedBusy" class="tag fast">最快</span>
                      <span
                        v-else-if="preferred === c.lineId"
                        class="tag pref"
                        :title="syncSpeedsOn ? '测速记录（包括同步过来的）显示这条线路明显更快，所以先用它' : '这台设备上测得这条线路明显更快，所以先用它'"
                        >{{ syncSpeedsOn ? '测得较快' : '本机较快' }}</span
                      >
                      <span v-else-if="c.demoted" class="tag weak">不稳定</span>
                      <span v-if="speed[c.lineId]" class="spd mono" :class="{ bad: speed[c.lineId] !== 'pending' && !(speed[c.lineId] as SpeedResult).ok }">
                        {{ speedLabel(speed[c.lineId]!) }}
                      </span>
                    </button>
                  </li>
                </ul>
                <button type="button" class="speed-btn" @click="speedBusy ? cancelSpeed() : speedTest()">
                  {{ speedBusy ? '停止测速' : '给每条线路测速' }}
                </button>
                <p class="hint faint">依次下载每条线路的一小段视频比较速度，会用掉一些流量。</p>
                <span class="sr-only" role="status">{{ speedBusy ? '正在测速' : fastest !== null ? '测速完成' : '' }}</span>
                <div class="lines-foot">
                  <label class="check" title="根据这台设备的测速和播放速度，先用明显更快的线路；记录 14 天后过期">
                    <input v-model="prefs.preferFast" type="checkbox" />
                    <span>优先用测得较快的线路</span>
                  </label>
                  <label
                    class="check"
                    title="打开后，这台设备的测速记录会和同一账号下也打开了同步的设备合并（存在服务器上，只有线路的源和速度，不含播放地址）；家里和外面网络不同时可以只在常用的设备上打开"
                  >
                    <input type="checkbox" :checked="syncSpeedsOn" @change="toggleSpeedSync" />
                    <span>在我的设备间同步测速记录</span>
                  </label>
                  <button type="button" class="link-btn" @click="forgetSpeeds">{{ syncSpeedsOn ? '清除测速记录' : '清除本机测速记录' }}</button>
                </div>
              </div>
            </div>
          </aside>
          </Teleport>
        </div>
      </div>
    </section>

    <div v-if="info" class="container below">
      <div class="below-main">
        <p v-if="switchedNotice" class="notice" role="status">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>
          {{ switchedNotice }}
        </p>

        <div v-if="info" class="head">
          <div class="head-main">
            <h1 class="ttl">
              <RouterLink :to="`/v/${info.video.id}`" class="title-serif name">{{ info.video.title }}</RouterLink>
              <span class="ep-label">{{ info.episode.label }}</span>
            </h1>
            <div class="meta-row">
              <span v-if="meta">{{ meta }}</span>
              <span v-if="detail?.video.rating" class="rating">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg>
                <span class="sr-only">评分</span>{{ detail.video.rating.toFixed(1) }}
              </span>
              <span v-if="proxied && adInfo && adInfo.removed > 0" class="ad-badge" title="由服务端在 m3u8 里识别并移除的插播分片">
                <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
                这一集去掉了 {{ adInfo.removed }} 段广告，共 {{ Math.round(adInfo.seconds) }} 秒
              </span>
              <span v-else-if="proxied && adInfo?.skipped" class="ad-badge dim" title="疑似广告占比过高，为避免误删正片，这一集没有过滤">广告过多，这一集没有过滤</span>
            </div>
          </div>
          <div class="nav-eps">
            <RouterLink v-if="info.prev" class="btn pill" :to="{ query: { ep: info.prev.key, line: current?.lineId } }">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
              <span class="sr-only">上一集</span>{{ info.prev.label }}
            </RouterLink>
            <RouterLink v-if="info.next" class="btn primary pill" :to="{ query: { ep: info.next.key, line: current?.lineId } }">
              下一集<span class="hide-sm">&nbsp;{{ info.next.label }}</span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
            </RouterLink>
          </div>
        </div>

        <div v-if="detail" class="actions">
          <button type="button" class="btn pill outline" :class="{ on: !!detail.follow }" :aria-pressed="!!detail.follow" :disabled="followBusy" @click="toggleFollow">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" /></svg>
            {{ detail.follow ? '在追 · 新集会提醒' : '追剧' }}
          </button>
          <button type="button" class="btn pill outline" :class="{ on: detail.favorite }" :aria-pressed="detail.favorite" :disabled="followBusy" @click="toggleFavorite">
            <svg width="16" height="16" viewBox="0 0 24 24" :fill="detail.favorite ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>
            {{ detail.favorite ? '已收藏' : '收藏' }}
          </button>
          <RouterLink :to="`/v/${detail.video.id}`" class="btn pill outline">影片详情</RouterLink>
        </div>
        <!-- 窄屏时选集/线路栏挪到这里：手机上先看标题和上下集，再选集 -->
        <div id="side-narrow" class="side-narrow" />
        <section class="card panel skip-panel" aria-labelledby="h-skip">
          <div class="panel-head skip-head">
            <div class="skip-head-l">
              <h2 id="h-skip">片头片尾</h2>
              <span class="faint small">本剧所有集通用，跳过时会提示</span>
            </div>
            <div class="skip-head-r">
              <label class="skip-toggle">
                <span class="small" :class="prefs.skip ? '' : 'faint'">{{ prefs.skip ? '自动跳过已开' : '自动跳过已关' }}</span>
                <input v-model="prefs.skip" type="checkbox" role="switch" class="switch sm" />
              </label>
              <button
                v-if="skip.introSec || skip.outroSec"
                type="button"
                class="btn small ghost"
                :disabled="skipBusy"
                @click="savePrefs({ introSec: null, outroSec: null }, '已清除片头片尾设置')"
              >
                全部清除
              </button>
            </div>
          </div>

          <div class="tl-wrap">
            <div class="tl-meta mono">
              <span v-if="scrubSec !== null" class="tl-seeking">松开跳转到 {{ fmt(scrubSec) }}</span>
              <span v-else-if="seekPending && seekingTo !== null" class="tl-seeking">
                <i class="mini-spin" aria-hidden="true" />正在定位到 {{ fmt(seekingTo) }}…
              </span>
              <span v-else class="faint">{{ tlHover ? `点击或拖动跳转到 ${fmt(tlHover.sec)}` : dur ? '点击或拖动时间轴可快速定位检查画面' : '等待视频时长加载…' }}</span>
              <span v-if="dur" class="tl-now">{{ fmt(displayPos) }} <span class="faint">/ {{ fmt(dur) }}</span></span>
            </div>
            <div
              class="timeline"
              :class="{ ready: dur > 0, dragging: scrubSec !== null, seeking: seekPending }"
              role="slider"
              tabindex="0"
              :aria-label="'播放时间轴'"
              :aria-valuemin="0"
              :aria-valuemax="Math.floor(dur)"
              :aria-valuenow="Math.floor(displayPos)"
              @pointerdown="onTimelineDown"
              @pointermove="onTimelineMove"
              @pointerup="onTimelineUp"
              @pointercancel="onTimelineCancel"
              @pointerleave="onTimelineLeave"
              @keydown="onTimelineKey"
            >
              <i v-if="dur" class="played" :style="{ width: `${posPct * 100}%` }" />
              <i v-if="skip.introSec && dur" class="seg intro" :style="{ left: 0, width: `${Math.min(100, (skip.introSec / dur) * 100)}%` }" />
              <i v-if="skip.outroSec && dur" class="seg outro" :style="{ right: 0, width: `${Math.min(100, (skip.outroSec / dur) * 100)}%` }" />
              <template v-if="tlHover && scrubSec === null && dur">
                <i class="hover-line" :style="{ left: `${tlHover.pct * 100}%` }" />
                <span class="hover-tip mono" :class="{ flip: tlHover.pct > 0.84 }" :style="{ left: `${tlHover.pct * 100}%` }">{{ fmt(tlHover.sec) }}</span>
              </template>
              <template v-if="dur">
                <i class="head-line" :class="{ seeking: seekPending }" :style="{ left: `${posPct * 100}%` }" />
                <span class="head-time mono" :class="{ flip: posPct > 0.84, seeking: seekPending }" :style="{ left: `${posPct * 100}%` }">{{ fmt(displayPos) }}</span>
              </template>
            </div>
            <div v-if="dur" class="tl-axis mono faint">
              <span class="ax-group">
                <span>0:00</span>
                <span v-if="skip.introSec" class="ax-intro">片头结束 {{ fmt(skip.introSec) }}</span>
              </span>
              <span class="ax-group ax-right">
                <span v-if="outroStartSec !== null" class="ax-outro">片尾开始 {{ fmt(outroStartSec) }}</span>
                <span>{{ fmt(dur) }}</span>
              </span>
            </div>
          </div>

          <div class="skip-grid">
            <!-- 片头 -->
            <div class="skip-card" :class="{ active: !!skip.introSec }">
              <div class="sc-top">
                <span class="sc-title"><i class="sc-dot intro" aria-hidden="true" />片头跳过</span>
                <span class="sc-val mono" :class="{ on: !!skip.introSec }">{{ skip.introSec ? `0:00 – ${fmt(skip.introSec)}` : '未设置' }}</span>
                <div v-if="skip.introSec" class="sc-mini-ops">
                  <button type="button" class="mini-op" :disabled="!dur" title="跳转到片头结束处核对画面" @click="seekTo(skip.introSec!)">预览</button>
                  <button type="button" class="mini-op danger" :disabled="skipBusy" title="清除片头设置" @click="savePrefs({ introSec: null }, '已清除片头')">清除</button>
                </div>
              </div>
              <div class="sc-ctrl">
                <div class="stepper" role="group" aria-label="微调片头时长">
                  <button type="button" class="st-btn mono" :disabled="skipBusy || !skip.introSec" @click="stepSkip('introSec', -5)">−5s</button>
                  <input
                    v-model="introDraft"
                    class="st-in mono"
                    type="text"
                    inputmode="numeric"
                    placeholder="0:00"
                    aria-label="片头结束时间"
                    :disabled="skipBusy"
                    @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                    @blur="commitDraft('introSec')"
                  />
                  <button type="button" class="st-btn mono" :disabled="skipBusy" @click="stepSkip('introSec', 5)">+5s</button>
                </div>
                <button
                  type="button"
                  class="btn small sc-mark"
                  :disabled="skipBusy || state !== 'ready' || pos <= 1"
                  :title="`把当前播放位置 ${fmt(pos)} 设为片头结束点`"
                  @click="markIntro"
                >
                  设为当前 <span class="mono">{{ fmt(pos) }}</span>
                </button>
              </div>
              <div class="sc-presets">
                <span class="faint">常用</span>
                <button
                  v-for="s in INTRO_PRESETS"
                  :key="s"
                  type="button"
                  class="pre-chip mono"
                  :class="{ on: skip.introSec === s }"
                  :disabled="skipBusy"
                  @click="applyPreset('introSec', s)"
                >
                  {{ fmt(s) }}
                </button>
              </div>
            </div>

            <!-- 片尾 -->
            <div class="skip-card outro-card" :class="{ active: !!skip.outroSec }">
              <div class="sc-top">
                <span class="sc-title"><i class="sc-dot outro" aria-hidden="true" />片尾跳过</span>
                <span class="sc-val mono" :class="{ on: !!skip.outroSec }">
                  <template v-if="skip.outroSec">最后 {{ fmt(skip.outroSec) }}</template>
                  <template v-else>未设置</template>
                </span>
                <div v-if="skip.outroSec" class="sc-mini-ops">
                  <button type="button" class="mini-op" :disabled="outroStartSec === null" title="跳转到片尾起点核对画面" @click="outroStartSec !== null && seekTo(outroStartSec)">预览</button>
                  <button type="button" class="mini-op danger" :disabled="skipBusy" title="清除片尾设置" @click="savePrefs({ outroSec: null }, '已清除片尾')">清除</button>
                </div>
              </div>
              <div class="sc-ctrl">
                <div class="stepper" role="group" aria-label="微调片尾时长">
                  <button type="button" class="st-btn mono" :disabled="skipBusy || !skip.outroSec" @click="stepSkip('outroSec', -5)">−5s</button>
                  <input
                    v-model="outroDraft"
                    class="st-in mono"
                    type="text"
                    inputmode="numeric"
                    placeholder="0:00"
                    aria-label="片尾时长"
                    :disabled="skipBusy"
                    @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                    @blur="commitDraft('outroSec')"
                  />
                  <button type="button" class="st-btn mono" :disabled="skipBusy" @click="stepSkip('outroSec', 5)">+5s</button>
                </div>
                <button
                  type="button"
                  class="btn small sc-mark"
                  :disabled="skipBusy || state !== 'ready' || remainingAtPos <= 1"
                  :title="`从当前位置 ${fmt(pos)} 开始算片尾（剩余 ${fmt(remainingAtPos)}）`"
                  @click="markOutro"
                >
                  从当前起 <span class="mono">{{ fmt(pos) }}</span>
                </button>
              </div>
              <div class="sc-presets">
                <span class="faint">常用</span>
                <button
                  v-for="s in OUTRO_PRESETS"
                  :key="s"
                  type="button"
                  class="pre-chip mono"
                  :class="{ on: skip.outroSec === s }"
                  :disabled="skipBusy"
                  @click="applyPreset('outroSec', s)"
                >
                  {{ fmt(s) }}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="card panel opts" aria-label="播放设置">
          <label class="opt">
            <span class="opt-text"><span>去广告</span><span class="faint small">在服务端去掉 m3u8 里插播的广告分片</span></span>
            <input type="checkbox" role="switch" class="switch" :checked="prefs.adFilter" @change="toggleAdFilter" />
          </label>
          <label class="opt">
            <span class="opt-text"><span>自动播放下一集</span><span class="faint small">放完后倒数 {{ NEXT_COUNTDOWN_SEC }} 秒接着放</span></span>
            <input v-model="prefs.autoNext" type="checkbox" role="switch" class="switch" />
          </label>
        </section>

        <section v-if="detail && (detail.video.description || detail.video.director || detail.video.actors)" class="about" aria-labelledby="h-about">
          <h2 id="h-about">简介</h2>
          <p v-if="detail.video.description" class="desc" :class="{ open: descOpen }">{{ detail.video.description }}</p>
          <button v-if="detail.video.description && detail.video.description.length > 120" type="button" class="link-btn" :aria-expanded="descOpen" @click="descOpen = !descOpen">
            {{ descOpen ? '收起' : '展开' }}
          </button>
          <dl v-if="detail.video.director || detail.video.actors" class="credits">
            <template v-if="detail.video.director"><dt>导演</dt><dd>{{ detail.video.director }}</dd></template>
            <template v-if="detail.video.actors"><dt>主演</dt><dd>{{ detail.video.actors }}</dd></template>
          </dl>
        </section>
      </div>

      <aside v-if="similar.length" class="similar" aria-labelledby="h-similar">
        <h2 id="h-similar">相似影片</h2>
        <ul>
          <li v-for="s in similar.slice(0, 8)" :key="s.id">
            <RouterLink :to="`/v/${s.id}`" class="sim">
              <span class="sim-cover" aria-hidden="true">
                <img v-if="s.poster" :src="s.poster" alt="" loading="lazy" referrerpolicy="no-referrer" />
                <span v-else class="title-serif">{{ s.title.slice(0, 1) }}</span>
              </span>
              <span class="sim-text">
                <span class="sim-title">{{ s.title }}</span>
                <span class="faint small">{{ [s.year, s.area].filter(Boolean).join(' · ') }}</span>
                <span class="sim-status small">{{ !s.isFinished && s.latestEp && s.latestEp > 1 ? `更新至 ${s.latestEp} 集` : s.isFinished && s.totalEps && s.totalEps > 1 ? `全 ${s.totalEps} 集` : (s.remarks ?? '') }}</span>
              </span>
            </RouterLink>
          </li>
        </ul>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.play-page { padding-bottom: 64px; }
.top { margin: 0 0 12px; }

/* ---------------------------------------------------------------- 剧场区：播放器 + 选集 / 线路 */
.theater { background: #070606; border-bottom: 1px solid var(--line-soft); padding: 22px 0 26px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 348px; gap: 18px; align-items: stretch; }
.stage { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.player {
  position: relative;
  aspect-ratio: 16 / 9;
  background: #000;
  border-radius: var(--r-md);
  overflow: hidden;
  box-shadow: 0 20px 54px rgb(0 0 0 / 0.65), 0 0 0 1px rgb(255 248 235 / 0.08);
  user-select: none;
}
.player.web-fs {
  position: fixed;
  inset: 0;
  z-index: 200;
  width: 100vw;
  height: 100dvh;
  aspect-ratio: auto;
  border-radius: 0;
  box-shadow: none;
}
.player:fullscreen {
  border-radius: 0;
  box-shadow: none;
}
.player.hide-cursor { cursor: none; }
.player video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
.shutter {
  position: absolute;
  inset: 0;
  z-index: 5;
  background: rgb(255 255 255 / 0.55);
  pointer-events: none;
  animation: shutterFade 0.22s var(--ease) forwards;
}
@keyframes shutterFade { to { opacity: 0; } }
.overlay { position: absolute; inset: 0; z-index: 8; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center; padding: 20px; }
.overlay.loading { gap: 10px; background: radial-gradient(circle at center, rgb(14 13 12 / 0.7), rgb(0 0 0 / 0.85)); }
.overlay.failed { background: rgb(8 7 7 / 0.9); text-align: left; justify-items: stretch; }
/* 加载圈：弧长一伸一缩地转，和 Material 的进度圈一个思路 */
.spinner { width: 44px; height: 44px; margin-bottom: 4px; animation: spin 1.6s linear infinite; }
.spinner circle { fill: none; stroke-width: 3.5; }
.spinner .track { stroke: rgb(255 255 255 / 0.1); }
.spinner .arc { stroke: var(--accent); stroke-linecap: round; stroke-dasharray: 1 150; stroke-dashoffset: 0; animation: dash 1.4s ease-in-out infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes dash {
  0% { stroke-dasharray: 1 150; stroke-dashoffset: 0; }
  50% { stroke-dasharray: 90 150; stroke-dashoffset: -35; }
  100% { stroke-dasharray: 90 150; stroke-dashoffset: -124; }
}
@media (prefers-reduced-motion: reduce) {
  .spinner { animation-duration: 3s; }
  .spinner .arc { animation: none; stroke-dasharray: 60 150; }
}
.ltext { font-size: 17px; color: var(--text); }
.ltext strong { font-weight: 700; }
.pills { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.pills span { padding: 2px 10px; border-radius: 999px; background: rgb(255 255 255 / 0.08); color: var(--text-2); font-size: 13px; }
.lsub { font-size: 13px; color: var(--text-3); }
.fail-box { width: min(440px, 100%); display: flex; flex-direction: column; gap: 14px; }
.fail-box > strong { font-size: 20px; }
.fails { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.fails li { display: flex; gap: 12px; padding: 8px 12px; border-radius: 8px; background: rgb(255 255 255 / 0.05); }
.fails li span:first-child { flex: 0 0 auto; min-width: 96px; }
.fails li span:last-child { color: #e8a397; }
.fail-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.seek-pill {
  position: absolute; bottom: 68px; left: 50%; transform: translateX(-50%); margin: 0; z-index: 6;
  display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px; border-radius: 999px;
  background: rgb(14 13 12 / 0.86); border: 1px solid var(--accent-border); backdrop-filter: blur(10px);
  color: var(--text); font-size: 12.5px; pointer-events: none; box-shadow: var(--shadow-md);
}
.mini-spin {
  width: 12px; height: 12px; border-radius: 50%; flex: none;
  border: 1.8px solid rgb(242 166 59 / 0.25); border-top-color: var(--accent);
  animation: spin 0.75s linear infinite;
}
.toast { position: absolute; top: 16px; left: 20px; z-index: 6; margin: 0; padding: 7px 14px; border-radius: 999px; background: rgb(14 13 12 / 0.86); border: 1px solid var(--line); color: var(--text); font-size: 13px; pointer-events: none; }
.player.web-fs .toast,
.player:fullscreen .toast { top: 54px; }

.next-card {
  position: absolute; right: 20px; bottom: 74px; z-index: 7; width: min(328px, calc(100% - 40px)); box-sizing: border-box; padding: 15px;
  border-radius: var(--r-md); background: rgb(20 18 16 / 0.92); backdrop-filter: blur(14px);
  border: 1px solid var(--line); box-shadow: var(--shadow-lg), var(--rim);
  display: flex; flex-direction: column; gap: 12px;
}
.next-row { display: flex; align-items: center; gap: 12px; }
.next-thumb {
  flex: 0 0 88px; height: 50px; border-radius: 8px; background: linear-gradient(150deg, #4a3a2e, #1c1410);
  display: grid; place-items: center; font-weight: 600; color: rgb(255 255 255 / 0.65);
}
.next-text { display: flex; flex-direction: column; min-width: 0; }
.next-sub { font-size: 13px; color: var(--text-2); }
.next-sub b { color: var(--accent); }
.next-bar { height: 3px; border-radius: 999px; background: rgb(255 255 255 / 0.12); overflow: hidden; }
.next-bar i { display: block; height: 100%; background: var(--accent); transition: width 1s linear; }
.next-actions { display: flex; gap: 8px; }
.next-actions .btn { flex: 1; }

.notice { display: flex; align-items: center; gap: 8px; margin: 0; padding: 8px 12px; border-radius: 8px; background: #2a2414; color: var(--warn); font-size: 13px; }

.btn.pill { border-radius: 999px; min-height: 44px; padding: 0 18px; }
.btn.pill.small { min-height: 34px; padding: 0 14px; font-size: 13px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }
.btn.outline { background: transparent; min-height: 40px; font-size: 14px; }
.btn.outline.on { color: var(--accent); border-color: rgb(243 167 60 / 0.5); }
.link-btn { min-height: 32px; padding: 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link-btn:hover { color: var(--text); }

.head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 16px; }
.head-main { flex: 1 1 360px; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.ttl { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; font-weight: 400; }
.name { font-size: 28px; line-height: 1.25; font-weight: 700; letter-spacing: -0.015em; color: var(--text); }
.name:hover { color: var(--accent); }
.ep-label { font-size: 17px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-size: 13.5px; color: var(--text-2); }
.rating { display: inline-flex; align-items: center; gap: 4px; color: var(--warn); font-variant-numeric: tabular-nums; }
.ad-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: var(--ad-soft); color: var(--ad-text); font-size: 12.5px; }
.ad-badge.dim { background: var(--surface-2); color: var(--text-2); }
.nav-eps { display: flex; flex-wrap: wrap; gap: 8px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }

.side { position: relative; min-height: 360px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.side-in { position: absolute; inset: 0; display: flex; flex-direction: column; }
.tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; padding: 6px; border-bottom: 1px solid var(--line-soft); }
.tabs button {
  min-height: 38px; border-radius: var(--r-sm); border: 0; background: transparent; color: var(--text-2); font: inherit; font-size: 14.5px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.tabs button:hover { color: var(--text); background: rgb(244 239 230 / 0.045); }
.tabs button[aria-pressed='true'] { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }
.tabs .mono { font-size: 12px; color: var(--text-3); font-weight: 400; }
.pane { flex: 1; min-height: 0; padding: 14px 14px 16px; display: flex; flex-direction: column; gap: 12px; }
/* 选集网格按内容高，集多时在栏里滚动；图例紧跟网格，底部的更新提示贴底 */
.side-eps { flex: 0 1 auto; min-height: 0; }
.side-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-2); }
.legend { flex: none; display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--text-3); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.lg { width: 14px; height: 3px; border-radius: 99px; background: rgb(244 239 230 / 0.28); }
.lg.now { background: var(--accent); }
.side-foot { flex: none; margin-top: auto; display: flex; align-items: center; gap: 12px; padding: 12px 13px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); }
.foot-text { flex: 1; min-width: 0; display: flex; flex-direction: column; font-size: 13px; }
.foot-text strong { font-weight: 600; }
.faint-2 { color: var(--text-2); }
.follow-btn { min-height: 36px; border: 0; background: var(--accent); color: var(--accent-ink); font-weight: 600; }
.follow-btn.on { background: var(--surface-3); color: var(--text); border: 1px solid var(--line); }

.lines-pane { overflow-y: auto; }
.lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.lines button {
  width: 100%; min-height: 56px; padding: 8px 11px; border-radius: var(--radius); border: 1px solid transparent; background: transparent;
  color: var(--text); font: inherit; text-align: left; cursor: pointer; display: flex; align-items: center; gap: 10px;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.lines button:hover { background: rgb(244 239 230 / 0.045); }
.lines button.on { background: var(--surface-2); border-color: var(--line); box-shadow: inset 3px 0 0 var(--accent); }
.lines button.dead .l-name { color: var(--text-3); text-decoration: line-through; }
.hdot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }
.l-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.l-name { font-weight: 700; }
.l-note { font-size: 12px; color: var(--text-3); }
.dead .l-note { color: #e8a397; }
.tag { flex: none; padding: 1px 8px; border-radius: 6px; font-size: 12px; font-weight: 700; }
.tag.fast { background: rgb(79 192 141 / 0.16); color: #7fd9ae; }
.tag.pref { border: 1px solid var(--accent); color: var(--accent); font-weight: 400; }
.tag.weak { background: rgb(243 211 92 / 0.14); color: var(--warn); }
.spd { flex: none; font-size: 12px; color: var(--text-2); text-align: right; }
.spd.bad { color: #e8a397; }
.speed-btn {
  flex: none; min-height: 40px; border-radius: 10px; border: 1px dashed #3a332c; background: transparent; color: #d9d2c8; font: inherit; font-size: 14px; cursor: pointer;
}
.speed-btn:hover { border-color: var(--accent); color: var(--text); }
.hint { margin: 0; font-size: 12px; }
.lines-foot { margin-top: auto; padding-top: 10px; border-top: 1px solid #221f1c; display: flex; flex-direction: column; gap: 2px; }
.check { min-height: 40px; display: flex; align-items: center; gap: 10px; font-size: 14px; cursor: pointer; }
.check input { width: 18px; height: 18px; accent-color: var(--accent); }
.lines-foot .link-btn { align-self: flex-start; }

/* ---------------------------------------------------------------- 下方：片头片尾、设置、简介、相似 */
.below { display: flex; flex-wrap: wrap; gap: 32px; align-items: flex-start; padding-top: 24px; }
.below-main { flex: 999 1 640px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
.below-main > .head + .actions { margin-top: -6px; }
.side-narrow { display: contents; }
.panel { padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; border-radius: var(--r-lg); }
.panel-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
.panel h2, .about h2, .similar h2 { margin: 0; font-size: 17px; font-weight: 600; }

/* 片头片尾 */
.skip-head { justify-content: space-between; align-items: center; gap: 10px 16px; }
.skip-head-l { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.skip-head-r { display: flex; align-items: center; gap: 10px; }
.skip-toggle { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
.switch.sm { width: 38px; height: 22px; }
.switch.sm::after { top: 3px; left: 3px; width: 16px; height: 16px; }
.switch.sm:checked::after { left: 19px; }

.tl-wrap { display: grid; gap: 6px; }
.tl-meta { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 12px; }
.tl-seeking { display: inline-flex; align-items: center; gap: 6px; color: var(--accent); font-weight: 500; }
.tl-now { color: var(--text); font-weight: 500; }
.timeline {
  position: relative;
  height: 34px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line);
  overflow: hidden;
  touch-action: none;
  user-select: none;
  transition: border-color var(--t-fast) var(--ease);
}
.timeline.ready { cursor: pointer; }
.timeline.dragging { cursor: grabbing; border-color: var(--accent-border); }
.timeline.seeking { border-color: var(--accent-border); }
.timeline.ready:hover { border-color: var(--line-strong); }
.timeline:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.timeline .played { position: absolute; left: 0; top: 0; bottom: 0; background: rgb(244 239 230 / 0.055); pointer-events: none; }
.timeline .seg { position: absolute; top: 0; bottom: 0; pointer-events: none; transition: width var(--t-mid) var(--ease); }
.timeline .seg.intro {
  background: repeating-linear-gradient(135deg, rgb(242 166 59 / 0.34) 0 6px, rgb(242 166 59 / 0.2) 6px 12px);
  border-right: 2px solid var(--accent);
}
.timeline .seg.outro {
  background: repeating-linear-gradient(135deg, rgb(130 159 255 / 0.32) 0 6px, rgb(130 159 255 / 0.18) 6px 12px);
  border-left: 2px solid var(--ad);
}
.timeline .hover-line { position: absolute; top: 0; bottom: 0; width: 1px; background: rgb(244 239 230 / 0.45); pointer-events: none; }
.timeline .hover-tip {
  position: absolute; top: 50%; transform: translateY(-50%); margin-left: 6px; padding: 1px 6px; border-radius: 4px;
  background: var(--surface-3); border: 1px solid var(--line-strong); color: var(--text); font-size: 11px; white-space: nowrap; pointer-events: none; z-index: 2;
}
.timeline .hover-tip.flip { transform: translate(calc(-100% - 12px), -50%); }
.timeline .head-line { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text); box-shadow: 0 0 8px rgb(244 239 230 / 0.45); pointer-events: none; }
.timeline .head-line.seeking { background: var(--accent); box-shadow: 0 0 10px rgb(242 166 59 / 0.7); animation: seekPulse 1s ease-in-out infinite; }
.timeline .head-time {
  position: absolute; top: 50%; transform: translateY(-50%); margin-left: 7px; padding: 1px 6px; border-radius: 4px;
  background: rgb(12 11 10 / 0.72); color: var(--text); font-size: 11.5px; white-space: nowrap; pointer-events: none;
}
.timeline .head-time.seeking { border: 1px solid var(--accent-border); color: var(--accent); }
.timeline .head-time.flip { transform: translate(calc(-100% - 14px), -50%); }
@keyframes seekPulse { 50% { opacity: 0.45; } }
.tl-axis { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px 12px; font-size: 11.5px; }
.ax-group { display: inline-flex; align-items: center; gap: 10px; }
.ax-right { margin-left: auto; }
.tl-axis .ax-intro { color: var(--accent); }
.tl-axis .ax-outro { color: var(--ad-text); }

.skip-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.skip-card {
  padding: 14px 15px;
  border-radius: var(--r-md);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 11px;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.skip-card.active { border-color: var(--accent-border); background: rgb(242 166 59 / 0.035); }
.skip-card.outro-card.active { border-color: rgb(130 159 255 / 0.36); background: rgb(130 159 255 / 0.04); }
.sc-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sc-title { display: inline-flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 600; color: var(--text); }
.sc-dot { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.sc-dot.intro { background: var(--accent); }
.sc-dot.outro { background: var(--ad); }
.sc-val { font-size: 12.5px; color: var(--text-3); }
.sc-val.on { color: var(--accent); font-weight: 600; }
.outro-card .sc-val.on { color: var(--ad-text); }
.sc-mini-ops { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; }
.mini-op {
  height: 24px; padding: 0 7px; border-radius: 5px; border: 0; background: transparent; color: var(--text-2);
  font-size: 12px; cursor: pointer; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.mini-op:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.mini-op.danger { color: var(--bad-text); }
.mini-op.danger:hover:not(:disabled) { background: var(--bad-soft); }
.mini-op:disabled { opacity: 0.4; cursor: not-allowed; }

.sc-ctrl { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.stepper {
  display: inline-flex; align-items: center; border-radius: var(--r-sm); border: 1px solid var(--line);
  background: var(--bg); overflow: hidden; height: 34px;
}
.st-btn {
  height: 100%; padding: 0 9px; border: 0; background: transparent; color: var(--text-2); font-size: 12px; cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.st-btn:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.st-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.st-in {
  width: 66px; height: 100%; padding: 0 4px; border: 0; border-left: 1px solid var(--line-soft); border-right: 1px solid var(--line-soft);
  background: transparent; color: var(--text); text-align: center; font-size: 13px; outline: none;
}
.st-in:focus { background: var(--surface); color: var(--accent); }
.sc-mark { flex: 1 1 auto; min-height: 34px; font-size: 12.5px; padding: 0 11px; }
.sc-mark .mono { color: var(--accent); font-weight: 600; }
.outro-card .sc-mark .mono { color: var(--ad-text); }

.sc-presets { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.pre-chip {
  height: 26px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--line); background: transparent;
  color: var(--text-2); font-size: 12px; cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.pre-chip:hover:not(:disabled) { border-color: var(--line-strong); color: var(--text); background: var(--surface-2); }
.pre-chip.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); font-weight: 600; }
.outro-card .pre-chip.on { background: var(--ad-soft); border-color: rgb(130 159 255 / 0.42); color: var(--ad-text); }
.pre-chip:disabled { opacity: 0.4; cursor: not-allowed; }
@media (max-width: 720px) {
  .skip-grid { grid-template-columns: 1fr; }
}
.opts { gap: 0; padding: 4px 20px; }
.opt { min-height: 60px; display: flex; align-items: center; gap: 16px; cursor: pointer; }
.opt + .opt { border-top: 1px solid #221f1c; }
.opt-text { flex: 1; display: flex; flex-direction: column; }
.switch {
  appearance: none; flex: none; position: relative; width: 44px; height: 26px; margin: 0; border-radius: 999px;
  background: #3a332c; cursor: pointer; transition: background 0.15s;
}
.switch::after {
  content: ''; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: var(--text); transition: left 0.15s;
}
.switch:checked { background: var(--accent); }
.switch:checked::after { left: 21px; }
.switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.about { display: flex; flex-direction: column; gap: 8px; }
.desc { margin: 0; color: #d9d2c8; max-width: 760px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.desc.open { display: block; }
.about .link-btn { align-self: flex-start; }
.credits { margin: 4px 0 0; display: grid; grid-template-columns: auto 1fr; gap: 4px 16px; font-size: 14px; }
.credits dt { color: var(--text-3); }
.credits dd { margin: 0; color: #d9d2c8; }

.similar { flex: 1 1 320px; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.similar ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.sim { display: flex; align-items: center; gap: 14px; padding: 7px 8px; border-radius: var(--radius); color: var(--text); transition: background-color var(--t-fast) var(--ease); }
.sim:hover { background: var(--surface); }
.sim:hover .sim-title { color: var(--accent); }
.sim-cover { position: relative; flex: 0 0 54px; height: 81px; border-radius: var(--r-xs); overflow: hidden; background: var(--surface-2); box-shadow: inset 0 0 0 1px rgb(255 248 235 / 0.08); display: grid; place-items: center; color: var(--text-3); font-size: 20px; }
.sim-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform 280ms var(--ease); }
.sim:hover .sim-cover img { transform: scale(1.05); }
.sim-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sim-title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: color var(--t-fast) var(--ease); }
.sim-status { color: var(--text-2); }

@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .side { min-height: 0; }
  .side-in { position: static; }
  .pane { padding-bottom: 14px; }
}
@media (max-width: 640px) {
  .theater { padding-top: 0; }
  .theater > .container { padding: 0; }
  .player { border-radius: 0; }
  .theater { padding-bottom: 0; border-bottom: 0; }
  .name { font-size: 22px; }
  .hide-sm { display: none; }
  .nav-eps { width: 100%; }
  .nav-eps .btn { flex: 1; }
  .next-card { bottom: 12px; right: 12px; }
  .skip-row .spacer { display: none; }
}
</style>
