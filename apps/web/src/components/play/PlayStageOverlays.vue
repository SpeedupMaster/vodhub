<script setup lang="ts">
import type { PlayCandidate, PlayInfo } from '@vodhub/shared';
import type { LineFailure } from '../../composables/useHlsPlayer.ts';
import { fmtClock } from '../../lib/clock.ts';
import type { FasterCandidate } from '../../lib/playMode.ts';
import { speedText } from '../../lib/speedtest.ts';

defineProps<{
  info: PlayInfo | null;
  state: 'idle' | 'loading' | 'ready' | 'failed';
  current: PlayCandidate | undefined;
  candIdx: number;
  resumeFrom: number;
  failures: LineFailure[];
  canDropAdFilter: boolean;
  showSkipPill: boolean;
  introSec: number | null;
  avoidRight: boolean;
  stallFaster: FasterCandidate | null;
  phone: boolean;
  isFs: boolean;
  seekPending: boolean;
  seekingTo: number | null;
  introUndoSec: number | null;
  toast: string;
}>();

const emit = defineEmits<{
  skipIntro: [];
  switchStallFaster: [];
  dismissStallFaster: [];
  goBack: [];
  openLines: [];
  retry: [];
  retryWithoutAds: [];
  undoIntroSkip: [];
}>();
</script>

<template>
  <!-- 画面内情境式「跳过片头」胶囊 -->
  <button
    v-if="showSkipPill && introSec"
    type="button"
    class="skip-intro-pill"
    :class="{
      'left-side': avoidRight,
      'above-stall': !!stallFaster && avoidRight,
    }"
    @click.stop="emit('skipIntro')"
  >
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M5 6.3a1 1 0 0 1 1.54-.84l8.6 5.7a1 1 0 0 1 0 1.68l-8.6 5.7A1 1 0 0 1 5 17.7V6.3Z" />
      <rect x="17.6" y="5" width="2.4" height="14" rx="1.2" />
    </svg>
    <span>跳过片头</span>
    <span class="mono dim-t">→ {{ fmtClock(introSec) }}</span>
    <kbd class="hide-sm">I</kbd>
  </button>

  <!-- 连续缓冲卡顿智能切源提示 -->
  <div v-if="stallFaster && state === 'ready'" class="stall-toast" role="status" @click.stop @dblclick.stop>
    <span class="st-dot" aria-hidden="true" />
    <span>当前线路偶发缓冲 · 检测到 <b>{{ stallFaster.candidate.label }}</b> <span class="mono ok-t">{{ speedText(stallFaster.bytesPerSec) }}</span> 更快</span>
    <button type="button" class="st-go" @click="emit('switchStallFaster')">一键切换</button>
    <button type="button" class="st-x" aria-label="忽略" @click="emit('dismissStallFaster')">×</button>
  </div>

  <!-- 手机竖屏在 loading/failed 态隐藏全局顶栏时，始终保留播放器左上角返回键 -->
  <button
    v-if="phone && !isFs && (state === 'loading' || state === 'failed')"
    type="button"
    class="stage-back"
    aria-label="返回"
    @click.stop="emit('goBack')"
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
        @click="emit('openLines')"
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
        <button type="button" class="btn primary pill" @click="emit('retry')">全部重试</button>
        <button v-if="canDropAdFilter" type="button" class="btn pill glass" @click="emit('retryWithoutAds')">关掉去广告再试</button>
        <button type="button" class="link-btn" @click="emit('openLines')">看线路详情</button>
      </div>
    </div>
  </div>

  <p v-if="seekPending && seekingTo !== null && state === 'ready'" class="seek-pill mono" role="status" aria-live="polite">
    <i class="mini-spin" aria-hidden="true" />
    正在定位 {{ fmtClock(seekingTo) }}…
  </p>

  <!-- 自动跳过片头防误跳撤回提示 -->
  <div v-if="introUndoSec !== null" class="toast undo-toast" :class="{ 'fs-top': isFs }" role="status" @click.stop @dblclick.stop>
    <span>已跳过片头 {{ fmtClock(introUndoSec) }}</span>
    <button type="button" class="undo-btn" @click="emit('undoIntroSkip')">回到片头</button>
  </div>
  <p v-else-if="toast" class="toast" :class="{ 'fs-top': isFs }" role="status">{{ toast }}</p>
</template>

<style scoped>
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
.toast.fs-top { top: 56px; }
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

.btn.pill { border-radius: 999px; min-height: 36px; padding: 0 15px; font-size: 13.5px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }
.link-btn { min-height: 32px; padding: 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link-btn:hover { color: var(--text); }

@media (max-width: 640px) {
  .hide-sm { display: none; }
  .skip-intro-pill { bottom: 48px; right: 10px; height: 32px; padding: 0 11px; font-size: 12px; }
  .stall-toast { left: 10px; bottom: 48px; font-size: 11.5px; }
}
</style>
