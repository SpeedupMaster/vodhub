<script setup lang="ts">
import type { HealthStatus } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { fmtClock } from '../lib/clock.ts';

const props = defineProps<{
  visible: boolean;
  playing: boolean;
  buffering: boolean;
  pos: number;
  dur: number;
  buffered: { start: number; end: number }[];
  introSec: number | null;
  outroSec: number | null;
  volume: number;
  muted: boolean;
  rate: number;
  hasPrev: boolean;
  hasNext: boolean;
  prevLabel?: string;
  nextLabel?: string;
  title?: string;
  epLabel?: string;
  webFullscreen: boolean;
  fullscreen: boolean;
  pipSupported: boolean;
  pipActive: boolean;
  /** 显示“选集”按钮（多集剧集在桌面或全屏下可用） */
  sideBtn?: boolean;
  sideOpen?: boolean;
  /** 当前线路信息（控栏一级入口） */
  lineLabel?: string;
  lineHealth?: HealthStatus;
  lineSpeed?: string;
  lineOpen?: boolean;
  settingsOpen?: boolean;
  /** 手机竖屏非全屏时，播放器顶栏展示返回、线路与设置入口 */
  phoneTopBar?: boolean;
}>();

const emit = defineEmits<{
  togglePlay: [];
  seek: [sec: number];
  prev: [];
  next: [];
  setVolume: [vol: number];
  toggleMute: [];
  setRate: [rate: number];
  screenshot: [];
  togglePip: [];
  toggleWebFullscreen: [];
  toggleFullscreen: [];
  interact: [];
  toggleSide: [];
  toggleLines: [];
  toggleSettings: [];
  back: [];
}>();

const RATES = [2, 1.5, 1.25, 1, 0.75, 0.5] as const;

const scrubSec = ref<number | null>(null);
const hover = ref<{ pct: number; sec: number } | null>(null);
const rateOpen = ref(false);
const rateWrap = ref<HTMLElement | null>(null);
let scrubPtr: number | null = null;

const activePos = computed(() => scrubSec.value ?? props.pos);
const pct = computed(() => (props.dur > 0 ? Math.max(0, Math.min(1, activePos.value / props.dur)) : 0));
const showEpisodeBtns = computed(() => props.hasPrev || props.hasNext);
const volPct = computed(() => (props.muted ? 0 : Math.round(props.volume * 100)));
const isFs = computed(() => props.webFullscreen || props.fullscreen);

function secAt(el: HTMLElement, clientX: number) {
  const r = el.getBoundingClientRect();
  const p = r.width > 0 ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
  return { pct: p, sec: p * props.dur };
}

function onBarDown(e: PointerEvent) {
  if (!props.dur || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  scrubPtr = e.pointerId;
  const { pct: p, sec } = secAt(el, e.clientX);
  scrubSec.value = sec;
  hover.value = { pct: p, sec };
  emit('interact');
}

function onBarMove(e: PointerEvent) {
  if (!props.dur) return;
  const { pct: p, sec } = secAt(e.currentTarget as HTMLElement, e.clientX);
  hover.value = { pct: p, sec };
  if (scrubPtr === e.pointerId) scrubSec.value = sec;
}

function onBarUp(e: PointerEvent) {
  if (scrubPtr !== e.pointerId) return;
  const el = e.currentTarget as HTMLElement;
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  scrubPtr = null;
  const { sec } = secAt(el, e.clientX);
  scrubSec.value = null;
  emit('seek', sec);
}

function onBarCancel(e: PointerEvent) {
  if (scrubPtr !== e.pointerId) return;
  scrubPtr = null;
  scrubSec.value = null;
}

function onBarLeave() {
  if (scrubPtr === null) hover.value = null;
}

function onVolumeInput(e: Event) {
  const val = Number((e.target as HTMLInputElement).value);
  emit('setVolume', val);
  emit('interact');
}

function pickRate(r: number) {
  emit('setRate', r);
  rateOpen.value = false;
  emit('interact');
}

function onDocClick(e: MouseEvent) {
  if (rateOpen.value && rateWrap.value && !rateWrap.value.contains(e.target as Node)) {
    rateOpen.value = false;
  }
}

onMounted(() => document.addEventListener('pointerdown', onDocClick));
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocClick));
</script>

<template>
  <div class="pc-root" :class="{ show: visible || !playing || scrubSec !== null || rateOpen || lineOpen || settingsOpen }">
    <!-- 顶部栏：全屏时展示标题/当前源；手机竖屏非全屏时展示返回/线路/设置 -->
    <div v-if="(isFs && title) || phoneTopBar" class="pc-top" :class="{ interactive: phoneTopBar }" @click.stop @dblclick.stop>
      <div class="pc-top-left">
        <button v-if="phoneTopBar" type="button" class="pc-top-ico" aria-label="返回" @click="emit('back')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <div v-if="isFs && title" class="pc-top-title">
          <span class="pc-t-name">{{ title }}</span>
          <span v-if="epLabel" class="pc-t-ep">{{ epLabel }}</span>
        </div>
      </div>

      <div class="pc-top-right">
        <template v-if="phoneTopBar && !isFs">
          <button v-if="lineLabel" type="button" class="pc-top-pill" :class="{ on: lineOpen }" @click="emit('toggleLines')">
            <span class="pc-hdot" :class="lineHealth ?? 'unknown'" aria-hidden="true" />
            <span class="pc-pill-lbl">{{ lineLabel }}</span>
          </button>
          <button type="button" class="pc-top-ico" :class="{ on: settingsOpen }" aria-label="播放设置" @click="emit('toggleSettings')">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1z" />
            </svg>
          </button>
        </template>
        <template v-else-if="isFs">
          <span v-if="lineLabel" class="pc-fs-pill">
            <span class="pc-hdot" :class="lineHealth ?? 'unknown'" aria-hidden="true" />
            <span>{{ lineLabel }}</span>
            <span v-if="lineSpeed" class="mono muted">{{ lineSpeed }}</span>
          </span>
          <span v-if="webFullscreen && !fullscreen" class="pc-top-hint">按 Esc 退出网页全屏</span>
        </template>
      </div>
    </div>

    <!-- 中央缓冲圈 -->
    <div v-if="buffering" class="pc-center-spin" aria-hidden="true">
      <svg class="pc-spinner" viewBox="0 0 50 50">
        <circle class="t" cx="25" cy="25" r="20" />
        <circle class="a" cx="25" cy="25" r="20" />
      </svg>
    </div>

    <!-- 底部控制栏 -->
    <div class="pc-dock" @click.stop @dblclick.stop @pointermove="emit('interact')">
      <!-- 进度条 -->
      <div
        class="pc-bar"
        :class="{ dragging: scrubSec !== null }"
        role="slider"
        aria-label="播放进度"
        :aria-valuemin="0"
        :aria-valuemax="Math.floor(dur)"
        :aria-valuenow="Math.floor(activePos)"
        @pointerdown="onBarDown"
        @pointermove="onBarMove"
        @pointerup="onBarUp"
        @pointercancel="onBarCancel"
        @pointerleave="onBarLeave"
      >
        <div v-if="hover && dur" class="pc-tip mono" :style="{ left: `${Math.max(4, Math.min(96, hover.pct * 100))}%` }">
          {{ fmtClock(hover.sec) }}
        </div>
        <div class="pc-track">
          <i
            v-for="(b, idx) in buffered"
            :key="idx"
            class="pc-buf"
            :style="{
              left: dur ? `${(b.start / dur) * 100}%` : '0',
              width: dur ? `${Math.max(0, ((b.end - b.start) / dur) * 100)}%` : '0',
            }"
          />
          <i v-if="introSec && dur" class="pc-seg intro" :style="{ left: '0', width: `${Math.min(100, (introSec / dur) * 100)}%` }" />
          <i v-if="outroSec && dur" class="pc-seg outro" :style="{ right: '0', width: `${Math.min(100, (outroSec / dur) * 100)}%` }" />
          <i class="pc-fill" :style="{ width: `${pct * 100}%` }" />
          <i class="pc-thumb" :style="{ left: `${pct * 100}%` }" />
        </div>
      </div>

      <!-- 按钮行 -->
      <div class="pc-row">
        <div class="pc-group">
          <button
            v-if="showEpisodeBtns"
            type="button"
            class="pc-btn"
            :disabled="!hasPrev"
            :title="hasPrev ? `上一集${prevLabel ? ` · ${prevLabel}` : ''} (Shift+P)` : '已是第一集'"
            aria-label="上一集"
            @click="emit('prev')"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="4" y="5" width="2.4" height="14" rx="1.2" />
              <path d="M19 6.3a1 1 0 0 0-1.54-.84l-8.6 5.7a1 1 0 0 0 0 1.68l8.6 5.7A1 1 0 0 0 19 17.7V6.3Z" />
            </svg>
          </button>

          <button
            type="button"
            class="pc-btn pc-play"
            :title="playing ? '暂停 (Space / K)' : '播放 (Space / K)'"
            :aria-label="playing ? '暂停' : '播放'"
            @click="emit('togglePlay')"
          >
            <svg v-if="playing" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="6" y="4.5" width="4.2" height="15" rx="1.4" />
              <rect x="13.8" y="4.5" width="4.2" height="15" rx="1.4" />
            </svg>
            <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7.5 5.4a1.1 1.1 0 0 1 1.68-.93l10.6 6.6a1.1 1.1 0 0 1 0 1.86l-10.6 6.6A1.1 1.1 0 0 1 7.5 18.6V5.4Z" />
            </svg>
          </button>

          <button
            v-if="showEpisodeBtns"
            type="button"
            class="pc-btn"
            :disabled="!hasNext"
            :title="hasNext ? `下一集${nextLabel ? ` · ${nextLabel}` : ''} (Shift+N)` : '已是最后一集'"
            aria-label="下一集"
            @click="emit('next')"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M5 6.3a1 1 0 0 1 1.54-.84l8.6 5.7a1 1 0 0 1 0 1.68l-8.6 5.7A1 1 0 0 1 5 17.7V6.3Z" />
              <rect x="17.6" y="5" width="2.4" height="14" rx="1.2" />
            </svg>
          </button>

          <!-- 音量 -->
          <div class="pc-vol">
            <button
              type="button"
              class="pc-btn"
              :title="muted || volume === 0 ? '取消静音 (M)' : `静音 (M) · ${volPct}%`"
              :aria-label="muted || volume === 0 ? '取消静音' : '静音'"
              @click="emit('toggleMute')"
            >
              <svg v-if="muted || volume === 0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M22 9l-6 6M16 9l6 6" />
              </svg>
              <svg v-else-if="volume < 0.5" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7" />
              </svg>
              <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M11 5L6 9H2v6h4l5 4V5z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
              </svg>
            </button>
            <div class="pc-vol-slide">
              <input
                type="range"
                min="0"
                max="1"
                step="0.02"
                :value="muted ? 0 : volume"
                aria-label="音量"
                :style="{ '--v': `${volPct}%` }"
                @input="onVolumeInput"
              />
            </div>
          </div>

          <!-- 时间 -->
          <span class="pc-time mono">
            <span class="cur">{{ fmtClock(activePos) }}</span>
            <span class="sep">/</span>
            <span class="tot">{{ dur ? fmtClock(dur) : '--:--' }}</span>
          </span>
        </div>

        <div class="pc-group pc-right">
          <button
            v-if="sideBtn"
            type="button"
            class="pc-btn pc-text"
            :class="{ on: sideOpen }"
            :aria-pressed="!!sideOpen"
            :title="sideOpen ? '收起选集 (E)' : '展开选集 (E)'"
            @click="emit('toggleSide')"
          >
            选集
          </button>

          <!-- 线路胶囊入口（手机竖屏非全屏已在顶栏展示，避免拥挤） -->
          <button
            v-if="lineLabel && !(phoneTopBar && !isFs)"
            type="button"
            class="pc-btn pc-line-pill"
            :class="{ on: lineOpen }"
            :aria-expanded="!!lineOpen"
            title="切换播放线路与测速"
            @click="emit('toggleLines')"
          >
            <span class="pc-hdot" :class="lineHealth ?? 'unknown'" aria-hidden="true" />
            <span class="pc-pill-lbl">{{ lineLabel }}</span>
            <span v-if="lineSpeed" class="pc-pill-spd mono">{{ lineSpeed }}</span>
          </button>

          <!-- 倍速 -->
          <div ref="rateWrap" class="pc-rate-wrap">
            <button
              type="button"
              class="pc-btn pc-text mono"
              :class="{ on: rate !== 1 }"
              :aria-expanded="rateOpen"
              title="播放倍速"
              @click="rateOpen = !rateOpen"
            >
              {{ rate === 1 ? '倍速' : `${rate}x` }}
            </button>
            <div v-if="rateOpen" class="pc-menu" role="menu" aria-label="选择倍速">
              <button
                v-for="r in RATES"
                :key="r"
                type="button"
                role="menuitemradio"
                :aria-checked="rate === r"
                class="pc-menu-item mono"
                :class="{ on: rate === r }"
                @click="pickRate(r)"
              >
                {{ r.toFixed(r % 1 === 0 ? 1 : (r * 100) % 10 === 0 ? 1 : 2) }}x
              </button>
            </div>
          </div>

          <!-- 播放设置 ⚙️ -->
          <button
            v-if="!(phoneTopBar && !isFs)"
            type="button"
            class="pc-btn"
            :class="{ on: settingsOpen }"
            :aria-expanded="!!settingsOpen"
            title="播放设置（去广告 / 跳过片头片尾 / 自动连播）"
            aria-label="播放设置"
            @click="emit('toggleSettings')"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1z" />
            </svg>
          </button>

          <!-- 截图 -->
          <button type="button" class="pc-btn hide-xs" title="截取当前画面 (S)" aria-label="截图" @click="emit('screenshot')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 8a2 2 0 0 1 2-2h2.2l1.3-2h5l1.3 2H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </button>

          <!-- 画中画 -->
          <button
            v-if="pipSupported"
            type="button"
            class="pc-btn hide-xs"
            :class="{ on: pipActive }"
            :title="pipActive ? '退出画中画' : '画中画'"
            :aria-label="pipActive ? '退出画中画' : '画中画'"
            @click="emit('togglePip')"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4.5" width="18" height="15" rx="2" />
              <rect x="11.5" y="11" width="7" height="5.5" rx="1" fill="currentColor" stroke="none" />
            </svg>
          </button>

          <!-- 网页全屏 -->
          <button
            type="button"
            class="pc-btn hide-xs"
            :class="{ on: webFullscreen }"
            :title="webFullscreen ? '退出网页全屏 (T / Esc)' : '网页全屏 (T)'"
            :aria-label="webFullscreen ? '退出网页全屏' : '网页全屏'"
            :aria-pressed="webFullscreen"
            @click="emit('toggleWebFullscreen')"
          >
            <svg v-if="webFullscreen" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4.5" width="18" height="15" rx="2" />
              <path d="M9 10H7v2M15 14h2v-2" />
            </svg>
            <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2.5" y="4.5" width="19" height="15" rx="2" />
              <path d="M6.5 9.5v-1.5h2M17.5 14.5v1.5h-2" />
            </svg>
          </button>

          <!-- 全屏 -->
          <button
            type="button"
            class="pc-btn"
            :class="{ on: fullscreen }"
            :title="fullscreen ? '退出全屏 (F)' : '全屏 (F)'"
            :aria-label="fullscreen ? '退出全屏' : '全屏'"
            :aria-pressed="fullscreen"
            @click="emit('toggleFullscreen')"
          >
            <svg v-if="fullscreen" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3" />
            </svg>
            <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pc-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 4;
}

.pc-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  padding: 14px 18px 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: linear-gradient(to bottom, rgb(0 0 0 / 0.78), transparent);
  opacity: 0;
  transition: opacity var(--t-fast) var(--ease);
  pointer-events: none;
}
.pc-root.show .pc-top { opacity: 1; }
.pc-root.show .pc-top.interactive { pointer-events: auto; }
.pc-top-left,
.pc-top-right { display: flex; align-items: center; gap: 8px; min-width: 0; }
.pc-top-title { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.pc-t-name { font-size: 16px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pc-t-ep { font-size: 13px; color: var(--text-2); flex: none; }
.pc-top-hint { font-size: 12px; color: rgb(var(--ink-rgb) / 0.65); flex: none; }
.pc-fs-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgb(20 18 16 / 0.72);
  border: 1px solid var(--line);
  font-size: 12px;
  color: var(--text-2);
}
.pc-top-ico {
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 0;
  background: rgb(0 0 0 / 0.42);
  color: var(--text);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.pc-top-ico.on { color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.22); }
.pc-top-pill {
  height: 32px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.14);
  background: rgb(0 0 0 / 0.42);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.pc-top-pill.on { border-color: var(--accent-border); color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.2); }

.pc-center-spin {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  pointer-events: none;
}
.pc-spinner { width: 42px; height: 42px; animation: pcSpin 1.4s linear infinite; filter: drop-shadow(0 2px 8px rgb(0 0 0 / 0.6)); }
.pc-spinner circle { fill: none; stroke-width: 3.2; }
.pc-spinner .t { stroke: rgb(255 255 255 / 0.16); }
.pc-spinner .a { stroke: var(--accent-text); stroke-linecap: round; stroke-dasharray: 72 150; }
@keyframes pcSpin { to { transform: rotate(360deg); } }

.pc-dock {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 28px 14px 10px;
  background: linear-gradient(to top, rgb(0 0 0 / 0.88) 0%, rgb(0 0 0 / 0.45) 60%, transparent 100%);
  display: flex;
  flex-direction: column;
  gap: 4px;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
  pointer-events: none;
}
.pc-root.show .pc-dock {
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}

.pc-bar {
  position: relative;
  height: 18px;
  display: flex;
  align-items: center;
  cursor: pointer;
  touch-action: none;
  user-select: none;
}
.pc-track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.22);
  transition: height 0.14s var(--ease);
}
.pc-bar:hover .pc-track,
.pc-bar.dragging .pc-track { height: 6px; }
.pc-buf {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.26);
  pointer-events: none;
}
.pc-seg {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
  opacity: 0.72;
}
.pc-seg.intro { background: rgb(var(--accent-rgb) / 0.55); border-radius: 999px 0 0 999px; }
.pc-seg.outro { background: rgb(130 159 255 / 0.6); border-radius: 0 999px 999px 0; }
.pc-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: var(--accent-text);
  pointer-events: none;
}
.pc-thumb {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  border: 2px solid var(--accent-text);
  box-shadow: 0 0 10px rgb(var(--accent-rgb) / 0.65);
  transform: translate(-50%, -50%) scale(0);
  transition: transform 0.14s var(--ease);
  pointer-events: none;
}
.pc-bar:hover .pc-thumb,
.pc-bar.dragging .pc-thumb { transform: translate(-50%, -50%) scale(1); }
.pc-tip {
  position: absolute;
  bottom: 22px;
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 5px;
  background: rgb(var(--bg-rgb) / 0.92);
  border: 1px solid var(--line-strong);
  color: var(--text);
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--shadow-md);
}

.pc-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 36px; }
.pc-group { display: flex; align-items: center; gap: 2px; min-width: 0; }
.pc-right { gap: 4px; }

.pc-btn {
  position: relative;
  height: 34px;
  min-width: 34px;
  padding: 0 7px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: rgb(var(--ink-rgb) / 0.92);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), transform 0.1s var(--ease);
}
.pc-btn:hover:not(:disabled) { background: rgb(255 255 255 / 0.13); color: #fff; }
.pc-btn:active:not(:disabled) { transform: scale(0.95); }
.pc-btn:disabled { opacity: 0.34; cursor: not-allowed; }
.pc-btn.on { color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.16); }
.pc-btn.pc-text { font-size: 12.5px; font-weight: 600; padding: 0 9px; }

.pc-line-pill {
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.1);
  border: 1px solid rgb(255 255 255 / 0.12);
  font-size: 12px;
  font-weight: 600;
}
.pc-line-pill:hover,
.pc-line-pill.on {
  background: rgb(var(--accent-rgb) / 0.18);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.pc-pill-lbl { max-width: 148px; overflow: hidden; text-overflow: ellipsis; }
.pc-pill-spd { font-size: 11px; color: var(--text-2); font-weight: 400; }
.pc-hdot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-3); }
.pc-hdot.healthy { background: var(--ok); }
.pc-hdot.degraded { background: var(--warn); }
.pc-hdot.down { background: var(--bad); }

.pc-vol { display: inline-flex; align-items: center; }
.pc-vol-slide {
  width: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  transition: width 0.2s var(--ease), margin 0.2s var(--ease);
}
.pc-vol:hover .pc-vol-slide,
.pc-vol:focus-within .pc-vol-slide { width: 68px; margin: 0 6px 0 2px; }
.pc-vol-slide input[type='range'] {
  width: 64px;
  height: 4px;
  margin: 0;
  appearance: none;
  border-radius: 999px;
  background: linear-gradient(to right, var(--accent) 0%, var(--accent) var(--v, 100%), rgb(255 255 255 / 0.25) var(--v, 100%));
  cursor: pointer;
}
.pc-vol-slide input[type='range']::-webkit-slider-thumb {
  appearance: none;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.5);
}

.pc-time {
  margin-left: 6px;
  font-size: 12.5px;
  white-space: nowrap;
  user-select: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.pc-time .cur { color: #fff; font-weight: 500; }
.pc-time .sep,
.pc-time .tot { color: rgb(var(--ink-rgb) / 0.62); }

.pc-rate-wrap { position: relative; }
.pc-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  padding: 5px;
  border-radius: var(--r-sm);
  background: rgb(18 16 14 / 0.95);
  border: 1px solid var(--line-strong);
  backdrop-filter: blur(12px);
  box-shadow: var(--shadow-lg);
  display: grid;
  gap: 2px;
  min-width: 68px;
}
.pc-menu-item {
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
}
.pc-menu-item:hover { background: rgb(255 255 255 / 0.1); color: var(--text); }
.pc-menu-item.on { background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }

@media (max-width: 640px) {
  .pc-top { padding: 8px 10px 20px; }
  .pc-dock { padding: 20px 8px 7px; gap: 2px; }
  .pc-row { gap: 4px; min-height: 32px; }
  .pc-group { gap: 0; }
  .pc-right { gap: 2px; }
  .pc-btn { min-width: 30px; height: 30px; padding: 0 5px; }
  .pc-btn svg { width: 16px; height: 16px; }
  .pc-btn.pc-text { font-size: 11.5px; padding: 0 6px; }
  .pc-vol-slide { display: none; }
  .pc-time { font-size: 11px; margin-left: 3px; gap: 2px; }
  .hide-xs { display: none; }
  .pc-pill-spd { display: none; }
}
</style>
