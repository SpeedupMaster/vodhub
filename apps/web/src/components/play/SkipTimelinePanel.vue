<script setup lang="ts">
import type { SkipPrefs } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { clampSkip, fmtClock, parseClock } from '../../lib/clock.ts';

const props = defineProps<{
  skip: SkipPrefs;
  skipEnabled: boolean;
  skipBusy: boolean;
  ready: boolean;
  pos: number;
  dur: number;
  displayPos: number;
  seekingTo: number | null;
  seekPending: boolean;
  scrubSec: number | null;
}>();

const emit = defineEmits<{
  'update:skipEnabled': [val: boolean];
  'update:scrubSec': [val: number | null];
  seek: [sec: number];
  savePrefs: [patch: Partial<SkipPrefs>, feedback?: string];
  toast: [msg: string];
}>();

const INTRO_PRESETS = [60, 90, 120] as const;
const OUTRO_PRESETS = [90, 120, 180] as const;
const introDraft = ref('');
const outroDraft = ref('');
const tlHover = ref<{ pct: number; sec: number } | null>(null);
let scrubPointerId: number | null = null;

watch(
  () => props.skip,
  (s) => {
    introDraft.value = s.introSec ? fmtClock(s.introSec) : '';
    outroDraft.value = s.outroSec ? fmtClock(s.outroSec) : '';
  },
  { immediate: true, deep: true },
);

watch(
  () => props.scrubSec,
  (v) => {
    if (v === null) scrubPointerId = null;
  },
);

const posPct = computed(() => (props.dur > 0 ? Math.max(0, Math.min(1, props.displayPos / props.dur)) : 0));
const remainingAtPos = computed(() => (props.dur > 0 ? Math.max(0, Math.floor(props.dur - props.pos)) : 0));
const outroStartSec = computed(() => (props.skip.outroSec && props.dur > props.skip.outroSec ? Math.floor(props.dur - props.skip.outroSec) : null));

function commitDraft(kind: 'introSec' | 'outroSec') {
  const raw = kind === 'introSec' ? introDraft.value : outroDraft.value;
  const parsed = parseClock(raw);
  if (parsed === null) {
    introDraft.value = props.skip.introSec ? fmtClock(props.skip.introSec) : '';
    outroDraft.value = props.skip.outroSec ? fmtClock(props.skip.outroSec) : '';
    emit('toast', '时间格式支持 1:30 或秒数 90');
    return;
  }
  const val = parsed <= 0 ? null : clampSkip(parsed, props.dur);
  if (val === props.skip[kind]) {
    if (kind === 'introSec') introDraft.value = val ? fmtClock(val) : '';
    else outroDraft.value = val ? fmtClock(val) : '';
    return;
  }
  const label =
    kind === 'introSec'
      ? val
        ? `片头已设为 0:00 – ${fmtClock(val)}`
        : '已清除片头'
      : val
        ? `片尾已设为最后 ${fmtClock(val)}`
        : '已清除片尾';
  emit('savePrefs', { [kind]: val }, label);
}

function stepSkip(kind: 'introSec' | 'outroSec', delta: number) {
  const cur = props.skip[kind] ?? 0;
  const base = cur === 0 && delta > 0 ? 30 : cur + delta;
  const val = base <= 0 ? null : clampSkip(base, props.dur);
  const label =
    kind === 'introSec'
      ? val
        ? `片头已调至 ${fmtClock(val)}`
        : '已清除片头'
      : val
        ? `片尾已调至最后 ${fmtClock(val)}`
        : '已清除片尾';
  emit('savePrefs', { [kind]: val }, label);
}

function applyPreset(kind: 'introSec' | 'outroSec', sec: number) {
  const val = clampSkip(sec, props.dur);
  const label = kind === 'introSec' ? `片头已设为 0:00 – ${fmtClock(val)}` : `片尾已设为最后 ${fmtClock(val)}`;
  emit('savePrefs', { [kind]: val }, label);
}

function markIntro() {
  if (!props.ready || props.pos <= 1) return;
  const sec = Math.floor(props.pos);
  emit('savePrefs', { introSec: sec }, `片头已设为 0:00 – ${fmtClock(sec)}`);
}

function markOutro() {
  if (!props.ready || !Number.isFinite(props.dur) || props.dur <= 0) return;
  const sec = Math.max(1, Math.floor(props.dur - props.pos));
  emit('savePrefs', { outroSec: sec }, `片尾已设为最后 ${fmtClock(sec)}`);
}

function timelineSecAt(el: HTMLElement, clientX: number) {
  const rect = el.getBoundingClientRect();
  const pct = rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
  return { pct, sec: pct * props.dur };
}

function onTimelineDown(e: PointerEvent) {
  if (!props.dur || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  scrubPointerId = e.pointerId;
  const { pct, sec } = timelineSecAt(el, e.clientX);
  emit('update:scrubSec', sec);
  tlHover.value = { pct, sec: Math.floor(sec) };
}

function onTimelineMove(e: PointerEvent) {
  if (!props.dur) return;
  const { pct, sec } = timelineSecAt(e.currentTarget as HTMLElement, e.clientX);
  tlHover.value = { pct, sec: Math.floor(sec) };
  if (scrubPointerId === e.pointerId) emit('update:scrubSec', sec);
}

function onTimelineUp(e: PointerEvent) {
  if (scrubPointerId !== e.pointerId) return;
  const el = e.currentTarget as HTMLElement;
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  scrubPointerId = null;
  const { sec } = timelineSecAt(el, e.clientX);
  emit('update:scrubSec', null);
  emit('seek', sec);
}

function onTimelineCancel(e: PointerEvent) {
  if (scrubPointerId !== e.pointerId) return;
  scrubPointerId = null;
  emit('update:scrubSec', null);
}

function onTimelineLeave() {
  if (scrubPointerId === null) tlHover.value = null;
}

function onTimelineKey(e: KeyboardEvent) {
  if (!props.dur) return;
  const step = e.shiftKey ? 15 : 5;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    emit('seek', props.displayPos - step);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    emit('seek', props.displayPos + step);
  } else if (e.key === 'Home') {
    e.preventDefault();
    emit('seek', 0);
  } else if (e.key === 'End') {
    e.preventDefault();
    emit('seek', props.dur - 1);
  }
}

function onToggleSkip(e: Event) {
  emit('update:skipEnabled', (e.target as HTMLInputElement).checked);
}
</script>

<template>
  <section class="card panel skip-panel" aria-labelledby="h-skip">
    <div class="panel-head skip-head">
      <div class="skip-head-l">
        <h2 id="h-skip">片头片尾</h2>
        <span class="faint small">本剧所有集通用，跳过时会提示</span>
      </div>
      <div class="skip-head-r">
        <label class="skip-toggle">
          <span class="small" :class="skipEnabled ? '' : 'faint'">{{ skipEnabled ? '自动跳过已开' : '自动跳过已关' }}</span>
          <input :checked="skipEnabled" type="checkbox" role="switch" class="switch sm" @change="onToggleSkip" />
        </label>
        <button
          v-if="skip.introSec || skip.outroSec"
          type="button"
          class="btn small ghost"
          :disabled="skipBusy"
          @click="emit('savePrefs', { introSec: null, outroSec: null }, '已清除片头片尾设置')"
        >
          全部清除
        </button>
      </div>
    </div>

    <div class="tl-wrap">
      <div class="tl-meta mono">
        <span v-if="scrubSec !== null" class="tl-seeking">松开跳转到 {{ fmtClock(scrubSec) }}</span>
        <span v-else-if="seekPending && seekingTo !== null" class="tl-seeking">
          <i class="mini-spin" aria-hidden="true" />正在定位到 {{ fmtClock(seekingTo) }}…
        </span>
        <span v-else class="faint">{{ tlHover ? `点击或拖动跳转到 ${fmtClock(tlHover.sec)}` : dur ? '点击或拖动时间轴可快速定位检查画面' : '等待视频时长加载…' }}</span>
        <span v-if="dur" class="tl-now">{{ fmtClock(displayPos) }} <span class="faint">/ {{ fmtClock(dur) }}</span></span>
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
          <span class="hover-tip mono" :class="{ flip: tlHover.pct > 0.84 }" :style="{ left: `${tlHover.pct * 100}%` }">{{ fmtClock(tlHover.sec) }}</span>
        </template>
        <template v-if="dur">
          <i class="head-line" :class="{ seeking: seekPending }" :style="{ left: `${posPct * 100}%` }" />
          <span class="head-time mono" :class="{ flip: posPct > 0.84, seeking: seekPending }" :style="{ left: `${posPct * 100}%` }">{{ fmtClock(displayPos) }}</span>
        </template>
      </div>
      <div v-if="dur" class="tl-axis mono faint">
        <span class="ax-group">
          <span>0:00</span>
          <span v-if="skip.introSec" class="ax-intro">片头结束 {{ fmtClock(skip.introSec) }}</span>
        </span>
        <span class="ax-group ax-right">
          <span v-if="outroStartSec !== null" class="ax-outro">片尾开始 {{ fmtClock(outroStartSec) }}</span>
          <span>{{ fmtClock(dur) }}</span>
        </span>
      </div>
    </div>

    <div class="skip-grid">
      <!-- 片头 -->
      <div class="skip-card" :class="{ active: !!skip.introSec }">
        <div class="sc-top">
          <span class="sc-title"><i class="sc-dot intro" aria-hidden="true" />片头跳过</span>
          <span class="sc-val mono" :class="{ on: !!skip.introSec }">{{ skip.introSec ? `0:00 – ${fmtClock(skip.introSec)}` : '未设置' }}</span>
          <div v-if="skip.introSec" class="sc-mini-ops">
            <button type="button" class="mini-op" :disabled="!dur" title="跳转到片头结束处核对画面" @click="emit('seek', skip.introSec!)">预览</button>
            <button type="button" class="mini-op danger" :disabled="skipBusy" title="清除片头设置" @click="emit('savePrefs', { introSec: null }, '已清除片头')">清除</button>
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
            :disabled="skipBusy || !ready || pos <= 1"
            :title="`把当前播放位置 ${fmtClock(pos)} 设为片头结束点`"
            @click="markIntro"
          >
            设为当前 <span class="mono">{{ fmtClock(pos) }}</span>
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
            {{ fmtClock(s) }}
          </button>
        </div>
      </div>

      <!-- 片尾 -->
      <div class="skip-card outro-card" :class="{ active: !!skip.outroSec }">
        <div class="sc-top">
          <span class="sc-title"><i class="sc-dot outro" aria-hidden="true" />片尾跳过</span>
          <span class="sc-val mono" :class="{ on: !!skip.outroSec }">
            <template v-if="skip.outroSec">最后 {{ fmtClock(skip.outroSec) }}</template>
            <template v-else>未设置</template>
          </span>
          <div v-if="skip.outroSec" class="sc-mini-ops">
            <button type="button" class="mini-op" :disabled="outroStartSec === null" title="跳转到片尾起点核对画面" @click="outroStartSec !== null && emit('seek', outroStartSec)">预览</button>
            <button type="button" class="mini-op danger" :disabled="skipBusy" title="清除片尾设置" @click="emit('savePrefs', { outroSec: null }, '已清除片尾')">清除</button>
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
            :disabled="skipBusy || !ready || remainingAtPos <= 1"
            :title="`从当前位置 ${fmtClock(pos)} 开始算片尾（剩余 ${fmtClock(remainingAtPos)}）`"
            @click="markOutro"
          >
            从当前起 <span class="mono">{{ fmtClock(pos) }}</span>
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
            {{ fmtClock(s) }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.panel { padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; border-radius: var(--r-lg); }
.panel-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; }
.panel h2 { margin: 0; font-size: 17px; font-weight: 600; }

.skip-head { justify-content: space-between; align-items: center; gap: 10px 16px; }
.skip-head-l { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.skip-head-r { display: flex; align-items: center; gap: 10px; }
.skip-toggle { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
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
.switch.sm { width: 38px; height: 22px; }
.switch.sm::after { top: 3px; left: 3px; width: 16px; height: 16px; }
.switch.sm:checked::after { left: 19px; }

.mini-spin {
  width: 12px; height: 12px; border-radius: 50%; flex: none;
  border: 1.8px solid rgb(242 166 59 / 0.25); border-top-color: var(--accent);
  animation: spin 0.75s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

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
</style>
