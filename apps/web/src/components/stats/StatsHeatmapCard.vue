<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue';
import { dateLong, durText, weekdayOf } from '../../lib/duration.ts';

const props = defineProps<{
  daily: { date: string; seconds: number }[];
  streak: { current: number; longest: number };
}>();

const emit = defineEmits<{
  inspect: [date: string, seconds: number];
}>();

const LEVELS = [
  { max: 0, label: '没看' },
  { max: 1800, label: '不到 30 分钟' },
  { max: 3600, label: '30 分钟–1 小时' },
  { max: 7200, label: '1–2 小时' },
  { max: Number.POSITIVE_INFINITY, label: '2 小时以上' },
];
const level = (s: number) => (s <= 0 ? 0 : LEVELS.findIndex((l, i) => i > 0 && s < l.max));

const heat = computed(() => {
  const days = props.daily;
  if (!days.length) return { cells: [], months: [], cols: 0, active: 0 };
  const pad = weekdayOf(days[0]!.date);
  const cells: ({ date: string; seconds: number; lv: number } | null)[] = [
    ...Array(pad).fill(null),
    ...days.map((d) => ({ ...d, lv: level(d.seconds) })),
  ];
  const colsCount = Math.ceil(cells.length / 7);
  const months: { col: number; text: string }[] = [];
  cells.forEach((c, i) => {
    if (c?.date.endsWith('-01')) months.push({ col: Math.floor(i / 7) + 1, text: `${Number(c.date.slice(5, 7))}月` });
  });
  return { cells, months, cols: colsCount, active: days.filter((d) => d.seconds >= 60).length };
});

const heatScroll = useTemplateRef<HTMLElement>('heatScroll');
watch(
  () => heat.value.cols,
  async () => {
    await nextTick();
    if (heatScroll.value) heatScroll.value.scrollLeft = heatScroll.value.scrollWidth;
  },
);
</script>

<template>
  <section class="panel sec" aria-labelledby="h-year">
    <div class="sec-head">
      <h2 id="h-year">
        最近一年观影轨迹
        <span class="sec-sub">共 {{ heat.active }} 天有观看 · 当前连续 {{ streak.current }} 天，最长连续 {{ streak.longest }} 天</span>
      </h2>
      <div class="legend" aria-label="色阶">
        少
        <span v-for="(l, i) in LEVELS" :key="i" class="cell" :class="`lv${i}`" :title="l.label" />
        多
      </div>
    </div>
    <p v-if="!heat.cols" class="faint small">加载中…</p>
    <div v-else ref="heatScroll" class="heat-scroll">
      <div class="heat-plot">
        <div class="months mono" :style="{ gridTemplateColumns: `repeat(${heat.cols}, 13px)` }" aria-hidden="true">
          <span v-for="m in heat.months" :key="m.col" :style="{ gridColumn: `${m.col} / span 3` }">{{ m.text }}</span>
        </div>
        <div class="heat-row">
          <div class="wd-labels" aria-hidden="true"><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
          <div class="heat" role="img" :aria-label="`最近一年每天的观看时长热力图，共 ${heat.active} 天有观看`">
            <button
              v-for="(c, i) in heat.cells"
              :key="i"
              type="button"
              class="cell"
              :class="c ? `lv${c.lv}` : 'pad'"
              :disabled="!c"
              :aria-label="c ? `${dateLong(c.date)}：${c.seconds ? durText(c.seconds) : '没有观看'}` : undefined"
              @pointerenter="c && emit('inspect', c.date, c.seconds)"
              @click="c && emit('inspect', c.date, c.seconds)"
            />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sec { padding: 18px 20px; display: grid; gap: 14px; }
.sec-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 14px; }
h2 { margin: 0; font-size: 16.5px; display: inline-flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.sec-sub { font-size: 12.5px; font-weight: 400; color: var(--text-3); }
.small { font-size: 13px; }

.heat-scroll { overflow-x: auto; padding-top: 2px; }
.heat-plot { width: max-content; }
.months { display: grid; margin-left: 24px; column-gap: 3px; height: 18px; font-size: 11px; color: var(--text-3); }
.months span { white-space: nowrap; }
.heat-row { display: flex; gap: 6px; }
.wd-labels { display: grid; grid-template-rows: repeat(7, 13px); row-gap: 3px; width: 18px; font-size: 10.5px; line-height: 13px; color: var(--text-3); }
.heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 13px); grid-auto-columns: 13px; gap: 3px; }
.cell { display: block; width: 13px; height: 13px; padding: 0; border: 0; border-radius: 3px; cursor: pointer; }
.cell:disabled { cursor: default; }
.heat .cell:not(.pad):hover { outline: 1px solid var(--text); }
.lv0 { background: var(--surface-2); }
.lv1 { background: rgb(var(--accent-rgb) / 0.22); }
.lv2 { background: rgb(var(--accent-rgb) / 0.44); }
.lv3 { background: rgb(var(--accent-rgb) / 0.7); }
.lv4 { background: var(--accent-text); }
.pad { background: transparent; }
.legend { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-3); }

@media (max-width: 640px) {
  .sec { padding: 15px 14px; }
}
</style>
