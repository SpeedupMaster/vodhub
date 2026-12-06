<script setup lang="ts">
import { preferFastest, speedKey, type PlayInfo, type VideoCard, type VideoDetail } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import EpisodeGrid from '../components/EpisodeGrid.vue';
import PlayerControls from '../components/PlayerControls.vue';
import PosterCard from '../components/PosterCard.vue';
import LinePopover from '../components/play/LinePopover.vue';
import MobileBottomSheet from '../components/play/MobileBottomSheet.vue';
import NextEpisodeCard from '../components/play/NextEpisodeCard.vue';
import PlaySidebar from '../components/play/PlaySidebar.vue';
import SettingsPopover from '../components/play/SettingsPopover.vue';
import { useHlsPlayer } from '../composables/useHlsPlayer.ts';
import { useLineSpeed } from '../composables/useLineSpeed.ts';
import { fmtClock } from '../lib/clock.ts';
import { loadSpeeds } from '../lib/linePrefs.ts';
import {
  evaluateSlowSample,
  hasMultipleEpisodes,
  isSingleMovie,
  pickFasterCandidate,
  splitCredits,
  type FasterCandidate,
} from '../lib/playMode.ts';
import { speedText } from '../lib/speedtest.ts';

const PREFS_KEY = 'vh.player';
const NEXT_COUNTDOWN_SEC = 5;

interface PlayerPrefs {
  adFilter: boolean;
  skip: boolean;
  autoNext: boolean;
  /** 优先用这台设备上测得较快的线路（M9） */
  preferFast: boolean;
  /** 选集侧栏收起，播放器占满整行；null 表示没手动切过，默认剧集展开 */
  sideCollapsed: boolean | null;
}

function loadPrefs(): PlayerPrefs {
  const base: PlayerPrefs = { adFilter: true, skip: true, autoNext: true, preferFast: true, sideCollapsed: null };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return base;
  }
}

const route = useRoute();
const router = useRouter();
const info = ref<PlayInfo | null>(null);
const detail = ref<VideoDetail | null>(null);
const error = ref('');
const prefs = reactive(loadPrefs());
const toast = ref('');
const introUndoSec = ref<number | null>(null);
const stallFaster = ref<FasterCandidate | null>(null);
const skipBusy = ref(false);
const similar = ref<VideoCard[]>([]);
const descEl = ref<HTMLElement | null>(null);
const descOpen = ref(false);
const descClamped = ref(false);
const followBusy = ref(false);
const countdown = ref<number | null>(null);
const countdownFromOutro = ref(false);

/** 桌面端/全屏舞台层浮层（互斥，独立于 PlayerControls，在 loading/failed 态同样可打开） */
const desktopPop = ref<'lines' | 'settings' | null>(null);
/** 移动端非全屏底部抽屉 */
const mobileSheet = ref<'settings' | 'lines' | 'episodes' | null>(null);
/** 手机竖屏吸顶播放器的底边坐标，用于定位视频下方半屏抽屉 */
const belowVideoTop = ref(226);

let countdownTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let introUndoTimer: ReturnType<typeof setTimeout> | undefined;
let playerResizeObs: ResizeObserver | null = null;
let descResizeObs: ResizeObserver | null = null;
let loadSeq = 0;

function measureDescOverflow() {
  const el = descEl.value;
  if (!el || descOpen.value || phone.value) return;
  descClamped.value = el.scrollHeight > el.clientHeight + 1;
}

watch(prefs, (p) => localStorage.setItem(PREFS_KEY, JSON.stringify(p)));

function showToast(text: string) {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

function showIntroUndoToast(sec: number) {
  introUndoSec.value = sec;
  clearTimeout(introUndoTimer);
  introUndoTimer = setTimeout(() => (introUndoSec.value = null), 6000);
}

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

/** 响应式断点：≤960 窄屏，≤640 手机竖屏 */
const narrowMq = matchMedia('(max-width: 960px)');
const phoneMq = matchMedia('(max-width: 640px)');
const narrow = ref(narrowMq.matches);
const phone = ref(phoneMq.matches);
const onNarrow = () => (narrow.value = narrowMq.matches);
const onPhone = () => (phone.value = phoneMq.matches);

const drawerOpen = ref(false);

function closeAllPopovers(): boolean {
  if (desktopPop.value) {
    desktopPop.value = null;
    return true;
  }
  if (mobileSheet.value) {
    mobileSheet.value = null;
    return true;
  }
  if (drawerOpen.value) {
    drawerOpen.value = false;
    return true;
  }
  return false;
}

const skipAllowed = ref(true);

const player = useHlsPlayer({
  info,
  error,
  adFilter: toRef(prefs, 'adFilter'),
  skipEnabled: toRef(prefs, 'skip'),
  autoNext: toRef(prefs, 'autoNext'),
  skipAllowed,
  showToast,
  onCancelCountdown: cancelCountdown,
  onStartCountdown: startCountdown,
  onPrev: goPrev,
  onNext: goNext,
  onToggleSide: toggleSide,
  onIntroAutoSkipped: showIntroUndoToast,
  onLongStall: onLongStallDetected,
  onSpeedSample: onFragSpeedSample,
  onEscape: closeAllPopovers,
});

const {
  playerEl,
  videoEl,
  candIdx,
  state,
  failures,
  switchedNotice,
  pos,
  dur,
  resumeFrom,
  seekingTo,
  seekPending,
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
} = player;

const candidates = computed(() => info.value?.candidates ?? []);
const currentLineId = computed(() => current.value?.lineId);
const { speed, speedBusy, preferred, fastest, speedTest, probeBackups, cancelProbe, cancelSpeed, resetSpeed } = useLineSpeed({
  candidates,
  currentLineId,
  usesProxy,
  showToast,
});

const manualLinePicked = ref(false);
const autoProbed = ref(false);
let slowStreak = 0;
let lastLiveBps = 0;

const videoId = computed(() => Number(route.params.id));
const episodeLine = computed(() => {
  const d = detail.value;
  if (!d) return null;
  return d.lines.find((l) => l.id === current.value?.lineId) ?? d.lines.reduce((a, b) => (b.episodes.length > a.episodes.length ? b : a), d.lines[0]!);
});
const episodeCount = computed(() => episodeLine.value?.episodes.length ?? 0);
const singleMovie = computed(() => isSingleMovie(episodeCount.value, detail.value?.video, info.value?.episode.label));
const multiEp = computed(() => hasMultipleEpisodes(episodeCount.value));
watch(singleMovie, (isMovie) => (skipAllowed.value = !isMovie), { immediate: true });
watch(candIdx, () => (stallFaster.value = null));

const skip = computed(() => info.value?.skip ?? { introSec: null, outroSec: null });
const curEpIdx = computed(() => episodeLine.value?.episodes.findIndex((e) => e.key === info.value?.episode.key) ?? -1);

const meta = computed(() => {
  const v = detail.value?.video;
  if (!v) return '';
  const status = !v.isFinished && v.latestEp && v.latestEp > 1 ? `更新至 ${v.latestEp} 集` : v.isFinished && v.totalEps && v.totalEps > 1 ? `全 ${v.totalEps} 集` : v.remarks;
  return [v.year, v.area, v.genres?.split(/[,，/]/).slice(0, 2).join(' / '), status].filter(Boolean).join(' · ');
});

const directors = computed(() => splitCredits(detail.value?.video.director, 6));
const actors = computed(() => splitCredits(detail.value?.video.actors, 10));

const nextAirText = computed(() => {
  const n = detail.value?.video.nextAir;
  if (!n) return '';
  const d = new Date(`${n.date}T00:00:00`);
  const wd = '日一二三四五六'[d.getDay()];
  return `${n.ep ? `第 ${n.ep} 集` : '下一集'}预计 ${d.getMonth() + 1} 月 ${d.getDate()} 日周${wd}更新`;
});

const currentSpeedBadge = computed(() => {
  const c = current.value;
  if (!c) return '';
  const live = speed.value[c.lineId];
  if (live && live !== 'pending' && live.ok) return speedText(live.bytesPerSec);
  const saved = loadSpeeds()[speedKey(c.sourceId, proxied.value)];
  return saved && saved.bps > 0 ? speedText(saved.bps) : '';
});

const isFs = computed(() => webFullscreen.value || fullscreen.value);
const sideCollapsed = computed(() => !multiEp.value || (prefs.sideCollapsed ?? false));
const sideMount = computed<'inline' | 'drawer'>(() => (isFs.value ? 'drawer' : 'inline'));
const sideHidden = computed(() => {
  if (!multiEp.value) return true;
  if (isFs.value) return !drawerOpen.value;
  return narrow.value || sideCollapsed.value;
});
const sideOpen = computed(() => !sideHidden.value);
const showSkipPill = computed(() => inIntroWindow.value && !singleMovie.value && !!skip.value.introSec);

watch(isFs, (fs) => {
  drawerOpen.value = false;
  desktopPop.value = null;
  if (fs) mobileSheet.value = null;
});

watch(narrow, (isNarrow) => {
  if (isNarrow) desktopPop.value = null;
  else mobileSheet.value = null;
});

function measureBelowVideoTop() {
  const el = playerEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.height > 0) belowVideoTop.value = Math.round(rect.bottom);
}

function toggleSide() {
  if (!multiEp.value) return;
  if (isFs.value) {
    desktopPop.value = null;
    drawerOpen.value = !drawerOpen.value;
  } else if (narrow.value) {
    openPanel('episodes');
  } else {
    prefs.sideCollapsed = !sideCollapsed.value;
  }
}

function openPanel(kind: 'lines' | 'settings' | 'episodes') {
  if (narrow.value && !isFs.value) {
    measureBelowVideoTop();
    mobileSheet.value = mobileSheet.value === kind ? null : kind;
    return;
  }
  if (kind === 'episodes') {
    toggleSide();
    return;
  }
  drawerOpen.value = false;
  desktopPop.value = desktopPop.value === kind ? null : kind;
  player.bumpControls();
}

function onStageClick() {
  if (desktopPop.value) {
    desktopPop.value = null;
    return;
  }
  player.onPlayerClick();
}

async function triggerAutoProbe(currentBps: number) {
  if (!prefs.preferFast || manualLinePicked.value || autoProbed.value || speedBusy.value) return;
  if (candidates.value.length <= 1 || state.value !== 'ready') return;
  autoProbed.value = true;
  const seq = loadSeq;
  const startIdx = candIdx.value;
  const best = await probeBackups(startIdx, currentBps);
  if (!best || seq !== loadSeq || manualLinePicked.value || candIdx.value !== startIdx || state.value !== 'ready') return;
  const prevLabel = current.value?.label ?? '当前线路';
  const prevSpeed = currentBps > 0 ? `（${speedText(currentBps)}）` : '';
  stallFaster.value = null;
  player.pick(best.index);
  preferred.value = best.candidate.lineId;
  const msg = `${prevLabel}较慢${prevSpeed}，已自动切换至 ${best.candidate.label}（${speedText(best.bytesPerSec)}）`;
  switchedNotice.value = msg;
  showToast(msg);
}

function onFragSpeedSample(bps: number) {
  lastLiveBps = bps;
  const res = evaluateSlowSample(slowStreak, bps);
  slowStreak = res.streak;
  if (res.slow) void triggerAutoProbe(bps);
}

function onManualPick(i: number) {
  cancelProbe();
  manualLinePicked.value = true;
  stallFaster.value = null;
  player.pick(i);
}

function onLongStallDetected() {
  const picked = pickFasterCandidate(candidates.value, candIdx.value, speed.value, loadSpeeds(), usesProxy);
  if (picked) {
    stallFaster.value = picked;
    return;
  }
  void triggerAutoProbe(lastLiveBps > 0 ? lastLiveBps : 128 * 1024);
}

function switchToStallFaster() {
  const f = stallFaster.value;
  if (!f) return;
  cancelProbe();
  manualLinePicked.value = true;
  stallFaster.value = null;
  player.pick(f.index);
}

function onUndoIntroSkip() {
  introUndoSec.value = null;
  clearTimeout(introUndoTimer);
  player.undoIntroSkip();
}

function goBack() {
  if (window.history.length > 1) router.back();
  else if (detail.value) void router.push(`/v/${detail.value.video.id}`);
  else void router.push('/');
}

async function copyShareLink() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    showToast('已复制播放链接');
  } catch {
    showToast('复制失败，请从地址栏复制链接');
  }
}

function goPrev() {
  const i = info.value;
  player.save();
  if (i?.prev) void router.replace({ query: { ep: i.prev.key, line: current.value?.lineId } });
}

function goNext() {
  const i = info.value;
  player.save();
  if (i?.next) void router.replace({ query: { ep: i.next.key, line: current.value?.lineId } });
}

function playNextNow() {
  cancelCountdown();
  goNext();
}

async function load() {
  const seq = ++loadSeq;
  player.resetForLoad();
  resetSpeed();
  cancelCountdown();
  desktopPop.value = null;
  mobileSheet.value = null;
  introUndoSec.value = null;
  stallFaster.value = null;
  manualLinePicked.value = false;
  autoProbed.value = false;
  slowStreak = 0;
  lastLiveBps = 0;
  descOpen.value = false;
  if (detail.value?.video.id !== videoId.value) {
    similar.value = [];
    const id = videoId.value;
    void api
      .similar(id)
      .then((r) => id === videoId.value && (similar.value = r))
      .catch(() => undefined);
  }
  error.value = '';
  const ep = typeof route.query.ep === 'string' ? route.query.ep : undefined;
  const line = route.query.line ? Number(route.query.line) : undefined;
  try {
    const [fetched, d] = await Promise.all([
      api.play(videoId.value, ep, line),
      detail.value?.video.id === videoId.value ? Promise.resolve(detail.value) : api.detail(videoId.value),
    ]);
    if (seq !== loadSeq) return;
    let p = fetched;
    preferred.value = null;
    if (prefs.preferFast && line == null) {
      const r = preferFastest(
        p.candidates,
        (c) => speedKey(c.sourceId, prefs.adFilter && c.adFiltered),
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
    player.start(0, p.resumeSec ?? 0);
  } catch (e) {
    if (seq === loadSeq) error.value = (e as Error).message;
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
    player.markSkipHandled();
    if (feedback) showToast(feedback);
  } catch (e) {
    showToast(`保存失败：${(e as Error).message}`);
  } finally {
    skipBusy.value = false;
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

function onDocPointerDown(e: PointerEvent) {
  if (!desktopPop.value) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('.stage-pop, .pc-line-pill, .load-switch, .fail-actions .link-btn, [aria-label="播放设置"]')) return;
  desktopPop.value = null;
}

watch(
  () => [route.params.id, route.query.ep, route.query.line],
  (_n, old) => {
    if (old) player.save();
    void load();
  },
);

watch(playerEl, (el) => {
  playerResizeObs?.disconnect();
  if (!el || typeof ResizeObserver === 'undefined') return;
  playerResizeObs = new ResizeObserver(measureBelowVideoTop);
  playerResizeObs.observe(el);
  measureBelowVideoTop();
});

watch(descEl, (el) => {
  descResizeObs?.disconnect();
  if (!el || typeof ResizeObserver === 'undefined') {
    descClamped.value = false;
    return;
  }
  descResizeObs = new ResizeObserver(measureDescOverflow);
  descResizeObs.observe(el);
  void nextTick(measureDescOverflow);
});

watch(
  () => [detail.value?.video.description, descOpen.value, phone.value],
  () => {
    if (!descOpen.value) void nextTick(measureDescOverflow);
  },
  { flush: 'post' },
);

onMounted(() => {
  narrowMq.addEventListener('change', onNarrow);
  phoneMq.addEventListener('change', onPhone);
  document.addEventListener('pointerdown', onDocPointerDown);
  void load();
});

onBeforeRouteLeave(() => {
  player.save();
});

onBeforeUnmount(() => {
  narrowMq.removeEventListener('change', onNarrow);
  phoneMq.removeEventListener('change', onPhone);
  document.removeEventListener('pointerdown', onDocPointerDown);
  playerResizeObs?.disconnect();
  descResizeObs?.disconnect();
  clearTimeout(toastTimer);
  clearTimeout(introUndoTimer);
  cancelCountdown();
  document.title = 'VodHub';
});
</script>

<template>
  <div class="play-page" :class="{ 'is-phone': phone }">
    <section class="theater" :class="{ 'single-theater': !multiEp && !narrow }">
      <div class="container">
        <p v-if="error" class="error-box top">{{ error }}</p>
        <div
          class="layout"
          :class="{
            'single-stage': !multiEp && !narrow,
            'side-collapsed': multiEp && sideCollapsed && !narrow,
          }"
        >
          <div class="stage">
            <div
              ref="playerEl"
              class="player"
              :class="{ 'web-fs': webFullscreen, 'hide-cursor': playing && !controlsVisible && state === 'ready' && !desktopPop }"
              @pointermove="player.bumpControls"
              @pointerleave="player.onPlayerLeave"
              @click="onStageClick"
              @dblclick="player.onPlayerDblClick"
            >
              <video
                ref="videoEl"
                playsinline
                preload="auto"
                @loadedmetadata="player.syncMediaTime"
                @durationchange="player.syncMediaTime"
                @loadeddata="player.syncMediaTime"
                @progress="player.syncBuffered"
                @seeking="player.onSeeking"
                @seeked="player.onSeeked"
                @play="player.onPlay"
                @playing="player.onPlaying"
                @pause="player.onPause"
                @waiting="buffering = true"
                @canplay="buffering = false"
                @volumechange="player.onVolumeChange"
                @enterpictureinpicture="pipActive = true"
                @leavepictureinpicture="pipActive = false"
                @ended="player.onEnded"
                @timeupdate="player.onTimeUpdate"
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
                :intro-sec="singleMovie ? null : skip.introSec"
                :outro-sec="singleMovie ? null : skip.outroSec"
                :volume="volume"
                :muted="muted"
                :rate="rate"
                :has-prev="multiEp && !!info?.prev"
                :has-next="multiEp && !!info?.next"
                :prev-label="info?.prev?.label"
                :next-label="info?.next?.label"
                :title="info?.video.title"
                :ep-label="info?.episode.label"
                :web-fullscreen="webFullscreen"
                :fullscreen="fullscreen"
                :pip-supported="pipSupported"
                :pip-active="pipActive"
                :side-btn="multiEp && (!narrow || isFs)"
                :side-open="sideOpen"
                :line-label="current?.label"
                :line-health="current?.health"
                :line-speed="currentSpeedBadge"
                :line-open="desktopPop === 'lines' || mobileSheet === 'lines'"
                :settings-open="desktopPop === 'settings' || mobileSheet === 'settings'"
                :phone-top-bar="phone && !isFs"
                @toggle-play="player.togglePlay"
                @seek="player.seekTo"
                @prev="goPrev"
                @next="goNext"
                @set-volume="player.setVolume"
                @toggle-mute="player.toggleMute"
                @set-rate="player.setRate"
                @screenshot="player.captureScreenshot"
                @toggle-pip="player.togglePip"
                @toggle-web-fullscreen="player.toggleWebFullscreen"
                @toggle-fullscreen="player.toggleFullscreen"
                @toggle-side="toggleSide"
                @toggle-lines="openPanel('lines')"
                @toggle-settings="openPanel('settings')"
                @back="goBack"
                @interact="player.bumpControls"
              />

              <!-- 桌面端 & 全屏舞台层浮层（z-index 高于 loading/failed，加载等待与失败态均可随时换源） -->
              <div v-if="info && desktopPop === 'lines'" class="stage-pop">
                <LinePopover
                  mode="popover"
                  :candidates="info.candidates"
                  :cand-idx="candIdx"
                  :proxied="proxied"
                  :failures="failures"
                  :speed="speed"
                  :speed-busy="speedBusy"
                  :fastest="fastest"
                  :preferred="preferred"
                  :prefer-fast="prefs.preferFast"
                  @pick="onManualPick"
                  @speed-test="speedTest"
                  @cancel-speed="cancelSpeed"
                  @update:prefer-fast="prefs.preferFast = $event"
                  @close="desktopPop = null"
                />
              </div>

              <div v-if="info && desktopPop === 'settings'" class="stage-pop">
                <SettingsPopover
                  mode="popover"
                  :is-single-movie="singleMovie"
                  :skip="skip"
                  :skip-enabled="prefs.skip"
                  :ad-filter="prefs.adFilter"
                  :auto-next="prefs.autoNext"
                  :prefer-fast="prefs.preferFast"
                  :next-countdown-sec="NEXT_COUNTDOWN_SEC"
                  :skip-busy="skipBusy"
                  :ready="state === 'ready'"
                  :pos="pos"
                  :dur="dur"
                  @update:skip-enabled="prefs.skip = $event"
                  @update:auto-next="prefs.autoNext = $event"
                  @update:prefer-fast="prefs.preferFast = $event"
                  @toggle-ad-filter="player.toggleAdFilter"
                  @seek="player.seekTo"
                  @save-prefs="savePrefs"
                  @toast="showToast"
                />
              </div>

              <!-- 画面内情境式「跳过片头」胶囊 -->
              <button
                v-if="showSkipPill && skip.introSec"
                type="button"
                class="skip-intro-pill"
                :class="{
                  'left-side': !!desktopPop || (isFs && drawerOpen && multiEp),
                  'above-stall': !!stallFaster && (!!desktopPop || (isFs && drawerOpen && multiEp)),
                }"
                @click.stop="player.skipIntroNow"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M5 6.3a1 1 0 0 1 1.54-.84l8.6 5.7a1 1 0 0 1 0 1.68l-8.6 5.7A1 1 0 0 1 5 17.7V6.3Z" />
                  <rect x="17.6" y="5" width="2.4" height="14" rx="1.2" />
                </svg>
                <span>跳过片头</span>
                <span class="mono dim-t">→ {{ fmtClock(skip.introSec) }}</span>
                <kbd class="hide-sm">I</kbd>
              </button>

              <!-- 连续缓冲卡顿智能切源提示 -->
              <div v-if="stallFaster && state === 'ready'" class="stall-toast" role="status" @click.stop @dblclick.stop>
                <span class="st-dot" aria-hidden="true" />
                <span>当前线路偶发缓冲 · 检测到 <b>{{ stallFaster.candidate.label }}</b> <span class="mono ok-t">{{ speedText(stallFaster.bytesPerSec) }}</span> 更快</span>
                <button type="button" class="st-go" @click="switchToStallFaster">一键切换</button>
                <button type="button" class="st-x" aria-label="忽略" @click="stallFaster = null">×</button>
              </div>

              <div id="side-drawer" class="side-drawer" :class="{ open: isFs && drawerOpen && multiEp }" @click.stop @dblclick.stop @pointermove.stop />

              <!-- 手机竖屏在 loading/failed 态隐藏全局顶栏时，始终保留播放器左上角返回键 -->
              <button
                v-if="phone && !isFs && (state === 'loading' || state === 'failed')"
                type="button"
                class="stage-back"
                aria-label="返回"
                @click.stop="goBack"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>

              <div v-if="state === 'loading'" class="overlay loading" aria-live="polite" @click.stop @dblclick.stop>
                <svg class="spinner" viewBox="0 0 50 50" aria-hidden="true">
                  <circle class="track" cx="25" cy="25" r="20" />
                  <circle class="arc" cx="25" cy="25" r="20" />
                </svg>
                <template v-if="current">
                  <span class="ltext">正在连接 <strong>{{ current.label }}</strong></span>
                  <span class="pills">
                    <span v-if="info && info.candidates.length > 1">线路 {{ candIdx + 1 }} / {{ info.candidates.length }}</span>
                    <span v-if="resumeFrom > 1">将从 {{ fmtClock(resumeFrom) }} 续播</span>
                  </span>
                  <button
                    v-if="info && info.candidates.length > 1"
                    type="button"
                    class="btn pill glass load-switch"
                    @click="openPanel('lines')"
                  >
                    换其他线路
                  </button>
                </template>
                <span v-else class="ltext">正在加载…</span>
              </div>

              <div v-else-if="state === 'failed'" class="overlay failed" role="alert" @click.stop @dblclick.stop>
                <div class="fail-box">
                  <strong>{{ failures.length ? `${failures.length} 条线路都没能播放` : '这一集没有可用的播放地址' }}</strong>
                  <ul v-if="failures.length" class="fails">
                    <li v-for="f in failures" :key="f.lineId"><span>{{ f.name }}</span><span>{{ f.reason }}</span></li>
                  </ul>
                  <div v-if="info?.candidates.length" class="fail-actions">
                    <button type="button" class="btn primary pill" @click="player.retry">全部重试</button>
                    <button v-if="canDropAdFilter" type="button" class="btn pill glass" @click="player.retryWithoutAds">关掉去广告再试</button>
                    <button type="button" class="link-btn" @click="openPanel('lines')">看线路详情</button>
                  </div>
                </div>
              </div>

              <NextEpisodeCard
                v-if="countdown !== null && info?.next"
                :next-label="info.next.label"
                :countdown="countdown"
                :total-sec="NEXT_COUNTDOWN_SEC"
                :from-outro="countdownFromOutro"
                :drawer-open="isFs && drawerOpen && multiEp"
                @play-now="playNextNow"
                @cancel="cancelCountdown"
              />

              <p v-if="seekPending && seekingTo !== null && state === 'ready'" class="seek-pill mono" role="status" aria-live="polite">
                <i class="mini-spin" aria-hidden="true" />
                正在定位 {{ fmtClock(seekingTo) }}…
              </p>

              <!-- 自动跳过片头防误跳撤回提示 -->
              <div v-if="introUndoSec !== null" class="toast undo-toast" role="status" @click.stop @dblclick.stop>
                <span>已跳过片头 {{ fmtClock(introUndoSec) }}</span>
                <button type="button" class="undo-btn" @click="onUndoIntroSkip">回到片头</button>
              </div>
              <p v-else-if="toast" class="toast" role="status">{{ toast }}</p>
            </div>
          </div>

          <!-- 桌面端专注选集侧栏 & 全屏毛玻璃抽屉（仅多集剧集） -->
          <PlaySidebar
            v-if="info && multiEp"
            :mount="sideMount"
            :hidden="sideHidden"
            :info="info"
            :detail="detail"
            :episode-line="episodeLine"
            :cur-ep-idx="curEpIdx"
            :pos-pct="posPct"
            @close="toggleSide"
          />
        </div>
      </div>
    </section>

    <!-- 剧场下方：全宽影院单栏流（彻底消灭左下留白，零广告徽章，零常驻设置卡片） -->
    <main v-if="info" class="container below-full">
      <p v-if="switchedNotice" class="notice" role="status">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>
        {{ switchedNotice }}
      </p>

      <section class="info-block">
        <!-- Row 1: 标题 + 动作同行 -->
        <div class="head-row">
          <div class="head-main">
            <h1 class="ttl">
              <RouterLink :to="`/v/${info.video.id}`" class="title-serif name">{{ info.video.title }}</RouterLink>
              <span class="ep-pill">{{ info.episode.label }}</span>
            </h1>
            <button
              v-if="phone && detail && (detail.video.description || directors.length || actors.length)"
              type="button"
              class="mob-desc-toggle"
              :aria-expanded="descOpen"
              @click="descOpen = !descOpen"
            >
              简介 {{ descOpen ? '▴' : '›' }}
            </button>
          </div>

          <!-- 桌面/平板动作栏：同行右对齐 -->
          <div v-if="detail && !phone" class="actions-desktop">
            <button
              v-if="!singleMovie"
              type="button"
              class="btn pill outline"
              :class="{ on: !!detail.follow }"
              :aria-pressed="!!detail.follow"
              :disabled="followBusy"
              @click="toggleFollow"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" :fill="detail.follow ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" /></svg>
              {{ detail.follow ? '在追 · 新集提醒' : '追剧' }}
            </button>
            <button
              type="button"
              class="btn pill outline"
              :class="{ on: detail.favorite }"
              :aria-pressed="detail.favorite"
              :disabled="followBusy"
              @click="toggleFavorite"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" :fill="detail.favorite ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>
              {{ detail.favorite ? '已收藏' : '收藏' }}
            </button>
            <button type="button" class="btn pill outline" @click="copyShareLink">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></svg>
              分享
            </button>
            <RouterLink :to="`/v/${detail.video.id}`" class="btn pill outline">影片详情</RouterLink>
            <RouterLink v-if="multiEp && info.prev" class="btn pill" :to="{ query: { ep: info.prev.key, line: current?.lineId } }" title="上一集 (Shift+P)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
              上一集
            </RouterLink>
            <RouterLink v-if="multiEp && info.next" class="btn primary pill" :to="{ query: { ep: info.next.key, line: current?.lineId } }" title="下一集 (Shift+N)">
              下一集<span class="hide-sm">&nbsp;{{ info.next.label }}</span>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
            </RouterLink>
          </div>
        </div>

        <!-- Row 2: 紧凑元信息（无广告统计徽章） -->
        <div class="meta-row">
          <span v-if="detail?.video.rating" class="rating mono">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg>
            <span class="sr-only">评分</span>{{ detail.video.rating.toFixed(1) }}
          </span>
          <span v-if="meta">{{ meta }}</span>
          <span v-if="!multiEp && !singleMovie && nextAirText" class="next-air-note">{{ nextAirText }}</span>
        </div>

        <!-- 手机端 4 等分（电影 3 等分）操作按钮行 -->
        <div v-if="detail && phone" class="mob-actions" :class="{ three: singleMovie }">
          <button v-if="!singleMovie" type="button" class="mob-act" :class="{ on: !!detail.follow }" :disabled="followBusy" @click="toggleFollow">
            {{ detail.follow ? '在追' : '追剧' }}
          </button>
          <button type="button" class="mob-act" :class="{ on: detail.favorite }" :disabled="followBusy" @click="toggleFavorite">
            {{ detail.favorite ? '已收藏' : '收藏' }}
          </button>
          <button type="button" class="mob-act" :class="{ on: mobileSheet === 'lines' }" @click="openPanel('lines')">
            <span v-if="current" class="hdot" :class="current.health" aria-hidden="true" />
            换源
          </button>
          <button type="button" class="mob-act" :class="{ on: mobileSheet === 'settings' }" @click="openPanel('settings')">
            设置
          </button>
        </div>

        <!-- Row 3: 折叠简介 + 可点击导演/主演检索标签 -->
        <div v-if="detail && (detail.video.description || directors.length || actors.length) && (!phone || descOpen)" class="synopsis-box">
          <div v-if="detail.video.description" class="synopsis-row">
            <p ref="descEl" class="desc" :class="{ open: descOpen || phone }">{{ detail.video.description }}</p>
            <button
              v-if="!phone && (descClamped || descOpen)"
              type="button"
              class="expand-btn"
              :aria-expanded="descOpen"
              @click="descOpen = !descOpen"
            >
              {{ descOpen ? '收起 ▴' : '展开 ▾' }}
            </button>
          </div>
          <div v-if="directors.length || actors.length" class="cast-row">
            <template v-if="directors.length">
              <span class="cast-lbl">导演</span>
              <RouterLink v-for="name in directors" :key="`d-${name}`" :to="{ name: 'search', query: { q: name } }" class="cast-chip">
                {{ name }}
              </RouterLink>
            </template>
            <template v-if="actors.length">
              <span class="cast-lbl" :class="{ gap: directors.length > 0 }">主演</span>
              <RouterLink v-for="name in actors" :key="`a-${name}`" :to="{ name: 'search', query: { q: name } }" class="cast-chip">
                {{ name }}
              </RouterLink>
            </template>
          </div>
        </div>
      </section>

      <!-- 移动端/平板单行横向选集带（仅多集剧集） -->
      <section v-if="multiEp && narrow && episodeLine" class="mob-ep-section" aria-label="选集">
        <div class="sec-head">
          <div class="sec-title-wrap">
            <h2>选集</h2>
            <span class="faint mono small">第 {{ curEpIdx >= 0 ? curEpIdx + 1 : 1 }} / {{ episodeLine.episodes.length }} 集</span>
          </div>
          <button type="button" class="sec-more" @click="openPanel('episodes')">
            全部 {{ episodeLine.episodes.length }} 集 ›
          </button>
        </div>
        <EpisodeGrid
          :key="episodeLine.id"
          variant="side"
          layout="strip"
          :episodes="episodeLine.episodes"
          :current="info.episode.key"
          :watched="curEpIdx > 0 ? curEpIdx : undefined"
          :progress="posPct"
          :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
        />
      </section>

      <!-- Row 4: 全宽 6/4/3 竖版海报墙（直接复用 PosterCard） -->
      <section v-if="similar.length" class="similar-wall" aria-labelledby="h-similar">
        <div class="sec-head">
          <h2 id="h-similar" class="title-serif">相似影片</h2>
        </div>
        <div class="poster-grid">
          <PosterCard v-for="s in similar.slice(0, 12)" :key="s.id" :video="s" />
        </div>
      </section>
    </main>

    <!-- 移动端底部半屏抽屉（手机竖屏仅覆盖 16:9 吸顶视频下方） -->
    <MobileBottomSheet
      v-if="info && narrow && !isFs"
      v-model:panel="mobileSheet"
      :below-video-top="belowVideoTop"
      :phone-mode="phone"
      :is-single-movie="singleMovie"
      :info="info"
      :detail="detail"
      :episode-line="episodeLine"
      :cur-ep-idx="curEpIdx"
      :pos-pct="posPct"
      :cand-idx="candIdx"
      :proxied="proxied"
      :failures="failures"
      :speed="speed"
      :speed-busy="speedBusy"
      :fastest="fastest"
      :preferred="preferred"
      :prefer-fast="prefs.preferFast"
      :skip="skip"
      :skip-enabled="prefs.skip"
      :ad-filter="prefs.adFilter"
      :auto-next="prefs.autoNext"
      :next-countdown-sec="NEXT_COUNTDOWN_SEC"
      :skip-busy="skipBusy"
      :ready="state === 'ready'"
      :pos="pos"
      :dur="dur"
      @update:prefer-fast="prefs.preferFast = $event"
      @update:skip-enabled="prefs.skip = $event"
      @update:auto-next="prefs.autoNext = $event"
      @pick="onManualPick"
      @speed-test="speedTest"
      @cancel-speed="cancelSpeed"
      @toggle-ad-filter="player.toggleAdFilter"
      @seek="player.seekTo"
      @save-prefs="savePrefs"
      @toast="showToast"
    />
  </div>
</template>

<style scoped>
.play-page { padding-bottom: 64px; }
.top { margin: 0 0 12px; }

/* 剧场区 */
.theater { background: #060709; border-bottom: 1px solid var(--line-soft); padding: 20px 0 22px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; align-items: stretch; }
.layout.side-collapsed { grid-template-columns: minmax(0, 1fr); }
/* 单集电影全宽铺满容器，左右与顶栏及下方海报墙齐平 */
.layout.single-stage { display: block; }
.stage { min-width: 0; display: flex; flex-direction: column; }

.player {
  position: relative;
  aspect-ratio: 16 / 9;
  background: #000;
  border-radius: var(--r-md);
  overflow: hidden;
  box-shadow: 0 20px 54px rgb(0 0 0 / 0.65), 0 0 0 1px rgb(var(--ink-rgb) / 0.08);
  user-select: none;
}
.player.web-fs { position: fixed; inset: 0; z-index: 200; width: 100vw; height: 100dvh; aspect-ratio: auto; border-radius: 0; box-shadow: none; }
.player:fullscreen { border-radius: 0; box-shadow: none; }
.player.hide-cursor { cursor: none; }
.player video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
.shutter { position: absolute; inset: 0; z-index: 5; background: rgb(255 255 255 / 0.55); pointer-events: none; animation: shutterFade 0.22s var(--ease) forwards; }
@keyframes shutterFade { to { opacity: 0; } }

/* 舞台层控栏浮层：z-index 高于 loading/failed，保证随时能换线 */
.stage-pop {
  position: absolute;
  right: 16px;
  bottom: 62px;
  z-index: 12;
  max-height: min(440px, calc(100% - 76px));
  display: flex;
}
.stage-back {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 11;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  border: 0;
  background: rgb(0 0 0 / 0.48);
  color: var(--text);
  display: grid;
  place-items: center;
  cursor: pointer;
}

/* 画面内情境式「跳过片头」胶囊 */
.skip-intro-pill {
  position: absolute;
  right: 20px;
  bottom: 72px;
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 14px;
  border-radius: 999px;
  background: rgb(20 23 28 / 0.88);
  backdrop-filter: blur(12px);
  border: 1px solid var(--accent-border);
  box-shadow: var(--shadow-md);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.skip-intro-pill.left-side { right: auto; left: 20px; }
.skip-intro-pill.above-stall { bottom: 124px; }
.skip-intro-pill:hover { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.skip-intro-pill .dim-t { opacity: 0.78; font-size: 12px; font-weight: 500; }
.skip-intro-pill kbd {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgb(255 255 255 / 0.14);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-2);
}
.skip-intro-pill:hover kbd { background: rgb(0 0 0 / 0.16); color: var(--accent-ink); }

/* 连续缓冲卡顿智能切源提示 */
.stall-toast {
  position: absolute;
  left: 20px;
  bottom: 72px;
  z-index: 7;
  max-width: min(460px, calc(100% - 40px));
  padding: 8px 10px 8px 14px;
  border-radius: var(--r-md);
  background: rgb(var(--bg-rgb) / 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid var(--accent-border);
  box-shadow: var(--shadow-md);
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--text);
}
.st-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--accent-text); }
.ok-t { color: var(--ok-text); }
.st-go {
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 0;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.st-x {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.st-x:hover { background: var(--surface-2); color: var(--text); }

.overlay { position: absolute; inset: 0; z-index: 8; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center; padding: 20px; }
.overlay.loading { gap: 10px; background: radial-gradient(circle at center, rgb(var(--bg-rgb) / 0.72), rgb(0 0 0 / 0.86)); }
.overlay.failed { background: rgb(var(--bg-rgb) / 0.92); text-align: left; justify-items: stretch; }
.spinner { width: 44px; height: 44px; margin-bottom: 4px; animation: spin 1.6s linear infinite; }
.spinner circle { fill: none; stroke-width: 3.5; }
.spinner .track { stroke: rgb(255 255 255 / 0.1); }
.spinner .arc { stroke: var(--accent-text); stroke-linecap: round; stroke-dasharray: 1 150; stroke-dashoffset: 0; animation: dash 1.4s ease-in-out infinite; }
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
.load-switch { margin-top: 4px; min-height: 36px; font-size: 13px; }

.fail-box { width: min(440px, 100%); display: flex; flex-direction: column; gap: 14px; }
.fail-box > strong { font-size: 20px; }
.fails { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.fails li { display: flex; gap: 12px; padding: 8px 12px; border-radius: 8px; background: rgb(255 255 255 / 0.05); }
.fails li span:first-child { flex: 0 0 auto; min-width: 96px; }
.fails li span:last-child { color: var(--bad-text); }
.fail-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }

.seek-pill {
  position: absolute;
  bottom: 68px;
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.86);
  border: 1px solid var(--accent-border);
  backdrop-filter: blur(10px);
  color: var(--text);
  font-size: 12.5px;
  pointer-events: none;
  box-shadow: var(--shadow-md);
}
.mini-spin {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex: none;
  border: 1.8px solid rgb(var(--accent-rgb) / 0.25);
  border-top-color: var(--accent-text);
  animation: spin 0.75s linear infinite;
}

.side-drawer { display: none; }
.side-drawer.open {
  display: block;
  position: absolute;
  z-index: 10;
  top: 62px;
  right: 16px;
  bottom: 76px;
  width: min(344px, calc(100% - 32px));
}

.toast {
  position: absolute;
  top: 16px;
  left: 20px;
  z-index: 9;
  margin: 0;
  padding: 7px 14px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.88);
  border: 1px solid var(--line);
  color: var(--text);
  font-size: 13px;
  pointer-events: none;
}
.toast.undo-toast {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  border-color: var(--line-strong);
}
.undo-btn {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent-text);
  font-size: 13px;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}
.player.web-fs .toast,
.player:fullscreen .toast { top: 56px; }

.notice { display: flex; align-items: center; gap: 8px; margin: 0; padding: 8px 12px; border-radius: 8px; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); font-size: 13px; }
.btn.pill { border-radius: 999px; min-height: 36px; padding: 0 15px; font-size: 13.5px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }
.btn.outline { background: transparent; }
.btn.outline.on { color: var(--accent-text); border-color: var(--accent-border); background: var(--accent-soft); }
.link-btn { min-height: 32px; padding: 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link-btn:hover { color: var(--text); }

/* 下方全宽影院单栏流 */
.below-full {
  padding-top: 22px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}
.info-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--line-soft);
}
.head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
}
.head-main {
  flex: 1 1 320px;
  min-width: 0;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.ttl {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-weight: 400;
}
.name { font-size: 26px; line-height: 1.15; font-weight: 700; letter-spacing: -0.015em; color: var(--text); }
.name:hover { color: var(--accent-text); }
.ep-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 23px;
  padding: 0 9px 1px;
  margin-top: 2px;
  border-radius: 6px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  font-size: 12px;
  line-height: 1;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.actions-desktop { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

.meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  font-size: 13px;
  color: var(--text-2);
}
.rating { display: inline-flex; align-items: center; gap: 4px; color: var(--accent-text); font-weight: 600; }
.next-air-note {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12px;
}
.hdot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }

/* 折叠简介与可点击演职员标签 */
.synopsis-box { display: flex; flex-direction: column; gap: 8px; margin-top: 2px; }
.synopsis-row { display: flex; align-items: flex-start; gap: 12px; max-width: 960px; }
.desc {
  margin: 0;
  color: var(--text-2);
  font-size: 13.5px;
  line-height: 1.65;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.desc.open { display: block; -webkit-line-clamp: unset; }
.expand-btn {
  flex: none;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent-text);
  font-size: 13px;
  cursor: pointer;
  margin-top: 2px;
}
.cast-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.cast-lbl { font-size: 12.5px; color: var(--text-3); margin-right: 2px; }
.cast-lbl.gap { margin-left: 10px; }
.cast-chip {
  padding: 2px 9px;
  border-radius: var(--r-xs);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  font-size: 12.5px;
  color: var(--text-2);
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.cast-chip:hover { border-color: var(--accent-border); color: var(--text); }

/* 移动端紧凑按钮与单行横向选集带 */
.mob-desc-toggle {
  flex: none;
  border: 0;
  background: none;
  color: var(--text-2);
  font-size: 13px;
  padding: 4px 0;
  cursor: pointer;
}
.mob-actions {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-top: 4px;
}
.mob-actions.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.mob-act {
  min-height: 40px;
  border-radius: var(--r-sm);
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
}
.mob-act.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }

.mob-ep-section,
.similar-wall { display: flex; flex-direction: column; gap: 12px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.sec-head h2 { margin: 0; font-size: 19px; color: var(--text); }
.sec-title-wrap { display: flex; align-items: baseline; gap: 8px; }
.sec-more { border: 0; background: none; color: var(--text-2); font-size: 13px; cursor: pointer; padding: 4px 0; }
.sec-more:hover { color: var(--accent-text); }

/* 全宽 6 / 4 / 3 竖版海报网格（与全站 styles.css 统一） */
.poster-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 18px 16px;
}
@media (max-width: 1080px) {
  .poster-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .theater {
    position: sticky;
    top: 0;
    z-index: 25;
    padding: 0;
    border-bottom: 0;
  }
  .theater > .container { padding: 0; }
  .player { border-radius: 0; box-shadow: none; }
  .below-full { padding-top: 14px; gap: 18px; }
  .info-block { padding-bottom: 14px; }
  .name { font-size: 20px; }
  .hide-sm { display: none; }
  .poster-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 10px; }
  .skip-intro-pill { bottom: 48px; right: 10px; height: 32px; padding: 0 11px; font-size: 12px; }
  .stall-toast { left: 10px; bottom: 48px; font-size: 11.5px; }
}
</style>
