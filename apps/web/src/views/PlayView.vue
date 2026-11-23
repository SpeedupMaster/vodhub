<script setup lang="ts">
import { preferFastest, speedKey, type PlayCandidate, type PlayInfo, type VideoDetail } from '@vodhub/shared';
import Hls, { ErrorDetails, ErrorTypes, Events } from 'hls.js';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api, type HistoryInput } from '../api.ts';
import EpisodeGrid from '../components/EpisodeGrid.vue';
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

let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
let saveTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let mediaRecovered = false;
let loadSeq = 0;
let introDone = false;
/** 本次加载要从哪里开始；线路加载失败时 video 还没有进度，靠它接着原来的位置 */
let pendingStart = 0;
let outroDone = false;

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

function teardown() {
  clearTimers();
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
  failures.value = [];
  switchedNotice.value = '';
  start(i, videoEl.value?.currentTime ?? 0);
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

function goNext() {
  const i = info.value;
  save();
  if (i?.next) void router.replace({ query: { ep: i.next.key, line: current.value?.lineId } });
}

function onEnded() {
  // 看完了：进度记为片长；开了自动连播就进入下一集
  if (prefs.autoNext) goNext();
  else save();
}

/** 跳过片头 / 片尾：每集只自动跳一次，用户手动拖回去不会再被跳走 */
function onTimeUpdate() {
  const v = videoEl.value;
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
      showToast('已跳过片尾，进入下一集');
      goNext();
    } else {
      showToast('片尾开始了');
    }
  }
}

async function savePrefs(patch: Partial<PlayInfo['skip']>) {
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
  } catch (e) {
    showToast(`保存失败：${(e as Error).message}`);
  } finally {
    skipBusy.value = false;
  }
}

function markIntro() {
  const v = videoEl.value;
  if (v && v.currentTime > 1) void savePrefs({ introSec: Math.floor(v.currentTime) });
}

function markOutro() {
  const v = videoEl.value;
  if (v && Number.isFinite(v.duration)) void savePrefs({ outroSec: Math.max(1, Math.floor(v.duration - v.currentTime)) });
}

watch(
  () => [route.params.id, route.query.ep, route.query.line],
  (_n, old) => {
    if (old) save();
    void load();
  },
);

onMounted(() => {
  void load();
  saveTimer = setInterval(() => {
    if (videoEl.value && !videoEl.value.paused) save();
  }, SAVE_INTERVAL_MS);
  window.addEventListener('pagehide', saveOnUnload);
});

onBeforeRouteLeave(() => {
  save();
});

onBeforeUnmount(() => {
  clearInterval(saveTimer);
  clearTimeout(toastTimer);
  window.removeEventListener('pagehide', saveOnUnload);
  teardown();
  cancelSpeed();
  document.title = 'VodHub';
});
</script>

<template>
  <div class="play-page">
    <div class="container">
      <p v-if="error" class="error-box top">{{ error }}</p>
      <div class="layout">
        <div class="stage">
          <div class="player">
            <!-- 连接时先不要原生控件：Chrome 的控件自带一个加载圈，会和下面的叠在一起 -->
            <video ref="videoEl" :controls="state !== 'loading'" playsinline preload="auto" @pause="save" @ended="onEnded" @timeupdate="onTimeUpdate" />
            <div v-if="state === 'loading'" class="overlay loading" aria-live="polite">
              <svg class="spinner" viewBox="0 0 50 50" aria-hidden="true">
                <circle class="track" cx="25" cy="25" r="20" />
                <circle class="arc" cx="25" cy="25" r="20" />
              </svg>
              <template v-if="current">
                <span class="ltext">正在连接 <strong>{{ candName(current) }}</strong></span>
                <span class="lsub">
                  <template v-if="proxied">去广告代理</template>
                  <template v-if="proxied && info && info.candidates.length > 1"> · </template>
                  <template v-if="info && info.candidates.length > 1">线路 {{ candIdx + 1 }} / {{ info.candidates.length }}</template>
                </span>
              </template>
              <span v-else class="ltext">正在加载…</span>
            </div>
            <div v-else-if="state === 'failed'" class="overlay failed" role="alert">
              <strong>所有线路都无法播放</strong>
              <ul v-if="failures.length" class="fails">
                <li v-for="f in failures" :key="f.name">{{ f.name }}：{{ f.reason }}</li>
              </ul>
              <span v-else class="faint">这一集没有可用的播放地址</span>
              <button v-if="info?.candidates.length" type="button" class="btn" @click="retry">重试</button>
            </div>
            <p v-if="toast" class="toast" role="status">{{ toast }}</p>
          </div>

          <p v-if="switchedNotice" class="notice" role="status">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>
            {{ switchedNotice }}
          </p>

          <div v-if="info" class="bar">
            <div class="ttl">
              <RouterLink :to="`/v/${info.video.id}`" class="title-serif name">{{ info.video.title }}</RouterLink>
              <span class="muted">{{ info.episode.label }}</span>
              <span v-if="proxied && adInfo && adInfo.removed > 0" class="ad-badge" title="由服务端在 m3u8 里识别并移除的插播分片">
                <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
                已去除 {{ adInfo.removed }} 段广告 · {{ Math.round(adInfo.seconds) }} 秒
              </span>
              <span v-else-if="proxied && adInfo?.skipped" class="ad-badge dim" title="疑似广告占比过高，为避免误删正片，这一集没有过滤">广告过多，未过滤</span>
            </div>
            <div class="row nav-eps">
              <RouterLink v-if="info.prev" class="btn small" :to="{ query: { ep: info.prev.key, line: current?.lineId } }">上一集</RouterLink>
              <RouterLink v-if="info.next" class="btn small" :to="{ query: { ep: info.next.key, line: current?.lineId } }">下一集</RouterLink>
            </div>
          </div>

          <div v-if="info && info.candidates.length > 1" class="cands">
            <span class="faint label">线路</span>
            <button
              v-for="(c, i) in info.candidates"
              :key="c.lineId"
              type="button"
              class="chip"
              :class="{ on: i === candIdx, dead: failures.some((f) => f.name === candName(c)), weak: c.demoted }"
              :title="candTitle(c)"
              @click="pick(i)"
            >
              <span class="hdot" :class="c.health" aria-hidden="true"></span>
              {{ candName(c) }}
              <span class="sr-only">（{{ candTitle(c) }}）</span>
              <span v-if="c.demoted" class="weak-tag" aria-hidden="true">不稳定</span>
              <span v-if="speed[c.lineId]" class="spd mono" :class="{ bad: speed[c.lineId] !== 'pending' && !(speed[c.lineId] as SpeedResult).ok }">
                {{ speedLabel(speed[c.lineId]!) }}
              </span>
              <span v-if="fastest === c.lineId && !speedBusy" class="fast-tag">最快</span>
              <span v-else-if="preferred === c.lineId" class="pref-tag" :title="syncSpeedsOn ? '测速记录（包括同步过来的）显示这条线路明显更快，所以先用它' : '这台设备上测得这条线路明显更快，所以先用它'">{{ syncSpeedsOn ? '测得较快' : '本机较快' }}</span>
            </button>
            <button
              type="button"
              class="btn ghost small speed-btn"
              :title="'依次下载每条线路的一小段视频，比较速度（会占用一些流量）'"
              @click="speedBusy ? cancelSpeed() : speedTest()"
            >
              {{ speedBusy ? '停止测速' : '测速' }}
            </button>
            <span class="sr-only" role="status">{{ speedBusy ? '正在测速' : fastest !== null ? '测速完成' : '' }}</span>
          </div>

          <section v-if="info" class="tools card" aria-label="播放设置">
            <div class="toggles">
              <label class="switch">
                <input type="checkbox" :checked="prefs.adFilter" @change="toggleAdFilter" />
                <span>去广告</span>
              </label>
              <label class="switch">
                <input v-model="prefs.skip" type="checkbox" />
                <span>跳过片头片尾</span>
              </label>
              <label class="switch">
                <input v-model="prefs.autoNext" type="checkbox" />
                <span>自动播放下一集</span>
              </label>
              <label class="switch" title="根据这台设备的测速和播放速度，先用明显更快的线路；记录 14 天后过期">
                <input v-model="prefs.preferFast" type="checkbox" />
                <span>优先用测得较快的线路</span>
              </label>
              <label
                class="switch"
                title="打开后，这台设备的测速记录会和同一账号下也打开了同步的设备合并（存在服务器上，只有线路的源和速度，不含播放地址）；家里和外面网络不同时可以只在常用的设备上打开"
              >
                <input type="checkbox" :checked="syncSpeedsOn" @change="toggleSpeedSync" />
                <span>在我的设备间同步测速记录</span>
              </label>
              <button type="button" class="btn ghost small" @click="forgetSpeeds">{{ syncSpeedsOn ? '清除测速记录' : '清除本机测速记录' }}</button>
            </div>
            <div class="skip-row">
              <span class="faint">本剧片头</span>
              <strong class="mono">{{ skip.introSec ? fmt(skip.introSec) : '未设置' }}</strong>
              <span class="faint">片尾</span>
              <strong class="mono">{{ skip.outroSec ? `最后 ${fmt(skip.outroSec)}` : '未设置' }}</strong>
              <span class="spacer" />
              <button type="button" class="btn small" :disabled="skipBusy || state !== 'ready'" @click="markIntro">片头到此结束</button>
              <button type="button" class="btn small" :disabled="skipBusy || state !== 'ready'" @click="markOutro">片尾从此开始</button>
              <button
                v-if="skip.introSec || skip.outroSec"
                type="button"
                class="btn small ghost"
                :disabled="skipBusy"
                @click="savePrefs({ introSec: null, outroSec: null })"
              >
                清除
              </button>
            </div>
          </section>
        </div>

        <aside v-if="episodeLine && info" class="side card">
          <EpisodeGrid
            :key="episodeLine.id"
            class="side-eps"
            variant="side"
            :episodes="episodeLine.episodes"
            :current="info.episode.key"
            :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
          >
            <template #head>
              <strong>选集</strong>
              <span class="faint side-sub">{{ episodeLine.label }} · {{ episodeLine.episodes.length }} 集</span>
            </template>
          </EpisodeGrid>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.play-page { padding: 20px 0 56px; }
.top { margin-bottom: 12px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 20px; align-items: start; }
.player { position: relative; aspect-ratio: 16 / 9; background: #000; border-radius: 10px; overflow: hidden; }
.player video { width: 100%; height: 100%; display: block; background: #000; }
.overlay { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 10px; background: rgb(0 0 0 / 0.65); text-align: center; padding: 20px; }
.overlay.failed { background: rgb(14 13 12 / 0.92); }
.fails { margin: 0; padding: 0; list-style: none; font-size: 13px; color: var(--bad); }
.overlay.loading { gap: 6px; background: radial-gradient(circle at center, rgb(14 13 12 / 0.7), rgb(0 0 0 / 0.85)); }
/* 加载圈：弧长一伸一缩地转，和 Material 的进度圈一个思路 */
.spinner { width: 40px; height: 40px; margin-bottom: 8px; animation: spin 1.6s linear infinite; }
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
.ltext { font-size: 15px; color: var(--text); }
.ltext strong { font-weight: 600; }
.lsub { min-height: 1.4em; font-size: 12px; color: var(--text-3); }
.toast { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); margin: 0; padding: 6px 14px; border-radius: 999px; background: rgb(14 13 12 / 0.85); color: var(--text); font-size: 13px; pointer-events: none; }
.notice { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; padding: 8px 12px; border-radius: 8px; background: #2a2414; color: var(--warn); font-size: 13px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 14px; }
.ttl { display: flex; align-items: baseline; gap: 12px; min-width: 0; flex-wrap: wrap; }
.name { font-size: 22px; }
.ad-badge { display: inline-flex; align-items: center; gap: 5px; align-self: center; padding: 3px 10px; border-radius: 999px; background: rgb(124 156 255 / 0.14); color: var(--ad); font-size: 12px; }
.ad-badge.dim { background: var(--surface-2); color: var(--text-2); }
.cands { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 10px; }
.cands .label { font-size: 13px; margin-right: 6px; }
.chip.dead { color: var(--bad); text-decoration: line-through; }
.chip { gap: 6px; }
.hdot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }
.weak-tag { font-size: 11px; color: var(--warn); }
.spd { font-size: 11px; color: var(--text-2); }
.spd.bad { color: var(--bad); }
.fast-tag { padding: 1px 6px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 600; }
.speed-btn { margin-left: 4px; }
.pref-tag { padding: 1px 6px; border-radius: 999px; border: 1px solid var(--accent); color: var(--accent); font-size: 11px; }
.tools { margin-top: 14px; padding: 12px 14px; display: grid; gap: 10px; }
.toggles { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.switch { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; font-size: 14px; cursor: pointer; }
.switch input { width: 16px; height: 16px; accent-color: var(--accent); }
.skip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 13px; }
.skip-row .spacer { flex: 1; }
.side { display: flex; flex-direction: column; padding: 14px 12px 14px 14px; max-height: calc(100vh - 96px); position: sticky; top: 76px; }
.side-eps { flex: 1; min-height: 0; }
.side-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .side { position: static; max-height: none; }
}
@media (max-width: 640px) {
  .play-page { padding-top: 0; }
  .play-page > .container { padding: 0; }
  .player { border-radius: 0; }
  .bar, .cands, .notice, .side, .tools { margin-left: 14px; margin-right: 14px; }
}
</style>
