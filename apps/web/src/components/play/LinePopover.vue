<script setup lang="ts">
import type { PlayCandidate } from '@vodhub/shared';
import type { LineFailure } from '../../composables/useHlsPlayer.ts';
import { speedLabel } from '../../composables/useLineSpeed.ts';
import type { SpeedResult } from '../../lib/speedtest.ts';

const props = defineProps<{
  mode: 'popover' | 'sheet';
  candidates: PlayCandidate[];
  candIdx: number;
  proxied: boolean;
  failures: LineFailure[];
  speed: Record<number, SpeedResult | 'pending'>;
  speedBusy: boolean;
  fastest: number | null;
  preferred: number | null;
  preferFast: boolean;
}>();

const emit = defineEmits<{
  pick: [index: number];
  speedTest: [];
  cancelSpeed: [];
  'update:preferFast': [val: boolean];
  close: [];
}>();

const HEALTH_TEXT: Record<PlayCandidate['health'], string> = {
  healthy: '健康',
  degraded: '波动',
  down: '不可用',
  unknown: '未检测',
};

const failedReason = (c: PlayCandidate) => props.failures.find((f) => f.lineId === c.lineId)?.reason;

function candTitle(c: PlayCandidate) {
  return `${c.sourceName} · 源状态：${HEALTH_TEXT[c.health]}${c.demoted ? ' · 最近多次播放失败，已排到后面' : ''}`;
}

function lineNote(c: PlayCandidate, i: number) {
  const parts = [c.sourceName !== c.label ? c.sourceName : '', HEALTH_TEXT[c.health]];
  if (i === props.candIdx && props.proxied) parts.push('去广告代理');
  const why = failedReason(c);
  if (why) return `本集打不开：${why}`;
  if (c.demoted) return '最近 10 分钟失败较多，已排后';
  return parts.filter(Boolean).join(' · ');
}

function onPick(i: number) {
  emit('pick', i);
  emit('close');
}
</script>

<template>
  <div class="lp-root" :class="`m-${mode}`" role="dialog" aria-label="切换播放线路" @click.stop @dblclick.stop>
    <div v-if="mode === 'popover'" class="lp-head">
      <span class="lp-title">切换播放线路</span>
      <span class="lp-sub mono">{{ candidates.length }} 条源</span>
    </div>

    <ul class="lp-list">
      <li v-for="(c, i) in candidates" :key="c.lineId">
        <button
          type="button"
          class="lp-item"
          :class="{ on: i === candIdx, dead: !!failedReason(c) }"
          :aria-pressed="i === candIdx"
          :title="candTitle(c)"
          @click="onPick(i)"
        >
          <span class="hdot" :class="c.health" aria-hidden="true" />
          <span class="lp-text">
            <span class="lp-name">{{ c.label }}</span>
            <span class="lp-note">{{ lineNote(c, i) }}</span>
          </span>
          <span v-if="fastest === c.lineId && !speedBusy" class="lp-tag fast">最快</span>
          <span v-else-if="preferred === c.lineId" class="lp-tag pref">本机较快</span>
          <span v-else-if="c.demoted" class="lp-tag weak">不稳定</span>
          <span v-if="speed[c.lineId]" class="lp-spd mono" :class="{ bad: speed[c.lineId] !== 'pending' && !(speed[c.lineId] as SpeedResult).ok }">
            {{ speedLabel(speed[c.lineId]!) }}
          </span>
        </button>
      </li>
    </ul>

    <button type="button" class="lp-speed-btn" @click="speedBusy ? emit('cancelSpeed') : emit('speedTest')">
      {{ speedBusy ? '停止测速' : '一键给全部线路测速' }}
    </button>
    <span class="sr-only" role="status">{{ speedBusy ? '正在测速' : fastest !== null ? '测速完成' : '' }}</span>

    <div class="lp-prefs">
      <label class="lp-sw-row" title="根据本机测速记录优先启用明显更快的线路，并在慢速时自动后台探测切换">
        <span>优先用测得较快的线路</span>
        <input
          type="checkbox"
          role="switch"
          class="lp-switch"
          :checked="preferFast"
          @change="emit('update:preferFast', ($event.target as HTMLInputElement).checked)"
        />
      </label>
    </div>
  </div>
</template>

<style scoped>
.lp-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.lp-root.m-popover {
  width: min(328px, calc(100vw - 32px));
  max-height: 100%;
  padding: 12px;
  border-radius: var(--r-md);
  background: rgb(20 18 16 / 0.94);
  backdrop-filter: blur(16px);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
}
.lp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line-soft);
}
.lp-title { font-size: 13px; font-weight: 600; color: var(--text); }
.lp-sub { font-size: 11.5px; color: var(--text-3); }

.lp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  min-height: 0;
}
.lp-item {
  width: 100%;
  min-height: 48px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 9px;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.m-sheet .lp-item { min-height: 52px; padding: 9px 12px; }
.lp-item:hover { background: rgb(var(--ink-rgb) / 0.055); }
.lp-item.on {
  background: var(--surface-2);
  border-color: var(--line);
  box-shadow: inset 3px 0 0 var(--accent-text);
}
.lp-item.dead .lp-name { color: var(--text-3); text-decoration: line-through; }

.hdot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }

.lp-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.lp-name { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lp-note { font-size: 11.5px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dead .lp-note { color: var(--bad-text); }

.lp-tag { flex: none; padding: 2px 7px; border-radius: 5px; font-size: 11px; font-weight: 700; }
.lp-tag.fast { background: var(--ok-soft); color: var(--ok-text); }
.lp-tag.pref { border: 1px solid var(--accent-border); color: var(--accent-text); font-weight: 500; }
.lp-tag.weak { background: var(--warn-soft); color: var(--warn); }

.lp-spd { flex: none; font-size: 11.5px; color: var(--text-2); text-align: right; }
.lp-spd.bad { color: var(--bad-text); }

.lp-speed-btn {
  flex: none;
  min-height: 36px;
  border-radius: var(--r-sm);
  border: 1px dashed var(--line-strong);
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.m-sheet .lp-speed-btn { min-height: 44px; font-size: 14px; }
.lp-speed-btn:hover { border-color: var(--accent-text); color: var(--text); }

.lp-prefs {
  flex: none;
  border-top: 1px solid var(--line-soft);
  padding-top: 8px;
  font-size: 12.5px;
  color: var(--text-2);
}
.lp-sw-row {
  min-height: 34px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}
.m-sheet .lp-sw-row { min-height: 42px; font-size: 13.5px; }
.lp-switch {
  appearance: none;
  flex: none;
  position: relative;
  width: 34px;
  height: 20px;
  margin: 0;
  border-radius: 999px;
  background: var(--surface-3);
  cursor: pointer;
  transition: background var(--t-fast) var(--ease);
}
.lp-switch::after {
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
.lp-switch:checked { background: var(--accent); }
.lp-switch:checked::after { left: 17px; background: var(--accent-ink); }
</style>
