<script setup lang="ts">
import type { Paged, VideoCard } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import PagerNav from '../components/PagerNav.vue';
import PosterCard from '../components/PosterCard.vue';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const q = computed(() => (typeof route.query.q === 'string' ? route.query.q.trim() : ''));
const page = computed(() => (route.query.page ? Number(route.query.page) : 1));
const result = ref<Paged<VideoCard> | null>(null);
const error = ref('');
const loading = ref(false);
const reserved = ref('');
const reserveError = ref('');

async function reserve() {
  reserveError.value = '';
  try {
    await api.addKeyword(q.value);
    reserved.value = q.value;
  } catch (e) {
    reserveError.value = (e as Error).message;
  }
}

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
      <p class="faint count">
        找到 <span class="mono">{{ result.total }}</span> 部
        <template v-if="user?.hiddenCategories.length">
          · 已排除你隐藏的分类（<RouterLink to="/account" class="link">修改</RouterLink>）
        </template>
      </p>
      <div v-if="result.items.length" class="grid-posters">
        <PosterCard v-for="v in result.items" :key="v.id" :video="v" />
      </div>
      <div v-else class="empty">
        <p>片库里没有找到相关影片。</p>
        <p class="faint">可以换个关键词；或者预约追剧，资源站收录后会通知你并自动加入追剧。</p>
        <p v-if="reserved === q" class="reserved">已预约“{{ q }}”，收录后会提醒你 · <RouterLink to="/following">查看预约</RouterLink></p>
        <button v-else type="button" class="btn primary" @click="reserve">预约追剧“{{ q }}”</button>
        <p v-if="reserveError" class="error-box narrow">{{ reserveError }}</p>
      </div>
      <PagerNav :page="result.page" :total="result.total" :page-size="result.pageSize" @go="(p) => router.push({ query: { q, page: p } })" />
    </template>
  </div>
</template>

<style scoped>
.heading { margin: 0 0 12px; font-size: 26px; }
.reserved { color: var(--accent); }
.reserved a { text-decoration: underline; }
.narrow { max-width: 420px; margin: 12px auto 0; }
.count { margin: 0 0 14px; font-size: 13px; }
</style>
