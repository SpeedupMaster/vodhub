<script setup lang="ts">
import type { HomeData, RecommendItem } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '../api.ts';
import PosterCard from '../components/PosterCard.vue';
import { fitRows } from '../lib/gridRows.ts';

const data = ref<HomeData | null>(null);
const error = ref('');
/** 为你推荐（M10）：单独加载，算得慢也不耽误首页 */
const picks = ref<RecommendItem[]>([]);
const pickRows = computed(() => fitRows(picks.value));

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
</script>

<template>
  <div class="container page">
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="data">
      <section v-if="data.followUpdates.length">
        <div class="section-head">
          <h2>追剧有更新</h2>
          <RouterLink to="/following" class="faint">我的追剧</RouterLink>
        </div>
        <div class="grid-posters">
          <PosterCard
            v-for="f in data.followUpdates"
            :key="f.video.id"
            :video="f.video"
            :to="`/play/${f.video.id}${f.cta?.epKey ? `?ep=${f.cta.epKey}` : ''}`"
            :badge="`更新了 ${f.newEps} 集`"
            :sub="f.history ? `看到 ${f.history.epLabel}` : '还没开始看'"
          />
        </div>
      </section>

      <section v-if="data.continueWatching.length">
        <div class="section-head">
          <h2>继续观看</h2>
          <RouterLink to="/history" class="faint">全部记录</RouterLink>
        </div>
        <div class="grid-posters one-row">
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

      <section v-if="picks.length >= 4" aria-labelledby="h-picks">
        <div class="section-head">
          <h2 id="h-picks">为你推荐</h2>
          <span class="faint small">根据你看过、在追和收藏的剧</span>
        </div>
        <div class="grid-posters" :class="{ 'one-row': pickRows.oneRow }">
          <PosterCard v-for="p in pickRows.items" :key="p.video.id" :video="p.video" :sub="p.reason" />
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
