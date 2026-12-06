<script setup lang="ts">
import type { VideoCard } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { formatRating, withImgWidth } from '../lib/homeHelpers.ts';

const props = defineProps<{ video: VideoCard; progress?: number; sub?: string; to?: string; badge?: string }>();
const broken = ref(false);
const posterSrc = computed(() => withImgWidth(props.video.poster, 600));
const ratingLabel = computed(() => formatRating(props.video.rating));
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
        v-if="posterSrc && !broken"
        :src="posterSrc"
        :alt="video.title"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="broken = true"
      />
      <div v-else class="placeholder title-serif" aria-hidden="true">{{ video.title.slice(0, 2) }}</div>
      <span class="scrim" aria-hidden="true" />
      <span class="hover-play" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
      </span>
      <span v-if="badge" class="badge-new">{{ badge }}</span>
      <span v-if="ratingLabel" class="badge-score mono" :aria-label="`评分 ${ratingLabel}`">{{ ratingLabel }}</span>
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
.poster-card {
  display: grid;
  gap: 7px;
  min-width: 0;
  align-content: start;
}
.cover {
  position: relative;
  aspect-ratio: 2 / 3;
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.34), inset 0 0 0 1px rgb(var(--ink-rgb) / 0.08);
  transition: transform var(--t-mid) var(--ease), box-shadow var(--t-mid) var(--ease);
}
.poster-card:hover .cover,
.poster-card:focus-visible .cover {
  transform: translateY(-3px);
  box-shadow: 0 14px 32px rgb(0 0 0 / 0.52), 0 0 0 1px rgb(var(--accent-rgb) / 0.35);
}
.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 340ms var(--ease);
}
.poster-card:hover img { transform: scale(1.045); }
.placeholder {
  display: grid;
  place-items: center;
  height: 100%;
  font-size: 30px;
  color: var(--text-3);
  background: linear-gradient(155deg, var(--surface-2), var(--surface-0));
}
.scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, transparent 58%, rgb(var(--bg-rgb) / 0.78) 100%);
  pointer-events: none;
}
.hover-play {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 42px;
  height: 42px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.78);
  border: 1px solid rgb(var(--ink-rgb) / 0.22);
  backdrop-filter: blur(8px);
  color: var(--text);
  display: grid;
  place-items: center;
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.86);
  transition: opacity var(--t-fast) var(--ease), transform var(--t-mid) var(--ease), background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
  pointer-events: none;
}
.poster-card:hover .hover-play,
.poster-card:focus-visible .hover-play {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}
.status {
  position: absolute;
  right: 7px;
  bottom: 7px;
  max-width: calc(100% - 14px);
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.45;
  background: rgb(var(--bg-rgb) / 0.76);
  backdrop-filter: blur(6px);
  border: 1px solid rgb(var(--ink-rgb) / 0.08);
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.badge-new {
  position: absolute;
  left: 7px;
  top: 7px;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.45;
  background: var(--accent);
  color: var(--accent-ink);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
}
.badge-score {
  position: absolute;
  right: 7px;
  top: 7px;
  padding: 2px 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  background: rgb(var(--bg-rgb) / 0.76);
  backdrop-filter: blur(6px);
  border: 1px solid rgb(var(--accent-rgb) / 0.32);
  color: var(--accent-text);
}
@media (max-width: 420px) {
  .badge-new, .badge-score { padding: 1px 5px; font-size: 10px; }
}
.progress { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: rgb(255 255 255 / 0.18); }
.progress i { display: block; height: 100%; background: var(--accent-text); }
.name {
  font-size: 14px;
  font-weight: 500;
  line-height: 1.38;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color var(--t-fast) var(--ease);
}
.poster-card:hover .name { color: var(--accent-text); }
.meta {
  font-size: 12px;
  margin-top: -4px;
  min-height: 1.2em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
@media (hover: none) {
  .hover-play { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .cover, .cover img, .hover-play { transition: none; }
  .poster-card:hover .cover, .poster-card:hover img { transform: none; }
}
</style>
