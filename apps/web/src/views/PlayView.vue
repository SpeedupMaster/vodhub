<script setup lang="ts">
import { type PlayInfo, preferFastest, speedKey, type VideoCard, type VideoDetail } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import EpisodeGrid from '../components/EpisodeGrid.vue';
import PlayerControls from '../components/PlayerControls.vue';
import PosterCard from '../components/PosterCard.vue';
import LinePopover from '../components/play/LinePopover.vue';
import MobileBottomSheet from '../components/play/MobileBottomSheet.vue';
import NextEpisodeCard from '../components/play/NextEpisodeCard.vue';
import PlaySidebar from '../components/play/PlaySidebar.vue';
import PlayStageOverlays from '../components/play/PlayStageOverlays.vue';
import PlayVideoInfo from '../components/play/PlayVideoInfo.vue';
import SettingsPopover from '../components/play/SettingsPopover.vue';
import { useHlsPlayer } from '../composables/useHlsPlayer.ts';
import { useLineSpeed } from '../composables/useLineSpeed.ts';
import { useMediaQuery } from '../composables/useMediaQuery.ts';
import { useToast } from '../composables/useToast.ts';
import { loadSpeeds } from '../lib/linePrefs.ts';
import {
  clearMediaSession,
  setMediaSessionPlaybackState,
  setMediaSessionPosition,
  updateMediaSession,
} from '../lib/mediaSession.ts';
import {
  evaluateSlowSample,
  type FasterCandidate,
  hasMultipleEpisodes,
  isSingleMovie,
  pickFasterCandidate,
} from '../lib/playMode.ts';
import { speedText } from '../lib/speedtest.ts';
import { storageGet, storageSet } from '../lib/storage.ts';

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
    return { ...base, ...JSON.parse(storageGet(PREFS_KEY) ?? '{}') };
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
const { message: toast, show: showToast } = useToast(3500);
const introUndoSec = ref<number | null>(null);
const stallFaster = ref<FasterCandidate | null>(null);
const skipBusy = ref(false);
const similar = ref<VideoCard[]>([]);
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
let introUndoTimer: ReturnType<typeof setTimeout> | undefined;
let playerResizeObs: ResizeObserver | null = null;
let loadSeq = 0;

watch(prefs, (p) => storageSet(PREFS_KEY, JSON.stringify(p)));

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
const narrow = useMediaQuery('(max-width: 960px)');
const phone = useMediaQuery('(max-width: 640px)');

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
  showSwitchedNotice,
  dismissSwitchedNotice,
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
const { speed, speedBusy, preferred, fastest, speedTest, probeBackups, cancelProbe, cancelSpeed, resetSpeed } =
  useLineSpeed({
    candidates,
    currentLineId,
    usesProxy,
    showToast,
  });

const manualLinePicked = ref(false);
const autoProbed = ref(false);
const speedTick = ref(0);
let slowStreak = 0;
let lastLiveBps = 0;

const videoId = computed(() => Number(route.params.id));
const episodeLine = computed(() => {
  const d = detail.value;
  if (!d) return null;
  return (
    d.lines.find((l) => l.id === current.value?.lineId) ??
    d.lines.reduce((a, b) => (b.episodes.length > a.episodes.length ? b : a), d.lines[0]!)
  );
});
const episodeCount = computed(() => episodeLine.value?.episodes.length ?? 0);
const singleMovie = computed(() => isSingleMovie(episodeCount.value, detail.value?.video, info.value?.episode.label));
const multiEp = computed(() => hasMultipleEpisodes(episodeCount.value));
watch(singleMovie, (isMovie) => (skipAllowed.value = !isMovie), { immediate: true });
watch(candIdx, () => (stallFaster.value = null));

const skip = computed(() => info.value?.skip ?? { introSec: null, outroSec: null });
const curEpIdx = computed(() => episodeLine.value?.episodes.findIndex((e) => e.key === info.value?.episode.key) ?? -1);

const currentSpeedBadge = computed(() => {
  void speedTick.value;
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
  if (!best || seq !== loadSeq || manualLinePicked.value || candIdx.value !== startIdx || state.value !== 'ready')
    return;
  const prevLabel = current.value?.label ?? '当前线路';
  const prevSpeed = currentBps > 0 ? `（${speedText(currentBps)}）` : '';
  stallFaster.value = null;
  player.pick(best.index);
  preferred.value = best.candidate.lineId;
  const msg = `${prevLabel}较慢${prevSpeed}，已自动切换至 ${best.candidate.label}（${speedText(best.bytesPerSec)}）`;
  showSwitchedNotice(msg);
  showToast(msg);
}

function onFragSpeedSample(bps: number) {
  speedTick.value++;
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
  if (detail.value?.video.id !== videoId.value) {
    similar.value = [];
    const id = videoId.value;
    void api
      .similar(id)
      .then((r) => {
        if (id === videoId.value) similar.value = r;
      })
      .catch(() => undefined);
  }
  error.value = '';
  const ep = typeof route.query.ep === 'string' ? route.query.ep : undefined;
  const rawLine = typeof route.query.line === 'string' ? Number(route.query.line) : NaN;
  const line = Number.isInteger(rawLine) && rawLine > 0 ? rawLine : undefined;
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
  if (target?.closest('.stage-pop, .pc-line-pill, .load-switch, .fail-actions .link-btn, [aria-label="播放设置"]'))
    return;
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

watch(
  () => [
    info.value?.video.title,
    info.value?.episode.label,
    detail.value?.video.poster,
    Boolean(info.value?.prev),
    Boolean(info.value?.next),
    singleMovie.value,
  ],
  () => {
    const i = info.value;
    if (!i) return;
    updateMediaSession(
      {
        title: i.video.title,
        episodeLabel: singleMovie.value ? '' : i.episode.label,
        poster: detail.value?.video.poster ?? null,
        hasPrev: Boolean(i.prev),
        hasNext: Boolean(i.next),
      },
      {
        onPlay: () => {
          void videoEl.value?.play().catch(() => {});
        },
        onPause: () => {
          videoEl.value?.pause();
        },
        onSeekBy: (delta) => {
          player.seekTo(pos.value + delta);
        },
        onSeekTo: (t) => {
          player.seekTo(t);
        },
        onPrev: i.prev ? goPrev : undefined,
        onNext: i.next ? goNext : undefined,
      },
    );
  },
);

watch(playing, (isPlaying) => {
  if (info.value) setMediaSessionPlaybackState(isPlaying);
});

watch(
  () => [Math.floor(pos.value), Math.floor(dur.value), rate.value] as const,
  ([p, d, r]) => {
    if (info.value && d > 0) setMediaSessionPosition(p, d, r);
  },
);

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown);
  void load();
});

onBeforeRouteLeave(() => {
  player.save();
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown);
  playerResizeObs?.disconnect();
  clearTimeout(introUndoTimer);
  cancelCountdown();
  clearMediaSession();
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

              <div id="side-drawer" class="side-drawer" :class="{ open: isFs && drawerOpen && multiEp }" @click.stop @dblclick.stop @pointermove.stop />

              <PlayStageOverlays
                :info="info"
                :state="state"
                :current="current"
                :cand-idx="candIdx"
                :resume-from="resumeFrom"
                :failures="failures"
                :can-drop-ad-filter="canDropAdFilter"
                :show-skip-pill="showSkipPill"
                :intro-sec="skip.introSec"
                :avoid-right="!!desktopPop || (isFs && drawerOpen && multiEp)"
                :stall-faster="stallFaster"
                :phone="phone"
                :is-fs="isFs"
                :seek-pending="seekPending"
                :seeking-to="seekingTo"
                :intro-undo-sec="introUndoSec"
                :toast="toast"
                @skip-intro="player.skipIntroNow"
                @switch-stall-faster="switchToStallFaster"
                @dismiss-stall-faster="stallFaster = null"
                @go-back="goBack"
                @open-lines="openPanel('lines')"
                @retry="player.retry"
                @retry-without-ads="player.retryWithoutAds"
                @undo-intro-skip="onUndoIntroSkip"
              />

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
      <div v-if="switchedNotice" class="notice" role="status">
        <svg class="notice-ico" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>
        <span class="notice-text">{{ switchedNotice }}</span>
        <button type="button" class="notice-close" aria-label="关闭提示" title="关闭提示" @click="dismissSwitchedNotice">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
        </button>
      </div>

      <PlayVideoInfo
        :info="info"
        :detail="detail"
        :current="current"
        :phone="phone"
        :single-movie="singleMovie"
        :multi-ep="multiEp"
        :follow-busy="followBusy"
        :mobile-sheet="mobileSheet"
        @toggle-follow="toggleFollow"
        @toggle-favorite="toggleFavorite"
        @copy-share-link="copyShareLink"
        @open-panel="openPanel"
      />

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
.play-page { padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px)); }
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

.notice { display: flex; align-items: center; gap: 8px; margin: 0; padding: 6px 8px 6px 12px; border-radius: 8px; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); font-size: 13px; }
.notice-ico { flex: none; }
.notice-text { flex: 1; min-width: 0; }
.notice-close {
  flex: none;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: currentColor;
  opacity: 0.72;
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: background-color var(--t-fast) var(--ease), opacity var(--t-fast) var(--ease);
}
.notice-close:hover { background: rgb(var(--accent-rgb) / 0.16); opacity: 1; }
.notice-close:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 1px; opacity: 1; }

/* 下方全宽影院单栏流 */
.below-full {
  padding-top: 22px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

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
    padding: env(safe-area-inset-top, 0px) 0 0;
    border-bottom: 0;
  }
  .theater > .container { padding: 0; }
  .player { border-radius: 0; box-shadow: none; }
  .below-full { padding-top: 14px; gap: 18px; }
  .poster-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 10px; }
}
</style>
