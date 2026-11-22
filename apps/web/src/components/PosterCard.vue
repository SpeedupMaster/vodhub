<script setup lang="ts">
import type { VideoCard } from '@vodhub/shared';
import { computed, ref } from 'vue';

const props = defineProps<{ video: VideoCard; progress?: number; sub?: string; to?: string; badge?: string }>();
const broken = ref(false);
const status = computed(() => {
  const v = props.video;
  // 合并多个源后的最新集数比单个源的备注更准
  if (!v.isFinished && v.latestEp && v.latestEp > 1) return `更新至${v.latestEp}集`;
  if (v.isFinished && v.totalEps && v.totalEps > 1) return `全${v.totalEps}集`;
  return v.remarks ?? '';
});
</script>

<template>
  <RouterLink :to="to ?? `/v/${video.id}`" class="poster-card">
    <div class="cover">
      <img
        v-if="video.poster && !broken"
        :src="video.poster"
        :alt="video.title"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="broken = true"
      />
      <div v-else class="placeholder title-serif" aria-hidden="true">{{ video.title.slice(0, 2) }}</div>
      <span v-if="badge" class="badge-new">{{ badge }}</span>
      <span v-if="status" class="status">{{ status }}</span>
      <div v-if="progress !== undefined" class="progress" aria-hidden="true">
        <i :style="{ width: `${Math.min(100, progress * 100)}%` }" />
      </div>
    </div>
    <div class="name">{{ video.title }}</div>
    <div class="meta faint">{{ sub ?? [video.year, video.area].filter(Boolean).join(' · ') }}</div>
  </RouterLink>
</template>

<style scoped>
.poster-card { display: grid; gap: 6px; min-width: 0; }
.cover { position: relative; aspect-ratio: 2 / 3; border-radius: 8px; overflow: hidden; background: var(--surface-2); }
.cover img { width: 100%; height: 100%; object-fit: cover; transition: transform 0.25s; }
.poster-card:hover img { transform: scale(1.04); }
.placeholder { display: grid; place-items: center; height: 100%; font-size: 30px; color: var(--text-3); background: #1c1916; }
.status { position: absolute; right: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 1px 6px; border-radius: 4px; font-size: 12px; background: rgb(0 0 0 / 0.72); color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.badge-new { position: absolute; left: 6px; top: 6px; padding: 1px 7px; border-radius: 4px; font-size: 12px; font-weight: 700; background: var(--accent); color: var(--accent-ink); }
.progress { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgb(255 255 255 / 0.18); }
.progress i { display: block; height: 100%; background: var(--accent); }
.name { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.poster-card:hover .name { color: var(--accent); }
.meta { font-size: 12px; margin-top: -4px; min-height: 1em; }
</style>
