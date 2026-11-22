<script setup lang="ts">
import type { FavoriteItem } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import PosterCard from '../components/PosterCard.vue';

const items = ref<FavoriteItem[] | null>(null);
const error = ref('');
const sort = ref<'added' | 'updated' | 'title'>('added');
const filter = ref<'all' | 'unseen' | 'started'>('all');
/** 刚取消的收藏，可以撤销 */
const undo = ref<FavoriteItem | null>(null);

async function load() {
  try {
    items.value = await api.favorites();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const shown = computed(() => {
  let list = [...(items.value ?? [])];
  if (filter.value === 'unseen') list = list.filter((i) => !i.history);
  if (filter.value === 'started') list = list.filter((i) => i.history);
  if (sort.value === 'updated') list.sort((a, b) => b.video.updatedAt.localeCompare(a.video.updatedAt));
  else if (sort.value === 'title') list.sort((a, b) => a.video.title.localeCompare(b.video.title, 'zh-CN'));
  return list;
});
const counts = computed(() => {
  const all = items.value ?? [];
  const started = all.filter((i) => i.history).length;
  return { all: all.length, started, unseen: all.length - started };
});

function sub(i: FavoriteItem) {
  if (i.history) return `看到 ${i.history.epLabel}`;
  return i.following ? '在追 · 还没看' : '还没看';
}
function progress(i: FavoriteItem) {
  const h = i.history;
  return h && h.durationSec ? h.positionSec / h.durationSec : undefined;
}

async function remove(i: FavoriteItem) {
  try {
    await api.unfavorite(i.video.id);
    items.value = (items.value ?? []).filter((x) => x.video.id !== i.video.id);
    undo.value = i;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function restore() {
  const i = undo.value;
  if (!i) return;
  undo.value = null;
  try {
    await api.favorite(i.video.id);
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">我的收藏</h1>
      <MyTabs />
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!items && !error" class="empty">加载中…</p>
    <template v-else-if="items">
      <div v-if="!items.length && !undo" class="card blank">
        <p>还没有收藏。</p>
        <p class="faint small">在影片详情页点“收藏”，想看的、值得重看的都可以放在这里。和追剧不同，收藏不会发更新提醒。</p>
      </div>
      <template v-else>
        <div class="bar">
          <div class="chips" role="group" aria-label="筛选">
            <button type="button" class="chip" :aria-pressed="filter === 'all'" @click="filter = 'all'">全部 <span class="mono">{{ counts.all }}</span></button>
            <button type="button" class="chip" :aria-pressed="filter === 'started'" @click="filter = 'started'">看过 <span class="mono">{{ counts.started }}</span></button>
            <button type="button" class="chip" :aria-pressed="filter === 'unseen'" @click="filter = 'unseen'">还没看 <span class="mono">{{ counts.unseen }}</span></button>
          </div>
          <label class="sort">
            <span class="faint small">排序</span>
            <select v-model="sort" class="input">
              <option value="added">最近收藏</option>
              <option value="updated">最近更新</option>
              <option value="title">片名</option>
            </select>
          </label>
        </div>

        <p v-if="undo" class="undo card" role="status">
          已取消收藏《{{ undo.video.title }}》
          <button type="button" class="btn small" @click="restore">撤销</button>
        </p>

        <p v-if="!shown.length" class="empty">没有符合条件的收藏</p>
        <ul v-else class="grid-posters tiles">
          <li v-for="i in shown" :key="i.video.id" class="tile">
            <PosterCard :video="i.video" :sub="sub(i)" :progress="progress(i)" />
            <button type="button" class="btn ghost small rm" :aria-label="`取消收藏 ${i.video.title}`" @click="remove(i)">取消收藏</button>
          </li>
        </ul>
      </template>
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.blank { padding: 28px; text-align: center; }
.blank p { margin: 4px 0; }
.small { font-size: 13px; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text-2); cursor: pointer; font: inherit; font-size: 14px; }
.chip[aria-pressed='true'] { background: var(--surface-2); color: var(--accent); border-color: transparent; }
.sort { display: flex; align-items: center; gap: 8px; }
.sort .input { min-height: 36px; width: auto; }
.undo { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; margin: 0 0 16px; }
.tiles { list-style: none; margin: 0; padding: 0; }
.tile { display: grid; gap: 6px; align-content: start; min-width: 0; }
.rm { justify-self: start; color: var(--text-3); }
.rm:hover { color: var(--text); }
</style>
