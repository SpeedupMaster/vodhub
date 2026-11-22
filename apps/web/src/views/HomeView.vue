<script setup lang="ts">
import type { HomeData } from '@vodhub/shared';
import { onMounted, ref } from 'vue';
import { api } from '../api.ts';
import PosterCard from '../components/PosterCard.vue';

const data = ref<HomeData | null>(null);
const error = ref('');

onMounted(async () => {
  try {
    data.value = await api.home();
  } catch (e) {
    error.value = (e as Error).message;
  }
});
</script>

<template>
  <div class="container page">
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="data">
      <section v-if="data.continueWatching.length">
        <div class="section-head">
          <h2>继续观看</h2>
          <RouterLink to="/history" class="faint">全部记录</RouterLink>
        </div>
        <div class="grid-posters">
          <PosterCard
            v-for="h in data.continueWatching"
            :key="h.videoId"
            :video="h.video"
            :to="`/play/${h.videoId}?ep=${h.epKey}`"
            :progress="h.durationSec ? h.positionSec / h.durationSec : 0"
            :sub="`看到 ${h.epLabel}`"
          />
        </div>
      </section>

      <section v-for="block in data.latest" :key="block.category.id">
        <div class="section-head">
          <h2>{{ block.category.name }}</h2>
          <RouterLink :to="`/browse/${block.category.slug}`" class="faint">更多</RouterLink>
        </div>
        <div v-if="block.items.length" class="grid-posters">
          <PosterCard v-for="v in block.items" :key="v.id" :video="v" />
        </div>
        <p v-else class="faint">暂无内容</p>
      </section>

      <div v-if="data.latest.every((b) => !b.items.length)" class="empty">
        <p>片库还是空的。</p>
        <RouterLink to="/admin/sources" class="btn primary">去添加采集源</RouterLink>
      </div>
    </template>
    <p v-else class="empty">加载中…</p>
  </div>
</template>
