<script setup lang="ts">
import type { HistoryEntry, VideoCard } from '@vodhub/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../api.ts';

type Item = HistoryEntry & { video: VideoCard };
const items = ref<Item[] | null>(null);
const error = ref('');
/** 封面加载失败的影片，改显示片名占位 */
const broken = reactive(new Set<number>());

const fmt = (sec: number) => {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const date = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });

const ratio = (h: Item) => (h.durationSec ? Math.min(1, h.positionSec / h.durationSec) : 0);
const done = (h: Item) => ratio(h) >= 0.95;
/** 剩余时间：不到 1 分钟就算看完 */
function left(h: Item) {
  if (!h.durationSec) return '';
  const min = Math.round((h.durationSec - h.positionSec) / 60);
  if (min < 1) return '已看完';
  return min < 60 ? `剩 ${min} 分钟` : `剩 ${Math.floor(min / 60)} 小时 ${min % 60} 分`;
}
const meta = (v: VideoCard) =>
  [
    v.year,
    v.area,
    v.isFinished && v.totalEps
      ? `全 ${v.totalEps} 集`
      : v.latestEp && v.latestEp > 1
        ? `更新至 ${v.latestEp} 集`
        : null,
  ]
    .filter(Boolean)
    .join(' · ');

/** 按天分组：今天、昨天、近 7 天、更早 */
const groups = computed(() => {
  const list = items.value ?? [];
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = startOfDay(new Date());
  const DAY = 86400000;
  const label = (iso: string) => {
    const t = startOfDay(new Date(iso));
    if (t >= today) return '今天';
    if (t >= today - DAY) return '昨天';
    if (t >= today - 6 * DAY) return '近 7 天';
    return '更早';
  };
  const out: { label: string; items: Item[] }[] = [];
  for (const h of list) {
    const l = label(h.updatedAt);
    const g = out[out.length - 1];
    if (g?.label === l) g.items.push(h);
    else out.push({ label: l, items: [h] });
  }
  return out;
});
/** 今天、昨天只显示几点；更早的显示日期 */
const when = (label: string, iso: string) =>
  label === '今天' || label === '昨天' ? clock(iso) : `${date(iso)} ${clock(iso)}`;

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
    <div class="head">
      <h1 class="title-serif heading">观看记录</h1>
      <span v-if="items?.length" class="faint count">{{ items.length }} 部</span>
    </div>
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!items" class="empty">加载中…</p>
    <div v-else-if="!items.length" class="card blank">
      <p>还没有观看记录</p>
      <p class="faint">看过的剧会出现在这里，下次从上次的位置接着看。</p>
      <RouterLink to="/" class="btn small">去首页看看</RouterLink>
    </div>

    <section v-for="g in groups" :key="g.label" class="group" :aria-label="g.label">
      <h2 class="glabel"><span>{{ g.label }}</span><span class="gcount mono">{{ g.items.length }}</span></h2>
      <ul class="list">
        <li v-for="h in g.items" :key="h.videoId" class="item card">
          <!-- 封面和片名都直接接着播 -->
          <RouterLink :to="`/play/${h.videoId}?ep=${h.epKey}`" class="cover" :aria-label="`继续播放 ${h.video.title} ${h.epLabel}`">
            <img
              v-if="h.video.poster && !broken.has(h.videoId)"
              :src="h.video.poster"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="broken.add(h.videoId)"
            />
            <span v-else class="ph title-serif" aria-hidden="true">{{ h.video.title.slice(0, 2) }}</span>
            <span class="play" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
            </span>
          </RouterLink>

          <div class="body">
            <div class="top">
              <RouterLink :to="`/v/${h.videoId}`" class="name" :title="h.video.title">{{ h.video.title }}</RouterLink>
              <button type="button" class="del" :aria-label="`删除 ${h.video.title} 的观看记录`" title="删除这条记录" @click="remove(h.videoId)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
            <span v-if="meta(h.video)" class="meta faint">{{ meta(h.video) }}</span>

            <div class="prog">
              <div class="pline">
                <span>{{ done(h) ? '看完' : '看到' }} <strong>{{ h.epLabel }}</strong></span>
                <span class="faint mono">{{ fmt(h.positionSec) }}<template v-if="h.durationSec"> / {{ fmt(h.durationSec) }}</template></span>
              </div>
              <span class="bar" aria-hidden="true"><i :class="{ done: done(h) }" :style="{ width: `${ratio(h) * 100}%` }" /></span>
            </div>

            <div class="foot">
              <span class="faint">{{ when(g.label, h.updatedAt) }}<template v-if="left(h)"> · {{ left(h) }}</template></span>
              <RouterLink :to="`/play/${h.videoId}?ep=${h.epKey}`" class="btn small primary go">{{ done(h) ? '再看一遍' : '继续看' }}</RouterLink>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; gap: 12px; margin-bottom: 12px; }
.heading { margin: 0; font-size: 32px; }
.count { font-size: 14px; font-variant-numeric: tabular-nums; }
.blank { display: grid; gap: 10px; justify-items: center; text-align: center; padding: 52px 24px; margin-top: 12px; border-radius: var(--r-lg); }
.blank p { margin: 0; }
.group { margin-top: 26px; }
.glabel {
  margin: 0 0 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  letter-spacing: 0.02em;
}
.glabel::after { content: ''; flex: 1; height: 1px; background: var(--line-soft); }
.gcount { font-size: 11.5px; font-weight: 500; color: var(--text-3); padding: 1px 7px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line-soft); }
/* 宽屏两三列，窄屏一列 */
.list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 14px; }
.item {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 15px;
  padding: 13px;
  transition: border-color var(--t-fast) var(--ease), transform var(--t-mid) var(--ease), box-shadow var(--t-mid) var(--ease);
}
.item:hover { border-color: var(--line-strong); transform: translateY(-2px); box-shadow: var(--shadow-md), var(--rim); }

.cover { position: relative; display: block; aspect-ratio: 2 / 3; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); box-shadow: inset 0 0 0 1px rgb(var(--ink-rgb) / 0.08); }
.cover img { width: 100%; height: 100%; object-fit: cover; transition: transform 300ms var(--ease); }
.ph { display: grid; place-items: center; height: 100%; font-size: 22px; color: var(--text-3); background: linear-gradient(155deg, var(--surface-2), var(--surface-0)); }
.play { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgb(var(--bg-rgb) / 0.48); opacity: 0; transition: opacity var(--t-fast) var(--ease); }
.cover:hover .play, .cover:focus-visible .play { opacity: 1; }
.cover:hover img { transform: scale(1.05); }

.body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.top { display: flex; align-items: flex-start; gap: 8px; }
.name { flex: 1; min-width: 0; font-size: 16px; font-weight: 600; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name:hover { color: var(--accent-text); }
.del { flex: none; display: grid; place-items: center; width: 28px; height: 28px; margin: -4px -4px 0 0; border: 0; border-radius: var(--r-xs); background: none; color: var(--text-3); cursor: pointer; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.del:hover { background: var(--bad-soft); color: var(--bad-text); }
.meta { font-size: 12px; }

.prog { display: grid; gap: 6px; margin-top: auto; padding-top: 8px; }
.pline { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 13px; color: var(--text-2); }
.pline strong { color: var(--text); font-weight: 600; }
.pline .mono { font-size: 12px; white-space: nowrap; }
.bar { height: 4px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.bar i { display: block; height: 100%; min-width: 3px; border-radius: 99px; background: var(--accent-text); }
.bar i.done { background: var(--ok); }

.foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
.go { min-height: 30px; border-radius: 999px; padding: 0 13px; }
@media (max-width: 480px) {
  .list { grid-template-columns: 1fr; }
  .item { grid-template-columns: 72px minmax(0, 1fr); gap: 12px; }
}
@media (hover: none) {
  .play { opacity: 1; background: rgb(0 0 0 / 0.25); }
}
</style>
