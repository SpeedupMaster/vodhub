<script setup lang="ts">
import type { FollowItem } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import {
  type CellState,
  initialWindowStart,
  latestWindowStart,
  nextSeenTarget,
  progressBars,
  shiftWindowStart,
  totalEpsOf,
  windowCells,
  windowRanges,
} from '../../lib/followWindow.ts';

const props = withDefaults(
  defineProps<{
    item: FollowItem;
    pageSize?: number;
    touchMode?: boolean;
    busy?: boolean;
    hideTrack?: boolean;
  }>(),
  { pageSize: 12, touchMode: false, busy: false, hideTrack: false },
);

const emit = defineEmits<{ mark: [ep: number] }>();

const latest = computed(() => props.item.video.latestEp ?? 0);
const total = computed(() => totalEpsOf(props.item.video.latestEp, props.item.video.totalEps));
const isLong = computed(() => total.value > props.pageSize);

const winStart = ref(initialWindowStart(props.item.seenEp, latest.value, total.value, props.pageSize));

watch(
  () => [props.item.video.id, props.pageSize] as const,
  () => {
    winStart.value = initialWindowStart(props.item.seenEp, latest.value, total.value, props.pageSize);
  },
);

const winEnd = computed(() => Math.min(total.value, winStart.value + props.pageSize - 1));
const cells = computed(() =>
  windowCells({
    start: winStart.value,
    pageSize: props.pageSize,
    seenEp: props.item.seenEp,
    latestEp: latest.value,
    freshEps: props.item.freshEps,
    total: total.value,
  }),
);
const bars = computed(() => progressBars(props.item.seenEp, latest.value, props.item.freshEps, total.value));
const ranges = computed(() => (props.touchMode ? windowRanges(total.value, props.pageSize, winStart.value) : []));
const ratioText = computed(() => {
  const full =
    props.item.video.totalEps && props.item.video.totalEps > latest.value ? ` / 全 ${props.item.video.totalEps}` : '';
  return `${props.item.seenEp}/${latest.value}${full}`;
});

const STATE_LABEL: Record<CellState, string> = {
  seen: '已看',
  fresh: '上次看完后新出',
  aired: '已更新未看',
  future: '还没播',
};

function onCellClick(ep: number) {
  if (props.busy) return;
  const target = nextSeenTarget(ep, props.item.seenEp, latest.value);
  if (target === null) return;
  emit('mark', target);
}

function shift(dir: -1 | 1) {
  winStart.value = shiftWindowStart(winStart.value, dir, total.value, props.pageSize);
}

function jumpLatest() {
  winStart.value = latestWindowStart(latest.value, total.value, props.pageSize);
}
</script>

<template>
  <div v-if="latest === 0" class="ew-empty">暂无剧集，等待采集源更新</div>
  <div v-else class="ew" :class="{ touch: touchMode, busy }">
    <!-- Dual-layer track + desktop window controls -->
    <div v-if="!hideTrack && !touchMode" class="ew-top">
      <div class="ew-track-row">
        <div class="dual-track" role="img" :aria-label="`已看 ${props.item.seenEp} / 更新至 ${latest}`">
          <i class="t-aired" :style="{ width: bars.aired }" />
          <i v-if="props.item.freshEps > 0" class="t-fresh" :style="{ left: bars.freshLeft, width: bars.fresh }" />
          <i class="t-seen" :style="{ width: bars.seen }" />
        </div>
        <span class="mono ew-ratio">{{ ratioText }}</span>
      </div>
      <div v-if="isLong" class="ew-nav">
        <button type="button" class="win-btn" :disabled="winStart <= 1" aria-label="上一段集数" @click="shift(-1)">‹</button>
        <span class="mono ew-range">{{ winStart }}–{{ winEnd }}</span>
        <button type="button" class="win-btn" :disabled="winEnd >= total" aria-label="下一段集数" @click="shift(1)">›</button>
        <button type="button" class="win-btn" aria-label="跳到最新集段" @click="jumpLatest">最新</button>
      </div>
    </div>

    <!-- Mobile touch range pills -->
    <div v-if="touchMode && isLong" class="ew-ranges">
      <button
        v-for="r in ranges"
        :key="r.start"
        type="button"
        class="range-pill mono"
        :class="{ on: winStart >= r.start && winStart <= r.end }"
        @click="winStart = r.start"
      >
        {{ r.label }}
      </button>
      <div class="ew-ranges-arrows">
        <button type="button" class="win-btn" :disabled="winStart <= 1" aria-label="上一段" @click="shift(-1)">‹</button>
        <button type="button" class="win-btn" :disabled="winEnd >= total" aria-label="下一段" @click="shift(1)">›</button>
      </div>
    </div>

    <!-- Interactive 4-state episode cells -->
    <div class="ew-cells" :class="{ 'touch-grid': touchMode }">
      <button
        v-for="c in cells"
        :key="c.ep"
        type="button"
        class="ep-cell mono"
        :class="[c.state, { wide: !touchMode && c.ep >= 100 }]"
        :disabled="c.state === 'future' || busy"
        :aria-pressed="c.state === 'seen'"
        :aria-label="`第 ${c.ep} 集，${STATE_LABEL[c.state]}${c.state === 'future' ? '' : c.ep === item.seenEp ? '，再次点击回退 1 集' : '，点击标为已看'}`"
        :title="c.state === 'future' ? `第 ${c.ep} 集（还没播）` : c.ep === item.seenEp ? `第 ${c.ep} 集（已看，再点一次回退至第 ${c.ep - 1} 集）` : `点击标记看到第 ${c.ep} 集`"
        @click="onCellClick(c.ep)"
      >
        {{ c.ep }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.ew-empty { font-size: 12.5px; color: var(--text-3); }
.ew { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.ew.busy { opacity: 0.72; }

.ew-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.ew-track-row { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 140px; }
.dual-track {
  position: relative;
  flex: 1;
  max-width: 190px;
  height: 5px;
  border-radius: 999px;
  background: var(--surface-3);
  overflow: hidden;
}
.dual-track i { position: absolute; top: 0; bottom: 0; border-radius: 999px; }
.t-aired { left: 0; background: rgb(var(--ink-rgb) / 0.22); }
.t-fresh { background: rgb(var(--accent-rgb) / 0.58); }
.t-seen { left: 0; background: var(--accent); }
.ew-ratio { font-size: 11.5px; color: var(--text-3); white-space: nowrap; }

.ew-nav { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.ew-range { font-size: 11px; color: var(--text-3); padding: 0 2px; }
.win-btn {
  height: 22px;
  min-width: 22px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.win-btn:hover:not(:disabled) { color: var(--text); border-color: var(--line-strong); background: var(--surface-3); }
.win-btn:disabled { opacity: 0.35; cursor: not-allowed; }

.ew-cells { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.ep-cell {
  min-width: 26px;
  height: 24px;
  padding: 0 4px;
  border-radius: 5px;
  border: 1px solid transparent;
  font-size: 11px;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: transform var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.ep-cell.wide { min-width: 31px; }
.ep-cell.seen { background: var(--accent); color: var(--accent-ink); font-weight: 700; }
.ep-cell.fresh { background: var(--accent-soft); border-color: var(--accent-text); color: var(--accent-text); font-weight: 600; }
.ep-cell.aired { background: var(--surface-2); border-color: var(--line); color: var(--text-2); }
.ep-cell.future { background: transparent; border: 1px dashed var(--line); color: var(--text-3); cursor: default; }
.ep-cell:not(:disabled):hover { transform: translateY(-1px); border-color: var(--text); }
.ep-cell:not(:disabled):active { transform: scale(0.95); }

/* Mobile touch mode (>= 44px hit target) */
.ew.touch { gap: 12px; }
.ew-ranges {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.range-pill {
  flex: none;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-0);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.range-pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.ew-ranges-arrows { display: inline-flex; gap: 4px; margin-left: auto; flex: none; }
.ew-ranges-arrows .win-btn { height: 30px; min-width: 30px; font-size: 14px; }

.ew-cells.touch-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
.ew-cells.touch-grid .ep-cell {
  min-width: 0;
  height: 44px;
  border-radius: var(--r-sm);
  font-size: 14px;
}
</style>
