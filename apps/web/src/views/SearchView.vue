<script setup lang="ts">
import type { Paged, VideoCard } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, isAbortError } from '../api.ts';
import PagerNav from '../components/PagerNav.vue';
import PosterCard from '../components/PosterCard.vue';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const q = computed(() => (typeof route.query.q === 'string' ? route.query.q.trim() : ''));
const page = computed(() => (route.query.page ? Number(route.query.page) : 1));
const draft = ref(q.value);
const result = ref<Paged<VideoCard> | null>(null);
const error = ref('');
const loading = ref(false);
const reserved = ref('');
const reserveError = ref('');

watch(q, (v) => {
  draft.value = v;
  reserved.value = '';
  reserveError.value = '';
});

function submitSearch() {
  const v = draft.value.trim();
  void router.push({ name: 'search', query: v ? { q: v } : {} });
}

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
  async ([text, p], _prev, onCleanup) => {
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    if (!text) {
      result.value = null;
      loading.value = false;
      error.value = '';
      return;
    }
    loading.value = true;
    error.value = '';
    try {
      const r = await api.search(text, p, ctrl.signal);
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
    <div class="search-head">
      <h1 class="title-serif heading">
        <template v-if="q">“{{ q }}” 的搜索结果</template>
        <template v-else>搜索片库</template>
      </h1>
      <form class="search-bar" role="search" @submit.prevent="submitSearch">
        <label class="sr-only" for="page-search">搜索影片</label>
        <svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id="page-search"
          v-model="draft"
          type="search"
          placeholder="输入片名、拼音首字母（如 wglx）或演员名…"
          autocomplete="off"
          :autofocus="!q"
        />
        <button type="submit" class="btn primary small">搜索</button>
      </form>
    </div>

    <div v-if="!q" class="card intro-empty">
      <span class="intro-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      </span>
      <h2 class="title-serif">按片名、拼音首字母或演员检索</h2>
      <p class="faint">支持模糊匹配、繁简识别与首字母检索；如果片库还没收录，可以直接预约追剧。</p>
    </div>

    <p v-else-if="error" class="error-box">{{ error }}</p>

    <div v-else-if="loading && !result" class="grid-posters">
      <div v-for="n in 12" :key="n" class="skel poster-skel" />
    </div>

    <template v-else-if="result">
      <p class="faint count">
        找到 <span class="mono">{{ result.total.toLocaleString() }}</span> 部
        <template v-if="user?.hiddenCategories.length">
          · 已排除你隐藏的分类（<RouterLink to="/account" class="link">修改</RouterLink>）
        </template>
      </p>
      <div v-if="result.items.length" class="grid-posters" :class="{ dim: loading }">
        <PosterCard v-for="v in result.items" :key="v.id" :video="v" />
      </div>
      <div v-else class="card intro-empty">
        <span class="intro-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" />
          </svg>
        </span>
        <h2 class="title-serif">片库里还没有 “{{ q }}”</h2>
        <p class="faint">可以换个关键词试试，或者预约追剧——资源站收录后会立刻提醒你并自动加入追剧。</p>
        <p v-if="reserved === q" class="reserved">
          已预约 “{{ q }}”，收录后会提醒你 · <RouterLink to="/following" class="link">查看预约</RouterLink>
        </p>
        <button v-else type="button" class="btn primary" @click="reserve">预约追剧 “{{ q }}”</button>
        <p v-if="reserveError" class="error-box narrow">{{ reserveError }}</p>
      </div>
      <PagerNav :page="result.page" :total="result.total" :page-size="result.pageSize" @go="(p) => router.push({ query: { q, page: p } })" />
    </template>
  </div>
</template>

<style scoped>
.search-head { display: grid; gap: 16px; margin-bottom: 22px; }
.heading { margin: 0; font-size: 30px; line-height: 1.25; }
.search-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 620px;
  padding: 5px 6px 5px 16px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease);
}
.search-bar:focus-within {
  border-color: var(--accent-text);
  box-shadow: 0 0 0 3px rgb(var(--accent-rgb) / 0.14);
}
.search-bar .ico { flex: none; color: var(--text-3); }
.search-bar:focus-within .ico { color: var(--accent-text); }
.search-bar input {
  flex: 1;
  min-width: 0;
  height: 36px;
  border: 0;
  background: none;
  outline: none;
  color: var(--text);
  font-size: 15px;
}
.search-bar input::placeholder { color: var(--text-3); }
.search-bar .btn { min-height: 36px; padding: 0 18px; border-radius: 10px; }

.intro-empty {
  padding: 52px 28px;
  text-align: center;
  display: grid;
  justify-items: center;
  gap: 10px;
  border-radius: var(--r-lg);
}
.intro-icon {
  width: 52px;
  height: 52px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--accent-text);
  display: grid;
  place-items: center;
  margin-bottom: 4px;
}
.intro-empty h2 { margin: 0; font-size: 20px; }
.intro-empty p { margin: 0; max-width: 460px; font-size: 14px; }
.intro-empty .btn { margin-top: 6px; }

.reserved { color: var(--ok-text); font-weight: 500; }
.narrow { max-width: 420px; margin: 8px auto 0; }
.count { margin: 0 0 16px; font-size: 13.5px; }
.grid-posters { transition: opacity var(--t-fast) var(--ease); }
.grid-posters.dim { opacity: 0.55; }
.poster-skel { aspect-ratio: 2 / 3; border-radius: var(--radius); }
@media (max-width: 640px) { .heading { font-size: 24px; } }
</style>
