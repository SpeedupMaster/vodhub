<script setup lang="ts">
import type { HistoryEntry, VideoCard } from '@vodhub/shared';
import { onMounted, ref } from 'vue';
import { api } from '../api.ts';

type Item = HistoryEntry & { video: VideoCard };
const items = ref<Item[] | null>(null);
const error = ref('');

const fmt = (sec: number) => {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

onMounted(async () => {
  try {
    items.value = await api.history();
  } catch (e) {
    error.value = (e as Error).message;
  }
});

async function remove(videoId: number) {
  await api.deleteHistory(videoId);
  items.value = items.value?.filter((i) => i.videoId !== videoId) ?? null;
}
</script>

<template>
  <div class="container page">
    <h1 class="title-serif heading">观看记录</h1>
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!items" class="empty">加载中…</p>
    <p v-else-if="!items.length" class="empty">还没有观看记录</p>
    <ul v-else class="list">
      <li v-for="h in items" :key="h.videoId" class="item card">
        <RouterLink :to="`/play/${h.videoId}?ep=${h.epKey}`" class="main">
          <span class="name">{{ h.video.title }}</span>
          <span class="faint">看到 {{ h.epLabel }} · <span class="mono">{{ fmt(h.positionSec) }}</span><template v-if="h.durationSec"> / <span class="mono">{{ fmt(h.durationSec) }}</span></template></span>
          <span class="bar" aria-hidden="true"><i :style="{ width: `${h.durationSec ? Math.min(100, (h.positionSec / h.durationSec) * 100) : 0}%` }" /></span>
        </RouterLink>
        <span class="faint when">{{ when(h.updatedAt) }}</span>
        <button type="button" class="btn ghost small" :aria-label="`删除 ${h.video.title} 的观看记录`" @click="remove(h.videoId)">删除</button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.heading { margin: 0 0 18px; font-size: 28px; }
.list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.item { display: flex; align-items: center; gap: 16px; padding: 12px 16px; }
.main { flex: 1; min-width: 0; display: grid; gap: 4px; }
.name { font-weight: 600; }
.bar { height: 3px; background: var(--surface-2); border-radius: 2px; overflow: hidden; max-width: 320px; }
.bar i { display: block; height: 100%; background: var(--accent); }
.when { font-size: 13px; white-space: nowrap; }
@media (max-width: 600px) { .when { display: none; } }
</style>
