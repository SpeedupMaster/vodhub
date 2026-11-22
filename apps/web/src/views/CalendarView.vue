<script setup lang="ts">
import type { CalendarEntry, CalendarWeek } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';

const route = useRoute();
const router = useRouter();
const week = ref<CalendarWeek | null>(null);
const error = ref('');
const loading = ref(false);
const broken = ref(new Set<number>());

const scope = computed<'following' | 'all'>(() => (route.query.scope === 'all' ? 'all' : 'following'));
const offset = computed(() => {
  const n = Number(route.query.w ?? 0);
  return Number.isInteger(n) ? Math.max(-8, Math.min(4, n)) : 0;
});

watch(
  [scope, offset],
  async () => {
    loading.value = true;
    error.value = '';
    try {
      week.value = await api.calendar(scope.value, offset.value);
    } catch (e) {
      error.value = (e as Error).message;
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

const go = (patch: { scope?: 'following' | 'all'; w?: number }) => {
  const q = { scope: patch.scope ?? scope.value, w: patch.w ?? offset.value };
  void router.replace({ query: { ...(q.scope === 'all' ? { scope: 'all' } : {}), ...(q.w ? { w: String(q.w) } : {}) } });
};

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const md = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
const range = computed(() => (week.value ? `${md(week.value.days[0]!.date)} – ${md(week.value.days[6]!.date)}` : ''));
const weekLabel = computed(() => (offset.value === 0 ? '本周' : offset.value === -1 ? '上周' : offset.value === 1 ? '下周' : offset.value < 0 ? `${-offset.value} 周前` : `${offset.value} 周后`));
const empty = computed(() => week.value?.days.every((d) => d.entries.length === 0) ?? false);

function line(e: CalendarEntry) {
  if (e.kind === 'updated') return `${e.ep ? `更新至第 ${e.ep} 集` : '有更新'}${e.time ? ` · ${e.time}` : ''}`;
  if (e.kind === 'aired') return `第 ${e.ep} 集播出`;
  return '按以往规律可能更新';
}
const tag = { updated: '已更新', aired: '播出', expected: '预计' } as const;
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">我的追剧</h1>
      <nav class="tabs" aria-label="我的">
        <RouterLink to="/following" class="tab">追剧</RouterLink>
        <RouterLink to="/calendar" class="tab on" aria-current="page">更新日历</RouterLink>
        <RouterLink to="/history" class="tab">观看记录</RouterLink>
        <RouterLink to="/settings" class="tab">推送设置</RouterLink>
        <RouterLink to="/account" class="tab">账号</RouterLink>
      </nav>
    </div>

    <div class="toolbar">
      <div class="row week-nav">
        <button class="btn small" type="button" aria-label="上一周" :disabled="offset <= -8" @click="go({ w: offset - 1 })">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
        </button>
        <strong>{{ weekLabel }}</strong>
        <span class="mono faint small">{{ range }}</span>
        <button class="btn small" type="button" aria-label="下一周" :disabled="offset >= 4" @click="go({ w: offset + 1 })">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
        <button v-if="offset !== 0" class="btn small ghost" type="button" @click="go({ w: 0 })">回到本周</button>
      </div>
      <div class="row" role="group" aria-label="范围">
        <button class="chip" :class="{ on: scope === 'following' }" type="button" :aria-pressed="scope === 'following'" @click="go({ scope: 'following' })">我追的剧</button>
        <button class="chip" :class="{ on: scope === 'all' }" type="button" :aria-pressed="scope === 'all'" @click="go({ scope: 'all' })">全站更新</button>
      </div>
    </div>

    <p class="legend faint small">
      <span><i class="dot updated" />已更新：本站已采集到</span>
      <span><i class="dot aired" />播出：TMDB 排期</span>
      <span><i class="dot expected" />预计：按最近 4 周的更新规律推测</span>
    </p>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!week" class="empty">加载中…</p>
    <template v-else>
      <div v-if="empty" class="card blank">
        <p>{{ scope === 'following' ? '这一周追的剧没有更新记录。' : '这一周没有更新记录。' }}</p>
        <p class="faint small">更新记录从开始采集后累积；配置了 TMDB 后能看到未来的播出日期。</p>
      </div>
      <ol class="days" :class="{ dim: loading }">
        <li v-for="d in week.days" :key="d.date" class="day" :class="{ today: d.today }">
          <div class="day-head">
            <span>周{{ WEEKDAYS[d.weekday - 1] }}</span>
            <span class="mono faint">{{ md(d.date) }}</span>
            <span v-if="d.today" class="badge accent">今天</span>
          </div>
          <ul v-if="d.entries.length" class="entries">
            <li v-for="e in d.entries" :key="`${e.video.id}-${e.kind}`" class="entry" :class="e.kind">
              <RouterLink :to="`/v/${e.video.id}`" class="thumb" :aria-label="`${e.video.title} 详情`">
                <img v-if="e.video.poster && !broken.has(e.video.id)" :src="`${e.video.poster}&w=200`" alt="" loading="lazy" @error="broken.add(e.video.id)" />
                <span v-else class="title-serif" aria-hidden="true">{{ e.video.title.slice(0, 1) }}</span>
              </RouterLink>
              <div class="info">
                <RouterLink :to="`/v/${e.video.id}`" class="name">{{ e.video.title }}</RouterLink>
                <span class="small muted">{{ line(e) }}</span>
                <span class="tags">
                  <span class="kind" :class="e.kind">{{ tag[e.kind] }}</span>
                  <span v-if="e.following && scope === 'all'" class="kind follow">在追</span>
                </span>
              </div>
            </li>
          </ul>
          <p v-else class="none faint small">—</p>
        </li>
      </ol>
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { display: inline-flex; align-items: center; min-height: 40px; padding: 0 14px; border-radius: 999px; color: var(--text-2); }
.tab.on { background: var(--surface-2); color: var(--accent); }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.week-nav { gap: 10px; }
.week-nav .btn.small { min-width: 44px; min-height: 40px; }
.small { font-size: 13px; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 14px 0 18px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
.dot.updated, .kind.updated { background: var(--ok); }
.dot.aired, .kind.aired { background: var(--accent); }
.dot.expected { background: transparent; border: 1px dashed var(--text-3); }
.blank { padding: 20px 22px; margin-bottom: 16px; }
.blank p { margin: 0 0 4px; }
.days { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 10px; transition: opacity 0.2s; }
.days.dim { opacity: 0.55; }
.day { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; min-height: 160px; min-width: 0; }
.day.today { border-color: var(--accent); }
.day-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-weight: 600; }
.entries { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.entry { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 8px; align-items: start; }
.entry.expected { opacity: 0.8; }
.thumb { width: 40px; aspect-ratio: 2 / 3; border-radius: 4px; overflow: hidden; background: var(--surface-2); display: grid; place-items: center; color: var(--text-3); }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.info { display: grid; gap: 2px; min-width: 0; }
.name { font-size: 14px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tags { display: flex; gap: 4px; }
.kind { display: inline-block; padding: 0 6px; border-radius: 4px; font-size: 11px; line-height: 18px; color: var(--accent-ink); font-weight: 600; }
.kind.expected { background: transparent; color: var(--text-2); border: 1px dashed var(--text-3); line-height: 16px; font-weight: 400; }
.kind.follow { background: var(--surface-2); color: var(--accent); }
.none { margin: 0; }
@media (max-width: 1100px) {
  .days { grid-template-columns: 1fr; }
  .day { min-height: 0; display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px; }
  .day-head { flex-direction: column; align-items: flex-start; gap: 2px; margin: 0; }
  .entries { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
}
@media (max-width: 560px) {
  .day { grid-template-columns: 1fr; }
  .day-head { flex-direction: row; align-items: center; gap: 8px; }
}
</style>
