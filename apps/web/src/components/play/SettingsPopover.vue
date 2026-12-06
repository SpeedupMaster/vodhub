<script setup lang="ts">
import type { SkipPrefs } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { clampSkip, fmtClock, parseClock } from '../../lib/clock.ts';

const props = defineProps<{
  mode: 'popover' | 'sheet';
  /** 单集电影：自动隐藏跳过片头片尾、自动下一集与打点微调 */
  isSingleMovie: boolean;
  skip: SkipPrefs;
  skipEnabled: boolean;
  adFilter: boolean;
  autoNext: boolean;
  preferFast: boolean;
  nextCountdownSec: number;
  skipBusy: boolean;
  ready: boolean;
  pos: number;
  dur: number;
}>();

const emit = defineEmits<{
  'update:skipEnabled': [val: boolean];
  'update:autoNext': [val: boolean];
  'update:preferFast': [val: boolean];
  toggleAdFilter: [];
  seek: [sec: number];
  savePrefs: [patch: Partial<SkipPrefs>, feedback?: string];
  toast: [msg: string];
}>();

type Kind = 'introSec' | 'outroSec';
const drafts = ref<Record<Kind, string>>({ introSec: '', outroSec: '' });

watch(
  () => props.skip,
  (s) => {
    drafts.value = {
      introSec: s.introSec ? fmtClock(s.introSec) : '',
      outroSec: s.outroSec ? fmtClock(s.outroSec) : '',
    };
  },
  { immediate: true, deep: true },
);

const remainingAtPos = computed(() => (props.dur > 0 ? Math.max(0, Math.floor(props.dur - props.pos)) : 0));
const outroStartSec = computed(() =>
  props.skip.outroSec && props.dur > props.skip.outroSec ? Math.floor(props.dur - props.skip.outroSec) : null,
);

const rows = computed(() => [
  {
    kind: 'introSec' as const,
    label: '片头',
    hint: '从 0:00 播到该位置将被跳过',
    markText: '设为当前',
    markTitle: `把当前播放位置 ${fmtClock(props.pos)} 设为片头结束点`,
    markDisabled: !props.ready || props.pos <= 1,
    previewSec: props.skip.introSec,
    previewTitle: '跳到片头结束处核对画面',
  },
  {
    kind: 'outroSec' as const,
    label: '片尾',
    hint: '每集最后这么长将被跳过',
    markText: '从当前起',
    markTitle: `从当前位置 ${fmtClock(props.pos)} 开始算片尾（剩余 ${fmtClock(remainingAtPos.value)}）`,
    markDisabled: !props.ready || remainingAtPos.value <= 1,
    previewSec: outroStartSec.value,
    previewTitle: '跳到片尾起点核对画面',
  },
]);

function feedback(kind: Kind, val: number | null, verb = '设为') {
  if (!val) return kind === 'introSec' ? '已清除片头' : '已清除片尾';
  return kind === 'introSec' ? `片头已${verb} 0:00 – ${fmtClock(val)}` : `片尾已${verb}最后 ${fmtClock(val)}`;
}

function resetDraft(kind: Kind) {
  const v = props.skip[kind];
  drafts.value[kind] = v ? fmtClock(v) : '';
}

function commitDraft(kind: Kind) {
  const parsed = parseClock(drafts.value[kind]);
  if (parsed === null) {
    resetDraft(kind);
    emit('toast', '时间格式支持 1:30 或秒数 90');
    return;
  }
  const val = parsed <= 0 ? null : clampSkip(parsed, props.dur);
  if (val === props.skip[kind]) return resetDraft(kind);
  emit('savePrefs', { [kind]: val }, feedback(kind, val));
}

function stepSkip(kind: Kind, delta: number) {
  const cur = props.skip[kind] ?? 0;
  const base = cur === 0 && delta > 0 ? 30 : cur + delta;
  const val = base <= 0 ? null : clampSkip(base, props.dur);
  emit('savePrefs', { [kind]: val }, feedback(kind, val, '调至'));
}

function mark(kind: Kind) {
  if (!props.ready) return;
  if (kind === 'introSec') {
    if (props.pos <= 1) return;
    const sec = Math.floor(props.pos);
    emit('savePrefs', { introSec: sec }, feedback(kind, sec));
  } else {
    if (!Number.isFinite(props.dur) || props.dur <= 0) return;
    const sec = Math.max(1, Math.floor(props.dur - props.pos));
    emit('savePrefs', { outroSec: sec }, feedback(kind, sec));
  }
}
</script>

<template>
  <div class="sp-root" :class="`m-${mode}`" role="dialog" aria-label="播放设置" @click.stop @dblclick.stop>
    <div v-if="mode === 'popover'" class="sp-head">
      <span class="sp-title">播放设置</span>
      <span class="sp-sub">{{ isSingleMovie ? '单集电影模式' : '本剧所有集通用' }}</span>
    </div>

    <div class="sp-switches">
      <label v-if="!isSingleMovie" class="sp-sw-row" title="按下方片头片尾时间自动跳过">
        <span>跳过片头片尾</span>
        <input
          type="checkbox"
          role="switch"
          class="sp-switch"
          :checked="skipEnabled"
          @change="emit('update:skipEnabled', ($event.target as HTMLInputElement).checked)"
        />
      </label>
      <label class="sp-sw-row" title="在服务端静默移除 m3u8 插播广告分片">
        <span>m3u8 智能去广告</span>
        <input type="checkbox" role="switch" class="sp-switch" :checked="adFilter" @change="emit('toggleAdFilter')" />
      </label>
      <label v-if="!isSingleMovie" class="sp-sw-row" :title="`放完后倒数 ${nextCountdownSec} 秒自动连播`">
        <span>自动播放下一集</span>
        <input
          type="checkbox"
          role="switch"
          class="sp-switch"
          :checked="autoNext"
          @change="emit('update:autoNext', ($event.target as HTMLInputElement).checked)"
        />
      </label>
      <label v-if="isSingleMovie" class="sp-sw-row" title="优先使用本机测速较快的线路">
        <span>优先使用最快线路</span>
        <input
          type="checkbox"
          role="switch"
          class="sp-switch"
          :checked="preferFast"
          @change="emit('update:preferFast', ($event.target as HTMLInputElement).checked)"
        />
      </label>
    </div>

    <div v-if="!isSingleMovie" class="sp-skip-box" :class="{ off: !skipEnabled }">
      <div class="sp-skip-head">
        <span>片头 / 片尾时间打点</span>
        <span>已标在进度条上</span>
      </div>
      <div v-for="r in rows" :key="r.kind" class="sp-row" :class="[r.kind === 'introSec' ? 'intro' : 'outro', { set: !!skip[r.kind] }]">
        <span class="sp-lbl" :title="r.hint"><i class="sp-dot" aria-hidden="true" />{{ r.label }}</span>
        <div class="sp-stepper" role="group" :aria-label="`微调${r.label}`">
          <button type="button" class="mono" :disabled="skipBusy || !skip[r.kind]" :aria-label="`${r.label}减 5 秒`" @click="stepSkip(r.kind, -5)">−5s</button>
          <input
            v-model="drafts[r.kind]"
            class="mono"
            type="text"
            inputmode="numeric"
            placeholder="未设"
            :title="r.hint"
            :aria-label="r.hint"
            :disabled="skipBusy"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            @blur="commitDraft(r.kind)"
          />
          <button type="button" class="mono" :disabled="skipBusy" :aria-label="`${r.label}加 5 秒`" @click="stepSkip(r.kind, 5)">+5s</button>
        </div>
        <button type="button" class="sp-mark" :disabled="skipBusy || r.markDisabled" :title="r.markTitle" @click="mark(r.kind)">
          {{ r.markText }} <span class="mono">{{ fmtClock(pos) }}</span>
        </button>
        <span v-if="skip[r.kind]" class="sp-ops">
          <button
            type="button"
            class="sp-ico"
            :disabled="r.previewSec === null || !dur"
            :title="r.previewTitle"
            :aria-label="r.previewTitle"
            @click="r.previewSec !== null && emit('seek', r.previewSec)"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /></svg>
          </button>
          <button
            type="button"
            class="sp-ico danger"
            :disabled="skipBusy"
            :title="`清除${r.label}`"
            :aria-label="`清除${r.label}`"
            @click="emit('savePrefs', { [r.kind]: null }, feedback(r.kind, null))"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sp-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sp-root.m-popover {
  width: min(356px, calc(100vw - 32px));
  max-height: 100%;
  overflow-y: auto;
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: rgb(20 23 28 / 0.94);
  backdrop-filter: blur(16px);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
}
.sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-soft);
}
.sp-title { font-size: 13px; font-weight: 600; color: var(--text); }
.sp-sub { font-size: 11.5px; color: var(--text-3); }

.sp-switches { display: flex; flex-direction: column; gap: 4px; }
.sp-sw-row {
  min-height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  cursor: pointer;
  user-select: none;
}
.m-sheet .sp-sw-row { min-height: 44px; font-size: 14px; }
.sp-switch {
  appearance: none;
  flex: none;
  position: relative;
  width: 36px;
  height: 20px;
  margin: 0;
  border-radius: 999px;
  background: var(--surface-3);
  cursor: pointer;
  transition: background var(--t-fast) var(--ease);
}
.sp-switch::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--text);
  transition: left var(--t-fast) var(--ease);
}
.sp-switch:checked { background: var(--accent); }
.sp-switch:checked::after { left: 19px; background: var(--accent-ink); }

.sp-skip-box {
  border-top: 1px solid var(--line-soft);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: opacity var(--t-fast) var(--ease);
}
.sp-skip-box.off { opacity: 0.55; }
.sp-skip-head {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-3);
}
.sp-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.m-sheet .sp-row { padding: 8px 10px; gap: 8px; }
.sp-lbl { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-2); min-width: 40px; }
.sp-dot { width: 7px; height: 7px; border-radius: 2px; flex: none; }
.intro .sp-dot { background: var(--accent); }
.outro .sp-dot { background: var(--ad); }
.sp-row.set .sp-lbl { color: var(--text); }

.sp-stepper {
  display: inline-flex;
  align-items: center;
  height: 28px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--bg);
  overflow: hidden;
}
.m-sheet .sp-stepper { height: 40px; }
.sp-stepper button {
  height: 100%;
  padding: 0 7px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font-size: 11.5px;
  cursor: pointer;
}
.m-sheet .sp-stepper button { padding: 0 11px; font-size: 12.5px; }
.sp-stepper button:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.sp-stepper button:disabled { opacity: 0.35; cursor: not-allowed; }
.sp-stepper input {
  width: 52px;
  height: 100%;
  padding: 0 4px;
  border: 0;
  border-left: 1px solid var(--line-soft);
  border-right: 1px solid var(--line-soft);
  background: transparent;
  color: var(--text);
  text-align: center;
  font-size: 12px;
  outline: none;
}
.m-sheet .sp-stepper input { width: 60px; font-size: 13px; }
.sp-stepper input::placeholder { color: var(--text-3); font-family: var(--sans); font-size: 11px; }
.intro.set .sp-stepper input { color: var(--accent-text); font-weight: 600; }
.outro.set .sp-stepper input { color: var(--ad-text); font-weight: 600; }

.sp-mark {
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.m-sheet .sp-mark { height: 40px; padding: 0 11px; font-size: 12.5px; margin-left: auto; }
.sp-mark:hover:not(:disabled) { border-color: var(--accent-border); color: var(--text); }
.sp-mark:disabled { opacity: 0.4; cursor: not-allowed; }

.sp-ops { margin-left: auto; display: inline-flex; gap: 2px; }
.sp-ico {
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.m-sheet .sp-ico { width: 36px; height: 36px; }
.sp-ico:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.sp-ico.danger:hover:not(:disabled) { background: var(--bad-soft); color: var(--bad-text); }
</style>
