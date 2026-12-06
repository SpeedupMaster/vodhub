<script setup lang="ts">
import type { VideoCard } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { sliceRailPage } from '../../lib/homeHelpers.ts';
import PosterCard from '../PosterCard.vue';

const props = defineProps<{
  id?: string;
  title: string;
  items: VideoCard[];
  todayCount?: number;
  moreTo?: string;
  moreLabel?: string;
  dayStart: number;
  showTodayBadge?: boolean;
}>();

const page = ref(0);
const pageSize = ref(6);

let mqlTablet: MediaQueryList | null = null;
let mqlMobile: MediaQueryList | null = null;

function syncPageSize() {
  if (mqlMobile?.matches) {
    // 移动端 3 列 × 2 排 = 6 部满格，不放繁琐翻页按钮
    pageSize.value = 6;
  } else if (mqlTablet?.matches) {
    pageSize.value = 4;
  } else {
    pageSize.value = 6;
  }
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mqlTablet = window.matchMedia('(max-width: 1024px)');
    mqlMobile = window.matchMedia('(max-width: 760px)');
    syncPageSize();
    mqlTablet.addEventListener('change', syncPageSize);
    mqlMobile.addEventListener('change', syncPageSize);
  }
});
onBeforeUnmount(() => {
  mqlTablet?.removeEventListener('change', syncPageSize);
  mqlMobile?.removeEventListener('change', syncPageSize);
});

const paged = computed(() => sliceRailPage(props.items, page.value, pageSize.value));

watch(
  () => paged.value.page,
  (p) => {
    if (p !== page.value) page.value = p;
  },
);

const updatedToday = (v: VideoCard) => Boolean(props.showTodayBadge && Date.parse(v.updatedAt) >= props.dayStart);
</script>

<template>
  <section class="cat-rail" :aria-labelledby="id">
    <div class="rail-head">
      <div class="rail-head-left">
        <h2 :id="id">{{ title }}</h2>
        <span v-if="todayCount && todayCount > 0" class="today-chip mono">今日更新 {{ todayCount }}</span>
      </div>
      <div class="rail-controls">
        <template v-if="paged.totalPages > 1">
          <span class="page-ind mono desktop-pager">{{ paged.page + 1 }} / {{ paged.totalPages }}</span>
          <button
            type="button"
            class="rail-arrow desktop-pager"
            :disabled="!paged.hasPrev"
            :aria-label="`${title}上一批`"
            @click="page = paged.page - 1"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            class="rail-arrow desktop-pager"
            :disabled="!paged.hasNext"
            :aria-label="`${title}下一批`"
            @click="page = paged.page + 1"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </template>
        <RouterLink v-if="moreTo && moreLabel" :to="moreTo" class="more-link">{{ moreLabel }} →</RouterLink>
      </div>
    </div>

    <div class="rail-grid">
      <PosterCard
        v-for="v in paged.items"
        :key="v.id"
        :video="v"
        :badge="updatedToday(v) ? '今天更新' : undefined"
      />
    </div>
  </section>
</template>

<style scoped>
.cat-rail { display: flex; flex-direction: column; gap: 14px; }
.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.rail-head-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.rail-head h2 {
  margin: 0;
  font-family: var(--serif);
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.015em;
  white-space: nowrap;
}
.today-chip {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.rail-controls {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
}
.page-ind { font-size: 12px; color: var(--text-3); margin-right: 2px; }
.rail-arrow {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.rail-arrow:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
  border-color: var(--line-strong);
}
.rail-arrow:disabled { opacity: 0.35; cursor: not-allowed; }
.more-link {
  font-size: 13px;
  color: var(--text-2);
  white-space: nowrap;
  margin-left: 4px;
}
.more-link:hover { color: var(--accent-text); }

.rail-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 22px 16px;
}
@media (max-width: 1024px) {
  .rail-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px 14px; }
}
@media (max-width: 760px) {
  .desktop-pager { display: none; }
  .rail-head h2 { font-size: 18px; }
  .more-link {
    display: inline-flex;
    align-items: center;
    min-height: 40px;
    padding: 0 4px;
  }
  .rail-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px 10px; }
}
</style>
