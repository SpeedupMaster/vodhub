<script setup lang="ts">
import type { Category, Paged, VideoCard } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type ListQuery } from '../api.ts';
import PagerNav from '../components/PagerNav.vue';
import PosterCard from '../components/PosterCard.vue';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const categories = ref<Category[]>([]);
const filters = ref<{ years: number[]; areas: string[] }>({ years: [], areas: [] });
const result = ref<Paged<VideoCard> | null>(null);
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
  for (const [k, v] of Object.entries({ ...route.query, page: undefined, ...patch })) if (v !== undefined && v !== null && v !== '') next[k] = String(v);
  void router.push({ query: next });
}

void api.categories().then((c) => (categories.value = c));
watch(slug, async (s) => (filters.value = await api.filters(s)), { immediate: true });
watch(
  query,
  async (q) => {
    error.value = '';
    try {
      result.value = await api.videos(q);
    } catch (e) {
      error.value = (e as Error).message;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="container page">
    <h1 class="title-serif heading">{{ category?.name ?? '片库' }}</h1>
    <p v-if="user?.hiddenCategories.includes(slug)" class="faint hidden-note">
      你隐藏了这个分类，首页、顶栏和搜索里不显示。可以在 <RouterLink to="/account" class="link">账号</RouterLink> 里恢复。
    </p>

    <div class="filters card">
      <div class="frow">
        <span class="flabel faint">排序</span>
        <button v-for="s in sorts" :key="s.value" type="button" class="chip" :class="{ on: query.sort === s.value }" @click="setQuery({ sort: s.value })">
          {{ s.label }}
        </button>
      </div>
      <div class="frow">
        <span class="flabel faint">状态</span>
        <button v-for="s in statuses" :key="s.label" type="button" class="chip" :class="{ on: query.status === s.value }" @click="setQuery({ status: s.value })">
          {{ s.label }}
        </button>
      </div>
      <div v-if="filters.years.length" class="frow">
        <span class="flabel faint">年份</span>
        <button type="button" class="chip" :class="{ on: !query.year }" @click="setQuery({ year: undefined })">全部</button>
        <button v-for="y in filters.years" :key="y" type="button" class="chip mono" :class="{ on: query.year === y }" @click="setQuery({ year: y })">{{ y }}</button>
      </div>
      <div v-if="filters.areas.length" class="frow">
        <span class="flabel faint">地区</span>
        <button type="button" class="chip" :class="{ on: !query.area }" @click="setQuery({ area: undefined })">全部</button>
        <button v-for="a in filters.areas" :key="a" type="button" class="chip" :class="{ on: query.area === a }" @click="setQuery({ area: a })">{{ a }}</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="result">
      <p class="faint count">共 <span class="mono">{{ result.total }}</span> 部</p>
      <div v-if="result.items.length" class="grid-posters">
        <PosterCard v-for="v in result.items" :key="v.id" :video="v" />
      </div>
      <p v-else class="empty">没有符合条件的影片</p>
      <PagerNav :page="result.page" :total="result.total" :page-size="result.pageSize" @go="(p) => setQuery({ page: p })" />
    </template>
  </div>
</template>

<style scoped>
.hidden-note { margin: -6px 0 16px; font-size: 13px; }
.heading { margin: 0 0 18px; font-size: 30px; }
.filters { padding: 10px 14px; display: grid; gap: 4px; margin-bottom: 18px; }
.frow { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.flabel { width: 44px; font-size: 13px; flex: none; }
.count { margin: 0 0 14px; font-size: 13px; }
</style>
