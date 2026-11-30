<script setup lang="ts">
import type { SkipPrefs } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { clampSkip, fmtClock, parseClock } from '../../lib/clock.ts';

/**
 * 播放设置：三个开关 + 片头/片尾两行微调。
 * 片头片尾的区间已经画在播放器进度条上，这里不再重复一条时间轴。
 */
const props = defineProps<{
  skip: SkipPrefs;
  skipEnabled: boolean;
  adFilter: boolean;
  autoNext: boolean;
  nextCountdownSec: number;
  skipBusy: boolean;
  ready: boolean;
  pos: number;
  dur: number;
}>();

const emit = defineEmits<{
  'update:skipEnabled': [val: boolean];
  'update:autoNext': [val: boolean];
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
    drafts.value = { introSec: s.introSec ? fmtClock(s.introSec) : '', outroSec: s.outroSec ? fmtClock(s.outroSec) : '' };
  },
  { immediate: true, deep: true },
);

const remainingAtPos = computed(() => (props.dur > 0 ? Math.max(0, Math.floor(props.dur - props.pos)) : 0));
const outroStartSec = computed(() => (props.skip.outroSec && props.dur > props.skip.outroSec ? Math.floor(props.dur - props.skip.outroSec) : null));

const rows = computed(() => [
  {
    kind: 'introSec' as const,
    label: '片头',
    hint: '片头结束时间：从 0:00 播到这里的部分会被跳过',
    markText: '设为当前',
    markTitle: `把当前播放位置 ${fmtClock(props.pos)} 设为片头结束点`,
    markDisabled: !props.ready || props.pos <= 1,
    previewSec: props.skip.introSec,
    previewTitle: '跳到片头结束处核对画面',
  },
  {
    kind: 'outroSec' as const,
    label: '片尾',
    hint: '片尾时长：每集最后这么长会被跳过',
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

function onSwitch(e: Event, ev: 'update:skipEnabled' | 'update:autoNext') {
  const on = (e.target as HTMLInputElement).checked;
  if (ev === 'update:skipEnabled') emit('update:skipEnabled', on);
  else emit('update:autoNext', on);
}
</script>

<template>
  <section class="card settings" aria-labelledby="h-settings">
    <h2 id="h-settings" class="sr-only">播放设置</h2>
    <div class="toggles">
      <label class="tg" title="按下面设置的片头片尾自动跳过，跳过时会提示">
        <input :checked="skipEnabled" type="checkbox" role="switch" class="switch" @change="onSwitch($event, 'update:skipEnabled')" />
        <span>跳过片头片尾</span>
      </label>
      <label class="tg" title="在服务端去掉 m3u8 里插播的广告分片">
        <input :checked="adFilter" type="checkbox" role="switch" class="switch" @change="emit('toggleAdFilter')" />
        <span>去广告</span>
      </label>
      <label class="tg" :title="`放完后倒数 ${nextCountdownSec} 秒接着放`">
        <input :checked="autoNext" type="checkbox" role="switch" class="switch" @change="onSwitch($event, 'update:autoNext')" />
        <span>自动下一集</span>
      </label>
    </div>

    <div class="skip-rows" :class="{ off: !skipEnabled }">
      <div v-for="r in rows" :key="r.kind" class="sr" :class="[r.kind === 'introSec' ? 'intro' : 'outro', { set: !!skip[r.kind] }]">
        <span class="sr-label" :title="r.hint"><i class="dot" aria-hidden="true" />{{ r.label }}</span>
        <div class="stepper" role="group" :aria-label="`微调${r.label}`">
          <button type="button" class="st-btn mono" :disabled="skipBusy || !skip[r.kind]" :aria-label="`${r.label}减 5 秒`" @click="stepSkip(r.kind, -5)">−5s</button>
          <input
            v-model="drafts[r.kind]"
            class="st-in mono"
            type="text"
            inputmode="numeric"
            placeholder="未设置"
            :title="r.hint"
            :aria-label="r.hint"
            :disabled="skipBusy"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
            @blur="commitDraft(r.kind)"
          />
          <button type="button" class="st-btn mono" :disabled="skipBusy" :aria-label="`${r.label}加 5 秒`" @click="stepSkip(r.kind, 5)">+5s</button>
        </div>
        <button type="button" class="btn small ghost mark" :disabled="skipBusy || r.markDisabled" :title="r.markTitle" @click="mark(r.kind)">
          {{ r.markText }} <span class="mono">{{ fmtClock(pos) }}</span>
        </button>
        <span v-if="skip[r.kind]" class="sr-ops">
          <button type="button" class="icon-op" :disabled="r.previewSec === null || !dur" :title="r.previewTitle" :aria-label="r.previewTitle" @click="r.previewSec !== null && emit('seek', r.previewSec)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /></svg>
          </button>
          <button
            type="button"
            class="icon-op danger"
            :disabled="skipBusy"
            :title="`清除${r.label}`"
            :aria-label="`清除${r.label}`"
            @click="emit('savePrefs', { [r.kind]: null }, feedback(r.kind, null))"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </span>
      </div>
      <p class="sr-foot faint">本剧所有集通用，区间会标在进度条上</p>
    </div>
  </section>
</template>

<style scoped>
.settings { padding: 6px 18px 14px; border-radius: var(--r-lg); display: flex; flex-direction: column; }

.toggles { display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 8px 0 10px; border-bottom: 1px solid var(--line-soft); }
.tg { min-height: 36px; display: inline-flex; align-items: center; gap: 9px; font-size: 14px; cursor: pointer; user-select: none; }
.switch {
  appearance: none; flex: none; position: relative; width: 34px; height: 20px; margin: 0; border-radius: 999px;
  background: #3a332c; cursor: pointer; transition: background 0.15s;
}
.switch::after {
  content: ''; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--text); transition: left 0.15s;
}
.switch:checked { background: var(--accent); }
.switch:checked::after { left: 17px; }
.switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.skip-rows {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 8px 24px; padding-top: 12px;
  transition: opacity var(--t-fast) var(--ease);
}
.skip-rows.off { opacity: 0.55; }
.sr { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.sr-label { flex: 0 0 52px; display: inline-flex; align-items: center; gap: 7px; font-size: 13.5px; color: var(--text-2); cursor: help; }
.dot { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.intro .dot { background: var(--accent); }
.outro .dot { background: var(--ad); }
.sr.set .sr-label { color: var(--text); }

.stepper {
  display: inline-flex; align-items: center; height: 32px; border-radius: var(--r-xs); border: 1px solid var(--line);
  background: var(--bg); overflow: hidden;
}
.st-btn {
  height: 100%; padding: 0 9px; border: 0; background: transparent; color: var(--text-3); font-size: 12px; cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.st-btn:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.st-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.st-in {
  width: 64px; height: 100%; padding: 0 4px; border: 0; border-left: 1px solid var(--line-soft); border-right: 1px solid var(--line-soft);
  background: transparent; color: var(--text); text-align: center; font-size: 13px; outline: none;
}
.st-in::placeholder { color: var(--text-3); font-family: var(--sans); font-size: 12px; }
.st-in:focus { background: var(--surface); }
.intro.set .st-in { color: var(--accent); font-weight: 600; }
.outro.set .st-in { color: var(--ad-text); font-weight: 600; }

.mark { min-height: 32px; font-size: 12.5px; }
.mark .mono { color: var(--text-3); }

.sr-ops { margin-left: auto; display: inline-flex; gap: 2px; }
.icon-op {
  width: 30px; height: 30px; display: grid; place-items: center; border: 0; border-radius: var(--r-xs); background: transparent; color: var(--text-3); cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.icon-op:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.icon-op.danger:hover:not(:disabled) { background: var(--bad-soft); color: var(--bad-text); }
.icon-op:disabled { opacity: 0.35; cursor: not-allowed; }

.sr-foot { grid-column: 1 / -1; margin: 2px 0 0; font-size: 12px; }

@media (max-width: 640px) {
  .settings { padding: 4px 14px 12px; }
  .toggles { gap: 2px 18px; }
  .skip-rows { grid-template-columns: 1fr; }
  .sr-label { flex-basis: 100%; }
}
</style>
