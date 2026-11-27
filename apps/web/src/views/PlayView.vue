<script setup lang="ts">
import { preferFastest, speedKey, type PlayInfo, type VideoCard, type VideoDetail } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, toRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import NextEpisodeCard from '../components/play/NextEpisodeCard.vue';
import PlaySidebar from '../components/play/PlaySidebar.vue';
import SkipTimelinePanel from '../components/play/SkipTimelinePanel.vue';
import PlayerControls from '../components/PlayerControls.vue';
import { useHlsPlayer } from '../composables/useHlsPlayer.ts';
import { useLineSpeed } from '../composables/useLineSpeed.ts';
import { fmtClock } from '../lib/clock.ts';
import { loadSpeeds, syncIfDue, within } from '../lib/linePrefs.ts';

/** 同步测速记录最多等这么久，慢了就先用本机的记录起播 */
const SYNC_WAIT_MS = 1_500;
const PREFS_KEY = 'vh.player';
const NEXT_COUNTDOWN_SEC = 5;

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

const route = useRoute();
const router = useRouter();
const info = ref<PlayInfo | null>(null);
const detail = ref<VideoDetail | null>(null);
const error = ref('');
const prefs = reactive(loadPrefs());
const toast = ref('');
const skipBusy = ref(false);
const sideTab = ref<'eps' | 'lines'>('eps');
const similar = ref<VideoCard[]>([]);
const descOpen = ref(false);
const followBusy = ref(false);
const countdown = ref<number | null>(null);
const countdownFromOutro = ref(false);
let countdownTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let loadSeq = 0;

watch(prefs, (p) => localStorage.setItem(PREFS_KEY, JSON.stringify(p)));

function showToast(text: string) {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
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

const player = useHlsPlayer({
  info,
  error,
  adFilter: toRef(prefs, 'adFilter'),
  skipEnabled: toRef(prefs, 'skip'),
  autoNext: toRef(prefs, 'autoNext'),
  showToast,
  onCancelCountdown: cancelCountdown,
  onStartCountdown: startCountdown,
  onPrev: goPrev,
  onNext: goNext,
});

const {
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
} = player;

const candidates = computed(() => info.value?.candidates ?? []);
const currentLineId = computed(() => current.value?.lineId);
const { speed, speedBusy, preferred, syncSpeedsOn, fastest, speedTest, cancelSpeed, resetSpeed, toggleSpeedSync, forgetSpeeds } = useLineSpeed({
  candidates,
  currentLineId,
  usesProxy,
  showToast,
});

const videoId = computed(() => Number(route.params.id));
const episodeLine = computed(() => {
  const d = detail.value;
  if (!d) return null;
  return d.lines.find((l) => l.id === current.value?.lineId) ?? d.lines.reduce((a, b) => (b.episodes.length > a.episodes.length ? b : a), d.lines[0]!);
});
const skip = computed(() => info.value?.skip ?? { introSec: null, outroSec: null });
/** 当前集在选集线路里的位置；它前面的集算看过（和追剧页的算法一致） */
const curEpIdx = computed(() => episodeLine.value?.episodes.findIndex((e) => e.key === info.value?.episode.key) ?? -1);
const meta = computed(() => {
  const v = detail.value?.video;
  if (!v) return '';
  const status = !v.isFinished && v.latestEp && v.latestEp > 1 ? `更新至 ${v.latestEp} 集` : v.isFinished && v.totalEps && v.totalEps > 1 ? `全 ${v.totalEps} 集` : v.remarks;
  return [v.year, v.area, v.genres?.split(/[,，/]/).slice(0, 2).join(' / '), status].filter(Boolean).join(' · ');
});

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
    // 刚标记的位置就是当前位置，不要立刻触发自动跳转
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

watch(
  () => [route.params.id, route.query.ep, route.query.line],
  (_n, old) => {
    if (old) player.save();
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
});

onBeforeRouteLeave(() => {
  player.save();
});

onBeforeUnmount(() => {
  narrowMq.removeEventListener('change', onNarrow);
  clearTimeout(toastTimer);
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
              @pointermove="player.bumpControls"
              @pointerleave="player.onPlayerLeave"
              @click="player.onPlayerClick"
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
                @interact="player.bumpControls"
              />
              <div v-if="state === 'loading'" class="overlay loading" aria-live="polite" @click.stop @dblclick.stop>
                <svg class="spinner" viewBox="0 0 50 50" aria-hidden="true">
                  <circle class="track" cx="25" cy="25" r="20" />
                  <circle class="arc" cx="25" cy="25" r="20" />
                </svg>
                <template v-if="current">
                  <span class="ltext">正在连接 <strong>{{ current.label }}</strong></span>
                  <span class="pills">
                    <span v-if="info && info.candidates.length > 1">线路 {{ candIdx + 1 }} / {{ info.candidates.length }}</span>
                    <span v-if="proxied">去广告代理</span>
                    <span v-if="resumeFrom > 1">将从 {{ fmtClock(resumeFrom) }} 续播</span>
                  </span>
                  <span v-if="info && info.candidates.length > 1" class="lsub">连不上会自动换下一条线路</span>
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
                    <button type="button" class="link-btn" @click="sideTab = 'lines'">看线路详情</button>
                  </div>
                </div>
              </div>
              <NextEpisodeCard
                v-if="countdown !== null && info?.next"
                :next-label="info.next.label"
                :countdown="countdown"
                :total-sec="NEXT_COUNTDOWN_SEC"
                :from-outro="countdownFromOutro"
                @play-now="playNextNow"
                @cancel="cancelCountdown"
              />
              <p v-if="seekPending && seekingTo !== null && state === 'ready'" class="seek-pill mono" role="status" aria-live="polite">
                <i class="mini-spin" aria-hidden="true" />
                正在定位 {{ fmtClock(seekingTo) }}…
              </p>
              <p v-if="toast" class="toast" role="status">{{ toast }}</p>
            </div>
          </div>

          <PlaySidebar
            v-if="info"
            v-model:tab="sideTab"
            v-model:prefer-fast="prefs.preferFast"
            :narrow="narrow"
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
            :sync-speeds-on="syncSpeedsOn"
            :follow-busy="followBusy"
            @pick="player.pick"
            @toggle-follow="toggleFollow"
            @speed-test="speedTest"
            @cancel-speed="cancelSpeed"
            @toggle-speed-sync="toggleSpeedSync"
            @forget-speeds="forgetSpeeds"
          />
        </div>
      </div>
    </section>

    <div v-if="info" class="container below">
      <div class="below-main">
        <p v-if="switchedNotice" class="notice" role="status">
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h13l-3-3M20 17H7l3 3" /></svg>
          {{ switchedNotice }}
        </p>

        <div class="head">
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

        <SkipTimelinePanel
          v-model:skip-enabled="prefs.skip"
          v-model:scrub-sec="scrubSec"
          :skip="skip"
          :skip-busy="skipBusy"
          :ready="state === 'ready'"
          :pos="pos"
          :dur="dur"
          :display-pos="displayPos"
          :seeking-to="seekingTo"
          :seek-pending="seekPending"
          @seek="player.seekTo"
          @save-prefs="savePrefs"
          @toast="showToast"
        />

        <section class="card panel opts" aria-label="播放设置">
          <label class="opt">
            <span class="opt-text"><span>去广告</span><span class="faint small">在服务端去掉 m3u8 里插播的广告分片</span></span>
            <input type="checkbox" role="switch" class="switch" :checked="prefs.adFilter" @change="player.toggleAdFilter" />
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

/* 剧场区：播放器 + 选集 / 线路 */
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
.player.web-fs { position: fixed; inset: 0; z-index: 200; width: 100vw; height: 100dvh; aspect-ratio: auto; border-radius: 0; box-shadow: none; }
.player:fullscreen { border-radius: 0; box-shadow: none; }
.player.hide-cursor { cursor: none; }
.player video { width: 100%; height: 100%; display: block; background: #000; object-fit: contain; }
.shutter { position: absolute; inset: 0; z-index: 5; background: rgb(255 255 255 / 0.55); pointer-events: none; animation: shutterFade 0.22s var(--ease) forwards; }
@keyframes shutterFade { to { opacity: 0; } }
.overlay { position: absolute; inset: 0; z-index: 8; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center; padding: 20px; }
.overlay.loading { gap: 10px; background: radial-gradient(circle at center, rgb(14 13 12 / 0.7), rgb(0 0 0 / 0.85)); }
.overlay.failed { background: rgb(8 7 7 / 0.9); text-align: left; justify-items: stretch; }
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

.notice { display: flex; align-items: center; gap: 8px; margin: 0; padding: 8px 12px; border-radius: 8px; background: #2a2414; color: var(--warn); font-size: 13px; }
.btn.pill { border-radius: 999px; min-height: 44px; padding: 0 18px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }
.btn.outline { background: transparent; min-height: 40px; font-size: 14px; }
.btn.outline.on { color: var(--accent); border-color: rgb(243 167 60 / 0.5); }
.link-btn { min-height: 32px; padding: 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link-btn:hover { color: var(--text); }

/* 下方：标题、操作、设置、简介、相似 */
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

.below { display: flex; flex-wrap: wrap; gap: 32px; align-items: flex-start; padding-top: 24px; }
.below-main { flex: 999 1 640px; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
.below-main > .head + .actions { margin-top: -6px; }
.side-narrow { display: contents; }
.panel { padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; border-radius: var(--r-lg); }
.about h2, .similar h2 { margin: 0; font-size: 17px; font-weight: 600; }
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
}
@media (max-width: 640px) {
  .theater { padding-top: 0; padding-bottom: 0; border-bottom: 0; }
  .theater > .container { padding: 0; }
  .player { border-radius: 0; }
  .name { font-size: 22px; }
  .hide-sm { display: none; }
  .nav-eps { width: 100%; }
  .nav-eps .btn { flex: 1; }
}
</style>
