<script setup lang="ts">
import type { Paged, VideoCard } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import PagerNav from '../components/PagerNav.vue';
import PosterCard from '../components/PosterCard.vue';

const route = useRoute();
const router = useRouter();
const q = computed(() => (typeof route.query.q === 'string' ? route.query.q.trim() : ''));
const page = computed(() => (route.query.page ? Number(route.query.page) : 1));
const result = ref<Paged<VideoCard> | null>(null);
const error = ref('');
const loading = ref(false);

watch(
  [q, page],
  async ([text, p]) => {
    if (!text) {
      result.value = null;
      return;
    }
    loading.value = true;
    error.value = '';
    try {
      result.value = await api.search(text, p);
    } catch (e) {
      error.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="container page">
    <h1 class="title-serif heading">
      <template v-if="q">“{{ q }}” 的搜索结果</template>
      <template v-else>搜索</template>
    </h1>
    <p v-if="!q" class="faint">在顶部输入片名、拼音首字母（如 wglx）或演员名。</p>
    <p v-else-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="loading && !result" class="empty">搜索中…</p>
    <template v-else-if="result">
      <p class="faint count">找到 <span class="mono">{{ result.total }}</span> 部</p>
      <div v-if="result.items.length" class="grid-posters">
        <PosterCard v-for="v in result.items" :key="v.id" :video="v" />
      </div>
      <div v-else class="empty">
        <p>片库里没有找到相关影片。</p>
        <p class="faint">可以换个关键词，或在管理页面对采集源执行一次全量采集。</p>
      </div>
      <PagerNav :page="result.page" :total="result.total" :page-size="result.pageSize" @go="(p) => router.push({ query: { q, page: p } })" />
    </template>
  </div>
</template>

<style scoped>
.heading { margin: 0 0 12px; font-size: 26px; }
.count { margin: 0 0 14px; font-size: 13px; }
</style>
