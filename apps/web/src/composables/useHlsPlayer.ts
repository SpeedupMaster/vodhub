import { SPEED_MAX_PLAUSIBLE, speedKey, type PlayCandidate, type PlayInfo } from '@vodhub/shared';
import Hls, { ErrorDetails, ErrorTypes, Events } from 'hls.js';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue';
import { api, type HistoryInput } from '../api.ts';
import { fmtClock } from '../lib/clock.ts';
import { saveSpeed } from '../lib/linePrefs.ts';
import { isInIntroWindow } from '../lib/playMode.ts';
import { findNearbyBufferedStart, isTimeBuffered } from '../lib/pts.ts';

/** 首帧超时：超过这个时间还没加载出画面，就换下一条线路 */
const FIRST_FRAME_TIMEOUT_MS = 15_000;
const SAVE_INTERVAL_MS = 15_000;
/** 连续缓冲超过这个时长，提示是否有更快的可用线路 */
const STALL_SUGGEST_MS = 6_000;

export interface AdInfo {
  removed: number;
  seconds: number;
  skipped: boolean;
}

export interface LineFailure {
  lineId: number;
  name: string;
  reason: string;
}

export interface UseHlsPlayerOptions {
  info: Ref<PlayInfo | null>;
  error: Ref<string>;
  adFilter: Ref<boolean>;
  skipEnabled: Ref<boolean>;
  autoNext: Ref<boolean>;
  /** 是否允许片头片尾跳过（单集电影传 false，屏蔽自动跳过与 I 键） */
  skipAllowed?: Ref<boolean>;
  showToast: (text: string) => void;
  onCancelCountdown: () => void;
  onStartCountdown: (fromOutro: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  /** E 键：开关选集栏 */
  onToggleSide?: () => void;
  /** 自动跳过片头时回调（用于带「回到片头」按钮的撤回提示） */
  onIntroAutoSkipped?: (introSec: number) => void;
  /** 播放中连续缓冲超时回调（触发智能切源建议条） */
  onLongStall?: () => void;
  /** 分片下载实测速度回调（用于慢速线路自动后台探测备用线） */
  onSpeedSample?: (bps: number) => void;
  /** Esc 优先关闭已打开的浮层或抽屉；返回 true 表示已消费 */
  onEscape?: () => boolean;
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

export function useHlsPlayer(opts: UseHlsPlayerOptions) {
  const playerEl = ref<HTMLElement | null>(null);
  const videoEl = ref<HTMLVideoElement | null>(null);
  const candIdx = ref(0);
  const state = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const failures = ref<LineFailure[]>([]);
  const switchedNotice = ref('');
  const hls = shallowRef<Hls | null>(null);
  const adInfo = ref<AdInfo | null>(null);
  /** 已经因代理失败而改走原始地址的候选（按下标） */
  const rawFallback = ref(new Set<number>());

  /** 当前播放位置和片长（秒） */
  const pos = ref(0);
  const dur = ref(0);
  /** 这次加载从哪里开始，连接中提示“将从 xx 续播” */
  const resumeFrom = ref(0);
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

  let firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setInterval> | undefined;
  let seekShowTimer: ReturnType<typeof setTimeout> | undefined;
  let seekWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
  let hideControlsTimer: ReturnType<typeof setTimeout> | undefined;
  let clickToggleTimer: ReturnType<typeof setTimeout> | undefined;
  let shutterTimer: ReturnType<typeof setTimeout> | undefined;
  let stallSuggestTimer: ReturnType<typeof setTimeout> | undefined;
  let seekSeq = 0;
  let mediaRecovered = false;
  let introDone = false;
  const introUndone = ref(false);
  let stallSuggested = false;
  /** 本次加载要从哪里开始；线路加载失败时 video 还没有进度，靠它接着原来的位置 */
  let pendingStart = 0;
  let outroDone = false;
  let lastStallAt = 0;
  /** 每次 start 绑定在 video 上的监听器；换线路时一起解绑，避免旧线路的回调在新线路上触发 */
  let listeners: AbortController | null = null;

  const current = computed<PlayCandidate | undefined>(() => opts.info.value?.candidates[candIdx.value]);
  const usesProxy = (i: number) => {
    const c = opts.info.value?.candidates[i];
    return !!c && opts.adFilter.value && c.adFiltered && !rawFallback.value.has(i);
  };
  const proxied = computed(() => usesProxy(candIdx.value));
  const skip = computed(() => opts.info.value?.skip ?? { introSec: null, outroSec: null });
  const displayPos = computed(() => scrubSec.value ?? seekingTo.value ?? pos.value);
  const posPct = computed(() => (dur.value > 0 ? Math.max(0, Math.min(1, displayPos.value / dur.value)) : 0));
  /** 去广告失败时可以提供“关掉去广告再试” */
  const canDropAdFilter = computed(() => opts.adFilter.value && (opts.info.value?.candidates ?? []).some((c) => c.adFiltered));
  /** 当前处于片头跳过窗口且未自动跳过（或已撤回）时显示画面内「跳过片头」胶囊 */
  const inIntroWindow = computed(
    () =>
      (opts.skipAllowed ? opts.skipAllowed.value : true) &&
      state.value === 'ready' &&
      isInIntroWindow(displayPos.value, skip.value.introSec, dur.value) &&
      (!opts.skipEnabled.value || introUndone.value),
  );
  const failedReason = (c: PlayCandidate) => failures.value.find((f) => f.lineId === c.lineId)?.reason;

  function clearStallSuggestTimer() {
    clearTimeout(stallSuggestTimer);
    stallSuggestTimer = undefined;
  }

  function clearTimers() {
    clearTimeout(firstFrameTimer);
    firstFrameTimer = undefined;
    clearStallSuggestTimer();
  }

  function clearSeekState() {
    clearTimeout(seekShowTimer);
    clearTimeout(seekWatchdogTimer);
    seekShowTimer = undefined;
    seekWatchdogTimer = undefined;
    seekingTo.value = null;
    seekPending.value = false;
  }

  function teardown() {
    clearTimers();
    clearSeekState();
    scrubSec.value = null;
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

  function resetForLoad() {
    teardown();
    pos.value = 0;
    dur.value = 0;
    failures.value = [];
    switchedNotice.value = '';
    rawFallback.value = new Set();
    introDone = false;
    introUndone.value = false;
    outroDone = false;
    stallSuggested = false;
    state.value = 'idle';
  }

  function markSkipHandled() {
    introDone = true;
    outroDone = true;
  }

  function skipIntroNow() {
    const introSec = skip.value.introSec;
    if ((opts.skipAllowed && !opts.skipAllowed.value) || !introSec || state.value !== 'ready') return;
    introDone = true;
    introUndone.value = false;
    seekTo(introSec);
    if (opts.onIntroAutoSkipped) opts.onIntroAutoSkipped(introSec);
    else opts.showToast(`已跳过片头 ${fmtClock(introSec)}`);
  }

  function undoIntroSkip() {
    if (state.value !== 'ready') return;
    introDone = true;
    introUndone.value = true;
    seekTo(0);
    opts.showToast('已回到片头');
  }

  function snapshot(): HistoryInput | null {
    const v = videoEl.value;
    const i = opts.info.value;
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

  function syncBuffered() {
    const v = videoEl.value;
    if (!v) return;
    const list: { start: number; end: number }[] = [];
    for (let i = 0; i < v.buffered.length; i++) {
      list.push({ start: v.buffered.start(i), end: v.buffered.end(i) });
    }
    buffered.value = list;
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
      switchedNotice.value = `${c.label} 经去广告代理加载失败（${reason}），已改用原始地址重试`;
      start(candIdx.value, resumeAt);
      return;
    }
    if (!failures.value.some((f) => f.lineId === c.lineId)) {
      failures.value.push({ lineId: c.lineId, name: c.label, reason });
    }
    api.report({ lineId: c.lineId, episodeId: c.episodeId, kind: 'fail', reason });
    saveSpeed(speedKey(c.sourceId, usesProxy(candIdx.value)), 0);
    // 往后找还没失败过的线路，到末尾再从头找（手动选了后面的线路时也能回到前面能用的）
    const all = opts.info.value?.candidates ?? [];
    const failed = new Set(failures.value.map((f) => f.lineId));
    const order = all.map((_, k) => (candIdx.value + 1 + k) % all.length);
    const next = order.find((k) => !failed.has(all[k]!.lineId)) ?? -1;
    if (next >= 0) {
      switchedNotice.value = `${c.label} 无法播放（${reason}），已自动切换到 ${opts.info.value!.candidates[next]!.label}`;
      start(next, resumeAt);
    } else {
      teardown();
      state.value = 'failed';
    }
  }

  function start(i: number, startAt: number) {
    const c = opts.info.value?.candidates[i];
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
      // 播放时顺便记下分片下载速度（排除太小的分片以及命中浏览器磁盘/内存缓存导致的极短耗时假高值）
      const sampleKey = speedKey(c.sourceId, url !== c.rawUrl);
      h.on(Events.FRAG_LOADED, (_e, data) => {
        const st = data.frag.stats;
        const ms = st.loading.end - st.loading.start;
        if (st.loaded < 256 * 1024 || ms < 40) return;
        const fragUrl = data.frag.url;
        if (fragUrl && typeof performance !== 'undefined' && typeof performance.getEntriesByName === 'function') {
          const entries = performance.getEntriesByName(fragUrl, 'resource') as PerformanceResourceTiming[];
          const last = entries.at(-1);
          if (last && last.transferSize === 0 && last.decodedBodySize > 0) return;
        }
        const bps = st.loaded / (ms / 1000);
        if (bps <= SPEED_MAX_PLAUSIBLE) {
          saveSpeed(sampleKey, bps);
          opts.onSpeedSample?.(bps);
        }
      });
      // 暂停态 seek 到去广告断点附近时，新分片缓冲好后若目标点落在微小空洞前，主动对齐到已缓冲起点让浏览器立刻出帧
      h.on(Events.FRAG_BUFFERED, () => {
        syncBuffered();
        if (seekingTo.value === null || !v.seeking) return;
        if (!isTimeBuffered(v.buffered, v.currentTime)) {
          const holeStart = findNearbyBufferedStart(v.buffered, v.currentTime);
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
      opts.error.value = '当前浏览器不支持 HLS 播放';
      return;
    }
    v.play().catch(() => {
      // 浏览器可能禁止自动播放，等用户点击
    });
  }

  function pick(i: number) {
    save();
    opts.onCancelCountdown();
    failures.value = [];
    switchedNotice.value = '';
    start(i, videoEl.value?.currentTime ?? 0);
  }

  function retry() {
    failures.value = [];
    switchedNotice.value = '';
    rawFallback.value = new Set();
    state.value = 'idle';
    start(0, opts.info.value?.resumeSec ?? 0);
  }

  /** 全部线路都失败时：关掉去广告，用原始地址从头再试 */
  function retryWithoutAds() {
    opts.adFilter.value = false;
    retry();
  }

  /** 切换去广告：从当前位置用另一种地址重新加载 */
  function toggleAdFilter() {
    opts.adFilter.value = !opts.adFilter.value;
    rawFallback.value = new Set();
    if (current.value?.adFiltered && state.value !== 'idle') start(candIdx.value, videoEl.value?.currentTime ?? 0);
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
      const holeStart = findNearbyBufferedStart(cur.buffered, target);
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
    if (!v.seeking && isTimeBuffered(v.buffered, target)) clearSeekState();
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
    opts.showToast(`播放倍速 ${r}x`);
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
      opts.showToast('当前无法切换画中画');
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
      opts.showToast('当前浏览器不支持全屏');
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
      opts.showToast('画面尚未就绪，稍后再试');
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
          opts.showToast('截图失败，请重试');
          return;
        }
        const clean = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
        const t = fmtClock(v.currentTime).replace(/:/g, '-');
        const name = [clean(opts.info.value?.video.title ?? 'VodHub'), clean(opts.info.value?.episode.label ?? ''), t].filter(Boolean).join('-') + '.png';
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
        opts.showToast(`已保存截图（${w}×${h}）`);
      }, 'image/png');
    } catch {
      opts.showToast('当前播放源受跨域限制，无法直接截图');
    }
  }

  function onEnded() {
    // 看完了：进度记为片长；开了自动连播就倒数后进入下一集
    save();
    if (opts.autoNext.value && opts.info.value?.next) opts.onStartCountdown(false);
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
    if (!v || state.value !== 'ready' || !opts.skipEnabled.value || (opts.skipAllowed && !opts.skipAllowed.value)) return;
    const { introSec, outroSec } = skip.value;
    if (!introDone && introSec && v.currentTime < introSec - 1) {
      introDone = true;
      v.currentTime = introSec;
      if (opts.onIntroAutoSkipped) opts.onIntroAutoSkipped(introSec);
      else opts.showToast(`已跳过片头 ${fmtClock(introSec)}`);
      return;
    }
    if (v.currentTime > 5) introDone = true;
    if (!outroDone && outroSec && Number.isFinite(v.duration) && v.duration > outroSec + 30 && v.currentTime >= v.duration - outroSec) {
      outroDone = true;
      if (opts.autoNext.value && opts.info.value?.next) {
        opts.onStartCountdown(true);
      } else {
        opts.showToast('片尾开始了');
      }
    }
  }

  function onGlobalKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;

    if (e.key === 'Escape') {
      if (opts.onEscape?.()) {
        e.preventDefault();
        return;
      }
      if (webFullscreen.value) {
        e.preventDefault();
        webFullscreen.value = false;
        return;
      }
    }
    if (state.value !== 'ready') return;
    const k = e.key.toLowerCase();
    if (k === 'i' && inIntroWindow.value) {
      e.preventDefault();
      skipIntroNow();
    } else if (e.key === ' ' || k === 'k') {
      if (e.key === ' ' && target && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.tagName === 'SUMMARY')) return;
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
    } else if (k === 'e' && opts.onToggleSide) {
      e.preventDefault();
      opts.onToggleSide();
    } else if (e.shiftKey && k === 'p' && opts.info.value?.prev) {
      e.preventDefault();
      opts.onPrev();
    } else if (e.shiftKey && k === 'n' && opts.info.value?.next) {
      e.preventDefault();
      opts.onNext();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && target?.getAttribute('role') !== 'slider') {
      e.preventDefault();
      const step = e.shiftKey ? 15 : 5;
      seekTo(displayPos.value + (e.key === 'ArrowRight' ? step : -step));
      bumpControls();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (webFullscreen.value || fullscreen.value)) {
      e.preventDefault();
      const next = Math.max(0, Math.min(1, (muted.value ? 0 : volume.value) + (e.key === 'ArrowUp' ? 0.1 : -0.1)));
      setVolume(next);
      opts.showToast(`音量 ${Math.round(next * 100)}%`);
      bumpControls();
    }
  }

  watch([buffering, state, seekPending, playing], ([buf, st, pending]) => {
    if (buf && st === 'ready' && !pending && !stallSuggested && opts.onLongStall) {
      if (!stallSuggestTimer) {
        stallSuggestTimer = setTimeout(() => {
          stallSuggestTimer = undefined;
          if (buffering.value && state.value === 'ready' && !seekPending.value && !stallSuggested) {
            stallSuggested = true;
            opts.onLongStall?.();
          }
        }, STALL_SUGGEST_MS);
      }
    } else {
      clearStallSuggestTimer();
    }
  });

  watch(webFullscreen, (on) => {
    document.body.style.overflow = on ? 'hidden' : '';
  });

  onMounted(() => {
    saveTimer = setInterval(() => {
      if (videoEl.value && !videoEl.value.paused) save();
    }, SAVE_INTERVAL_MS);
    window.addEventListener('pagehide', saveOnUnload);
    window.addEventListener('keydown', onGlobalKey);
    document.addEventListener('fullscreenchange', onFullscreenChange);
  });

  onBeforeUnmount(() => {
    clearInterval(saveTimer);
    clearTimeout(hideControlsTimer);
    clearTimeout(clickToggleTimer);
    clearTimeout(shutterTimer);
    window.removeEventListener('pagehide', saveOnUnload);
    window.removeEventListener('keydown', onGlobalKey);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.body.style.overflow = '';
    teardown();
  });

  return {
    playerEl,
    videoEl,
    candIdx,
    state,
    failures,
    switchedNotice,
    adInfo,
    pos,
    dur,
    resumeFrom,
    seekingTo,
    seekPending,
    scrubSec,
    displayPos,
    posPct,
    playing,
    buffering,
    buffered,
    volume,
    muted,
    rate,
    webFullscreen,
    fullscreen,
    pipSupported,
    pipActive,
    controlsVisible,
    shutterFlash,
    current,
    usesProxy,
    proxied,
    canDropAdFilter,
    inIntroWindow,
    failedReason,
    start,
    teardown,
    resetForLoad,
    markSkipHandled,
    skipIntroNow,
    undoIntroSkip,
    save,
    pick,
    retry,
    retryWithoutAds,
    toggleAdFilter,
    seekTo,
    bumpControls,
    onPlayerLeave,
    togglePlay,
    onPlayerClick,
    onPlayerDblClick,
    setVolume,
    toggleMute,
    setRate,
    togglePip,
    toggleWebFullscreen,
    toggleFullscreen,
    captureScreenshot,
    syncMediaTime,
    syncBuffered,
    onSeeking,
    onSeeked,
    onPlay,
    onPlaying,
    onPause,
    onVolumeChange,
    onEnded,
    onTimeUpdate,
  };
}
