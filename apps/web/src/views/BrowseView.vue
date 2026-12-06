<script setup lang="ts">
import type { Category, Paged, VideoCard } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, isAbortError, type ListQuery } from '../api.ts';
import PagerNav from '../components/PagerNav.vue';
import PosterCard from '../components/PosterCard.vue';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const categories = ref<Category[]>([]);
const filters = ref<{ years: number[]; areas: string[] }>({ years: [], areas: [] });
const result = ref<Paged<VideoCard> | null>(null);
const loading = ref(false);
const error = ref('');

const slug = computed(() => String(route.params.category));
const category = computed(() => categories.value.find((c) => c.slug === slug.value));
const query = computed<ListQuery>(() => ({
  category: slug.value,
  year: route.query.year ? Number(route.query.year) : undefined,
  area: typeof route.query.area === 'string' ? route.query.area : undefined,
  status: route.query.status === 'ongoing' || route.query.status === 'finished' ? route.query.status : undefined,
  sort: route.query.sort === 'year' || route.query.sort === 'created' ? route.query.sort : 'updated',
  page: route.query.page ? Number(route.query.page) : 1,
  pageSize: 36,
}));

const hasActiveFilter = computed(() =>
  Boolean(query.value.year || query.value.area || query.value.status || query.value.sort !== 'updated'),
);

const sorts = [
  { value: 'updated', label: '最近更新' },
  { value: 'created', label: '最新入库' },
  { value: 'year', label: '年份' },
] as const;
const statuses = [
  { value: undefined, label: '全部' },
  { value: 'ongoing', label: '连载中' },
  { value: 'finished', label: '已完结' },
] as const;

function setQuery(patch: Record<string, string | number | undefined>) {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...route.query, page: undefined, ...patch })) {
    if (v !== undefined && v !== null && v !== '') next[k] = String(v);
  }
  void router.push({ query: next });
}

function resetFilters() {
  void router.push({ query: {} });
}

void api
  .categories()
  .then((c) => (categories.value = c))
  .catch(() => {});
watch(
  slug,
  async (s, _prev, onCleanup) => {
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    try {
      const f = await api.filters(s, ctrl.signal);
      if (!ctrl.signal.aborted) filters.value = f;
    } catch (e) {
      if (!isAbortError(e)) filters.value = { years: [], areas: [] };
    }
  },
  { immediate: true },
);
watch(
  query,
  async (q, _prev, onCleanup) => {
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    error.value = '';
    loading.value = true;
    try {
      const r = await api.videos(q, ctrl.signal);
      if (!ctrl.signal.aborted) result.value = r;
    } catch (e) {
      if (!isAbortError(e)) error.value = (e as Error).message;
    } finally {
      if (!ctrl.signal.aborted) loading.value = false;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="container page">
    <div class="b-head">
      <div class="b-title">
        <h1 class="title-serif heading">{{ category?.name ?? '片库' }}</h1>
        <span v-if="result" class="faint count">共 <span class="mono">{{ result.total.toLocaleString() }}</span> 部</span>
      </div>
      <button v-if="hasActiveFilter" type="button" class="btn small ghost" @click="resetFilters">重置筛选</button>
    </div>

    <p v-if="user?.hiddenCategories.includes(slug)" class="warn-box hidden-note">
      你隐藏了这个分类，首页、顶栏和搜索里不显示。可以在 <RouterLink to="/account" class="link">账号</RouterLink> 里恢复。
    </p>

    <div class="filters card">
      <div class="frow">
        <span class="flabel faint">排序</span>
        <div class="fchips">
          <button v-for="s in sorts" :key="s.value" type="button" class="chip" :class="{ on: query.sort === s.value }" @click="setQuery({ sort: s.value })">
            {{ s.label }}
          </button>
        </div>
      </div>
      <div class="frow">
        <span class="flabel faint">状态</span>
        <div class="fchips">
          <button v-for="s in statuses" :key="s.label" type="button" class="chip" :class="{ on: query.status === s.value }" @click="setQuery({ status: s.value })">
            {{ s.label }}
          </button>
        </div>
      </div>
      <div v-if="filters.years.length" class="frow">
        <span class="flabel faint">年份</span>
        <div class="fchips">
          <button type="button" class="chip" :class="{ on: !query.year }" @click="setQuery({ year: undefined })">全部</button>
          <button v-for="y in filters.years" :key="y" type="button" class="chip mono" :class="{ on: query.year === y }" @click="setQuery({ year: y })">{{ y }}</button>
        </div>
      </div>
      <div v-if="filters.areas.length" class="frow">
        <span class="flabel faint">地区</span>
        <div class="fchips">
          <button type="button" class="chip" :class="{ on: !query.area }" @click="setQuery({ area: undefined })">全部</button>
          <button v-for="a in filters.areas" :key="a" type="button" class="chip" :class="{ on: query.area === a }" @click="setQuery({ area: a })">{{ a }}</button>
        </div>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <div v-else-if="loading && !result" class="grid-posters">
      <div v-for="n in 12" :key="n" class="skel poster-skel" />
    </div>
    <template v-else-if="result">
      <div v-if="result.items.length" class="grid-posters" :class="{ dim: loading }">
        <PosterCard v-for="v in result.items" :key="v.id" :video="v" />
      </div>
      <div v-else class="card blank-empty">
        <p class="title-serif">没有符合条件的影片</p>
        <p class="faint">可以放宽年份、地区或状态筛选条件再试试。</p>
        <button v-if="hasActiveFilter" type="button" class="btn small" @click="resetFilters">清空筛选条件</button>
      </div>
      <PagerNav :page="result.page" :total="result.total" :page-size="result.pageSize" @go="(p) => setQuery({ page: p })" />
    </template>
  </div>
</template>

<style scoped>
.b-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
.b-title { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.heading { margin: 0; font-size: 32px; line-height: 1.2; }
.count { font-size: 13.5px; }
.hidden-note { margin: 0 0 18px; font-size: 13px; }
.filters { padding: 6px 18px; display: grid; margin-bottom: 24px; border-radius: var(--r-lg); }
.frow { display: flex; align-items: flex-start; gap: 10px; padding: 10px 0; }
.frow + .frow { border-top: 1px solid var(--line-soft); }
.flabel { width: 42px; padding-top: 6px; font-size: 13px; flex: none; }
.fchips { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; }
.grid-posters { transition: opacity var(--t-fast) var(--ease); }
.grid-posters.dim { opacity: 0.55; }
.poster-skel { aspect-ratio: 2 / 3; border-radius: var(--radius); }
.blank-empty { padding: 56px 24px; text-align: center; display: grid; justify-items: center; gap: 8px; }
.blank-empty p { margin: 0; }
.blank-empty .title-serif { font-size: 20px; }
@media (max-width: 640px) {
  .heading { font-size: 26px; }
  .filters { padding: 4px 12px; }
  .frow { padding: 8px 0; }
}
</style>
