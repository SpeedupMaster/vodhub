<script setup lang="ts">
import type { HomeData, RecommendItem } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '../api.ts';
import CategoryRail from '../components/home/CategoryRail.vue';
import HomeHero, { type HeroFallback } from '../components/home/HomeHero.vue';
import UpNextRail from '../components/home/UpNextRail.vue';
import {
  buildUpNextView,
  filterLatestBlocks,
  formatRating,
  sumTodayCount,
  videoStatusText,
} from '../lib/homeHelpers.ts';
import { isAdmin } from '../lib/session.ts';

const data = ref<HomeData | null>(null);
const error = ref('');
/** 为你推荐（M10）：单独异步加载，不拖慢首页首屏 */
const picks = ref<RecommendItem[]>([]);
/** 主视觉当前选中索引（手动切换，不自动轮播） */
const sel = ref(0);
/** 桌面/平板端片库分类快捷筛选（null 表示全部分类） */
const activeCatId = ref<number | null>(null);

onMounted(async () => {
  void api
    .recommend()
    .then((r) => (picks.value = r))
    .catch(() => undefined);
  try {
    data.value = await api.home();
  } catch (e) {
    error.value = (e as Error).message;
  }
});

const catName = computed(() => new Map(data.value?.latest.map((b) => [b.category.id, b.category.name]) ?? []));

const upNext = computed(() => (data.value?.upNext ?? []).map((i) => buildUpNextView(i, catName.value)));

const blocks = computed(() => data.value?.latest.filter((b) => b.items.length > 0) ?? []);
const filteredBlocks = computed(() => filterLatestBlocks(blocks.value, activeCatId.value));
const totalToday = computed(() => sumTodayCount(blocks.value));

const fallback = computed<HeroFallback | null>(() => {
  const fb = data.value?.featuredFallback;
  const video = fb?.video ?? blocks.value[0]?.items[0] ?? null;
  if (!video) return null;
  const status = videoStatusText(video);
  const metaParts = [
    video.year ? String(video.year) : null,
    video.area,
    video.categoryId != null ? (catName.value.get(video.categoryId) ?? null) : null,
    status || null,
  ].filter((x): x is string => Boolean(x));
  return {
    video,
    backdrop: fb?.backdrop ?? null,
    overview: fb?.overview ?? null,
    metaParts,
    ratingLabel: formatRating(video.rating),
  };
});

const pickVideos = computed(() => picks.value.map((p) => p.video));

const dayStart = (() => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
})();
</script>

<template>
  <div class="home-page">
    <div v-if="error" class="container home-error-wrap">
      <p class="error-box">{{ error }}</p>
    </div>

    <template v-else-if="data">
      <!-- Full-bleed Cinema Hero (desktop widescreen / no-backdrop vertical stage; mobile portrait hero) -->
      <HomeHero
        v-if="upNext.length || fallback"
        :slides="upNext"
        :selected-index="sel"
        :fallback="fallback"
        @select="sel = $event"
      />

      <!-- Mobile-only horizontal category navigation bar right below Hero (replaces hidden header nav) -->
      <nav v-if="blocks.length" class="mob-cat-nav" aria-label="分类快捷导航">
        <RouterLink to="/" class="mob-pill on">首页</RouterLink>
        <RouterLink
          v-for="b in blocks"
          :key="b.category.id"
          :to="`/browse/${b.category.slug}`"
          class="mob-pill"
        >
          <span>{{ b.category.name }}</span>
          <span v-if="b.todayCount" class="mono cnt">{{ b.todayCount }}</span>
        </RouterLink>
      </nav>

      <div class="container home-body" :class="{ 'no-hero': !upNext.length && !fallback }">
        <UpNextRail v-if="upNext.length || blocks.length" :items="upNext" :browse-slug="blocks[0]?.category.slug" />

        <!-- Desktop/Tablet quick category filter strip (zero redundant helper text) -->
        <div v-if="blocks.length > 1" class="cat-filter-strip" role="group" aria-label="片库分类筛选">
          <button
            type="button"
            class="cat-pill"
            :class="{ on: activeCatId === null }"
            :aria-pressed="activeCatId === null"
            @click="activeCatId = null"
          >
            <span>全部分类</span>
            <span v-if="totalToday" class="mono">+{{ totalToday }}</span>
          </button>
          <button
            v-for="b in blocks"
            :key="b.category.id"
            type="button"
            class="cat-pill"
            :class="{ on: activeCatId === b.category.id }"
            :aria-pressed="activeCatId === b.category.id"
            @click="activeCatId = b.category.id"
          >
            <span>{{ b.category.name }}</span>
            <span v-if="b.todayCount" class="mono">+{{ b.todayCount }}</span>
          </button>
        </div>

        <!-- For You: clean title only, zero subtitle, zero card recommendation reason text -->
        <CategoryRail
          v-if="pickVideos.length >= 4"
          id="h-picks"
          title="为你推荐"
          :items="pickVideos"
          :day-start="dayStart"
          :show-today-badge="false"
        />

        <!-- Independent cinema rails for each visible non-empty category -->
        <CategoryRail
          v-for="b in filteredBlocks"
          :key="b.category.id"
          :id="`h-cat-${b.category.slug}`"
          :title="`${b.category.name} · 最新`"
          :items="b.items"
          :today-count="b.todayCount"
          :more-to="`/browse/${b.category.slug}`"
          :more-label="`全部${b.category.name}`"
          :day-start="dayStart"
          :show-today-badge="true"
        />

        <div v-if="!blocks.length" class="empty">
          <p>片库还是空的。</p>
          <RouterLink v-if="isAdmin" to="/admin/sources" class="btn primary">去添加采集源</RouterLink>
        </div>
      </div>
    </template>

    <!-- Full-bleed loading skeleton matching new layout -->
    <div v-else class="home-skel" aria-label="加载中">
      <div class="skel hero-skel" />
      <div class="container home-body" :class="{ 'no-hero': !upNext.length && !fallback }">
        <div class="skel-upnext">
          <div v-for="n in 4" :key="n" class="skel un-skel" />
        </div>
        <div class="grid-posters">
          <div v-for="n in 6" :key="n" class="skel poster-skel" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home-page {
  min-height: 100%;
  padding-bottom: 72px;
}
.home-error-wrap,
.home-body.no-hero {
  padding-top: 86px;
}
@media (min-width: 761px) and (max-width: 860px) {
  .home-error-wrap,
  .home-body.no-hero {
    padding-top: 158px;
  }
}
.home-body {
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 36px;
}

/* Desktop/Tablet category filter pill strip */
.cat-filter-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.cat-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface-0);
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.cat-pill:hover { color: var(--text); border-color: var(--line); }
.cat-pill.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.cat-pill .mono { font-size: 11.5px; opacity: 0.9; }

/* Mobile-only Hero-below category link pills */
.mob-cat-nav { display: none; }
.mob-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 40px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 13.5px;
  white-space: nowrap;
}
.mob-pill.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.mob-pill .cnt { font-size: 11px; opacity: 0.88; }

/* Skeletons */
.hero-skel { width: 100%; height: 500px; border-radius: 0; }
.skel-upnext { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.un-skel { aspect-ratio: 16 / 11; border-radius: var(--r-md); }
.poster-skel { aspect-ratio: 2 / 3; border-radius: var(--radius); }

@media (max-width: 1024px) {
  .skel-upnext { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .home-page { padding-bottom: 52px; }
  .home-body { padding-top: 10px; gap: 26px; }
  .cat-filter-strip { display: none; }
  .mob-cat-nav {
    display: flex;
    align-items: center;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 4px 14px 10px;
  }
  .mob-cat-nav::-webkit-scrollbar { display: none; }
  .hero-skel { height: 400px; }
}
</style>
