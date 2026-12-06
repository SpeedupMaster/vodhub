<script setup lang="ts">
import type { EpisodeRef } from '@vodhub/shared';
import { computed, nextTick, ref, watch } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { storageGet, storageSet } from '../lib/storage.ts';

/**
 * 选集网格：集数多时按每 50 集分组，只显示一组；可切换正序 / 倒序。
 * 默认显示当前集（或上次看到的那集）所在的组。
 */
const props = defineProps<{
  episodes: EpisodeRef[];
  /** 正在播放的集，高亮 */
  current?: string | null;
  /** 上次看到的集，描边 */
  seen?: string | null;
  to: (ep: EpisodeRef) => RouteLocationRaw;
  /** side：播放页右侧的窄栏 */
  variant?: 'page' | 'side';
  /** 排布视图：grid（默认宫格）、list（长标题列表）、strip（移动端单行横向滚动） */
  layout?: 'grid' | 'list' | 'strip';
  /** 前多少集算看过（按列表顺序），底部画满一条灰线 */
  watched?: number;
  /** 正在播放这一集的进度（0–1），底部画一条进度线 */
  progress?: number;
}>();

const emit = defineEmits<{
  select: [ep: EpisodeRef];
}>();

const GROUP = 50;
/** 超过这么多集才分组，免得 51 集也拆成两组 */
const GROUP_AFTER = 60;
const ORDER_KEY = 'vh.epDesc';

const desc = ref(storageGet(ORDER_KEY) === '1');
function toggleOrder() {
  desc.value = !desc.value;
  storageSet(ORDER_KEY, desc.value ? '1' : '0');
}

/** 带原始序号，倒序时分组标签仍按集的先后写 */
const ordered = computed(() => {
  const list = props.episodes.map((ep, i) => ({ ep, n: i + 1 }));
  return desc.value ? list.reverse() : list;
});
const groups = computed(() => {
  const list = ordered.value;
  if (list.length <= GROUP_AFTER) return [list];
  const out: (typeof list)[] = [];
  for (let i = 0; i < list.length; i += GROUP) out.push(list.slice(i, i + GROUP));
  return out;
});
const rangeText = (g: { n: number }[]) => (g.length === 1 ? `${g[0]!.n}` : `${g[0]!.n}-${g[g.length - 1]!.n}`);

const groupIdx = ref(0);
const anchor = computed(() => props.current ?? props.seen ?? null);
watch(
  [groups, anchor],
  () => {
    const at = anchor.value ? groups.value.findIndex((g) => g.some((x) => x.ep.key === anchor.value)) : -1;
    groupIdx.value = at >= 0 ? at : Math.min(groupIdx.value, groups.value.length - 1);
  },
  { immediate: true },
);
const shown = computed(() => groups.value[groupIdx.value] ?? []);
/** 侧栏标题行里一直放排序按钮；整页的选集多于 12 集才放 */
const showOrder = computed(() => props.episodes.length > (props.variant === 'side' ? 1 : 12));
const orderAria = computed(() => (desc.value ? '当前倒序，切换为正序' : '当前正序，切换为倒序'));

/** 选集滚动：把当前集滚到可见处（只滚网格自己，不动整页） */
const gridEl = ref<HTMLElement | null>(null);
watch(
  [shown, () => props.current, () => props.layout],
  async () => {
    await nextTick();
    const grid = gridEl.value;
    const on = grid?.querySelector<HTMLElement>('.ep.on');
    if (!grid || !on) return;
    if (props.layout === 'strip') {
      if (grid.scrollWidth <= grid.clientWidth) return;
      const left = on.offsetLeft - grid.offsetLeft;
      grid.scrollLeft = Math.max(0, left - (grid.clientWidth - on.offsetWidth) / 2);
      return;
    }
    if (grid.scrollHeight <= grid.clientHeight) return;
    const top = on.offsetTop - grid.offsetTop;
    if (top < grid.scrollTop || top + on.offsetHeight > grid.scrollTop + grid.clientHeight) {
      grid.scrollTop = top - (grid.clientHeight - on.offsetHeight) / 2;
    }
  },
  { immediate: true, flush: 'post' },
);

/** “第012集”“12”显示成“12”，其余（“特别篇”“20240105期”）原样 */
const SHORT = /^第?\s*0*(\d{1,4})\s*[集话話回]?$/;
const short = (label: string) => SHORT.exec(label.trim())?.[1] ?? label;
const compact = computed(() => shown.value.every((x) => [...short(x.ep.label)].length <= 4));
/** 侧栏里纯数字的集名补零对齐（01、02…；过百集补到三位） */
const padTo = computed(() => Math.max(2, String(props.episodes.length).length));
function label(x: { ep: EpisodeRef }) {
  const s = short(x.ep.label);
  return props.variant === 'side' && /^\d+$/.test(s) ? s.padStart(padTo.value, '0') : s;
}
/** 读屏：数字集名补成全名，看过的集说一声 */
function epAria(x: { ep: EpisodeRef; n: number }) {
  const isWatched = props.watched != null && x.n <= props.watched && x.ep.key !== props.current;
  if (!isWatched) return short(x.ep.label) === x.ep.label ? undefined : x.ep.label;
  return `${x.ep.label}，看过`;
}
</script>

<template>
  <div class="epg" :class="[`v-${variant ?? 'page'}`, `l-${layout ?? 'grid'}`, { compact: compact && (layout ?? 'grid') !== 'list' }]">
    <!-- 有标题插槽时（播放页侧栏）：标题和排序在一行，分组单独占满一行 -->
    <div v-if="$slots.head && layout !== 'strip'" class="epg-head">
      <div class="epg-title"><slot name="head" /></div>
      <button v-if="showOrder" type="button" class="order" :aria-label="orderAria" @click="toggleOrder">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5" />
        </svg>
        {{ desc ? '倒序' : '正序' }}
      </button>
    </div>
    <div v-if="layout !== 'strip' && (groups.length > 1 || (!$slots.head && showOrder))" class="epg-bar">
      <div v-if="groups.length > 1" class="ranges" role="tablist" aria-label="集数范围">
        <button
          v-for="(g, i) in groups"
          :key="i"
          type="button"
          role="tab"
          class="range"
          :class="{ on: i === groupIdx }"
          :aria-selected="i === groupIdx"
          @click="groupIdx = i"
        >
          {{ rangeText(g) }}
        </button>
      </div>
      <button v-if="!$slots.head && showOrder" type="button" class="order" :aria-label="orderAria" @click="toggleOrder">
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5" />
        </svg>
        {{ desc ? '倒序' : '正序' }}
      </button>
    </div>
    <div ref="gridEl" class="epg-grid">
      <RouterLink
        v-for="x in layout === 'strip' ? ordered : shown"
        :key="x.ep.key"
        class="ep"
        :class="{ on: x.ep.key === current, seen: !current && x.ep.key === seen, watched: watched != null && x.n <= watched && x.ep.key !== current }"
        :aria-current="x.ep.key === current ? 'true' : undefined"
        :title="x.ep.label"
        :aria-label="epAria(x)"
        :to="to(x.ep)"
        @click="emit('select', x.ep)"
      >
        <template v-if="layout === 'list'">
          <span class="ep-num mono">{{ String(x.n).padStart(padTo, '0') }}</span>
          <span class="ep-name">{{ x.ep.label }}</span>
          <span v-if="x.ep.key === current" class="ep-now">正在播</span>
        </template>
        <template v-else>{{ label(x) }}</template>
        <i v-if="x.ep.key === current && progress" class="ep-bar" aria-hidden="true" :style="{ width: `${Math.min(100, progress * 100)}%` }" />
      </RouterLink>
    </div>
  </div>
</template>

<style scoped>
.epg { display: grid; gap: 10px; }
.epg-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.epg-title { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; font-size: 14px; }
.epg-bar { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
/* 分组多时排成整齐的几行，超过三行在框里滚动 */
.ranges {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 4px;
  flex: 1; min-width: 0; max-height: 100px; overflow-y: auto; scrollbar-width: thin;
}
.range {
  min-height: 30px; padding: 0 6px; border-radius: var(--r-xs); border: 1px solid var(--line);
  background: none; color: var(--text-2); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer;
  transition: color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.range:hover { color: var(--text); border-color: var(--line-strong); }
.range.on { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
.order {
  flex: none; display: inline-flex; align-items: center; gap: 4px; min-height: 30px; padding: 0 9px; margin-left: auto;
  border: 1px solid transparent; border-radius: var(--r-xs); background: none; color: var(--text-2); font-size: 12px; cursor: pointer;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.order:hover { color: var(--text); background: var(--surface-2); border-color: var(--line-soft); }
.epg-grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); }
.compact .epg-grid { grid-template-columns: repeat(auto-fill, minmax(58px, 1fr)); }
.ep {
  position: relative; overflow: hidden;
  display: flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border-radius: var(--r-sm);
  background: var(--surface); border: 1px solid var(--line); font-size: 14px; text-align: center; font-variant-numeric: tabular-nums;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.ep:hover { border-color: var(--accent-border); background: var(--surface-2); color: var(--text); }
.ep:active { transform: scale(0.96); }
.ep.seen { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
.ep.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 700; box-shadow: 0 2px 10px rgb(var(--accent-rgb) / 0.25); }
.ep.watched { color: var(--text-3); background: var(--surface-0); }
.ep.watched::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgb(var(--ink-rgb) / 0.22); }
.ep-bar { position: absolute; left: 0; bottom: 0; height: 3px; background: var(--accent-ink); }

/* 播放页侧栏：分组一行四个，选集一行五个；选集在栏里滚动，标题和分组不动 */
.v-side { display: flex; flex-direction: column; min-height: 0; gap: 12px; }
.v-side .epg-title { color: var(--text-2); font-size: 13px; }
.v-side .epg-head .order { min-height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: var(--r-sm); font-size: 13px; }
.v-side .ranges { grid-template-columns: repeat(4, 1fr); }
.v-side .range { min-height: 28px; }
.v-side .epg-grid { flex: 0 1 auto; gap: 7px; grid-template-columns: repeat(3, 1fr); overflow-y: auto; min-height: 0; scrollbar-width: thin; align-content: start; padding: 0 2px 2px 0; }
.v-side.compact .epg-grid { grid-template-columns: repeat(5, 1fr); }
.v-side .ep { min-height: 42px; padding: 0 2px; border-radius: var(--r-sm); background: var(--surface-2); border-color: var(--line-soft); font-family: var(--mono); font-size: 13.5px; }
.v-side .ep.on { font-weight: 700; background: var(--accent); border-color: var(--accent); }
.v-side .ep:hover:not(.on) { border-color: var(--accent-border); background: var(--surface-3); }

/* 列表模式（综艺/长标题剧集） */
.l-list .epg-grid,
.v-side.l-list .epg-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.l-list .ep {
  justify-content: flex-start;
  gap: 10px;
  min-height: 40px;
  padding: 0 11px;
  text-align: left;
  font-family: var(--sans);
  font-size: 13px;
}
.l-list .ep.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--text);
  box-shadow: none;
}
.l-list .ep.on .ep-num { color: var(--accent-text); font-weight: 700; }
.l-list .ep.on .ep-bar { background: var(--accent); }
.ep-num { flex: none; font-size: 12px; color: var(--text-3); min-width: 24px; }
.ep-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ep-now { flex: none; font-size: 11px; color: var(--accent-text); font-weight: 600; }

/* 移动端单行横向滚动选集带 */
.l-strip .epg-grid {
  display: flex;
  flex-wrap: nowrap;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px 0 4px;
}
.l-strip .epg-grid::-webkit-scrollbar { display: none; }
.l-strip .ep {
  flex: none;
  min-width: 56px;
  min-height: 42px;
  padding: 0 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border-color: var(--line-soft);
  font-family: var(--mono);
  font-size: 13.5px;
}

@media (max-width: 960px) {
  .v-side .ranges { grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); }
  .v-side:not(.l-list):not(.l-strip) .epg-grid { grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); overflow: visible; }
  .v-side.compact:not(.l-list):not(.l-strip) .epg-grid { grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); }
  .v-side .ep { min-height: 40px; }
}
</style>
