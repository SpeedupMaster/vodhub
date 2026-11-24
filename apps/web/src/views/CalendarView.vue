<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { CalendarDay, CalendarEntry, CalendarWeek } from '@vodhub/shared';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const week = ref<CalendarWeek | null>(null);
const error = ref('');
const loading = ref(false);
const broken = reactive(new Set<number>());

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
const range = computed(() => {
  const d = week.value?.days;
  return d?.length ? `${d[0]!.date} – ${d[6]!.date.slice(5)}` : '';
});
const weekLabel = computed(() => (offset.value === 0 ? '本周' : offset.value === -1 ? '上周' : offset.value === 1 ? '下周' : offset.value < 0 ? `${-offset.value} 周前` : `${offset.value} 周后`));
const empty = computed(() => week.value?.days.every((d) => d.entries.length === 0) ?? false);

/** 今天的日期；不在这一周时按这一周在过去还是将来推 */
const todayDate = computed(() => week.value?.days.find((d) => d.today)?.date ?? (offset.value < 0 ? '9999-12-31' : '0000-01-01'));
const isPast = (d: CalendarDay) => d.date < todayDate.value;
const isFresh = (e: CalendarEntry, d: CalendarDay) => e.kind === 'updated' && d.today;

const summary = computed(() => {
  const days = week.value?.days ?? [];
  const today = days.find((d) => d.today);
  if (today) {
    const fresh = new Set(today.entries.filter((e) => e.kind === 'updated').map((e) => e.video.id)).size;
    const later = days.filter((d) => d.date > today.date).reduce((n, d) => n + d.entries.length, 0);
    return { fresh, text: later ? `本周接下来还有 ${later} 次播出或预计更新` : '本周接下来没有排期' };
  }
  const n = days.reduce((s, d) => s + d.entries.length, 0);
  return { fresh: -1, text: n ? `这一周共 ${n} 条记录` : '' };
});

function line(e: CalendarEntry) {
  if (e.kind === 'updated') return e.ep ? `更新至第 ${e.ep} 集` : '有更新';
  if (e.kind === 'aired') return e.ep ? `第 ${e.ep} 集播出` : '播出';
  return '可能更新';
}
function tag(e: CalendarEntry, d: CalendarDay) {
  if (isFresh(e, d)) return '新集';
  return { updated: '已更新', aired: '播出', expected: '预计' }[e.kind];
}
function meta(e: CalendarEntry) {
  if (e.kind === 'updated') return e.time ?? '';
  if (e.kind === 'aired') return 'TMDB';
  return '';
}
const entryTo = (e: CalendarEntry) => (e.kind === 'updated' ? `/play/${e.video.id}` : `/v/${e.video.id}`);
const countLine = (d: CalendarDay) => (d.entries.length ? `${d.entries.length} 部${isPast(d) || d.today ? '更新' : '排期'}` : '—');
const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340', '#3a2e33', '#22332e'];
const tint = (id: number) => TINTS[id % TINTS.length];
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">更新日历</h1>
        <span v-if="week" class="summary">
          <template v-if="summary.fresh >= 0">今天 <b>{{ summary.fresh }}</b> 部有新集 · </template>{{ summary.text }}
        </span>
      </div>
      <MyTabs />
    </div>

    <div class="toolbar">
      <div class="week-nav">
        <button class="nav-btn" type="button" aria-label="上一周" :disabled="offset <= -8" @click="go({ w: offset - 1 })">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
        </button>
        <span class="week-label">
          <b>{{ weekLabel }}</b>
          <span class="mono">{{ range }}</span>
        </span>
        <button class="nav-btn" type="button" aria-label="下一周" :disabled="offset >= 4" @click="go({ w: offset + 1 })">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
        <button v-if="offset !== 0" class="btn small ghost" type="button" @click="go({ w: 0 })">回到本周</button>
      </div>
      <div class="seg" role="group" aria-label="范围">
        <button type="button" :aria-pressed="scope === 'following'" @click="go({ scope: 'following' })">我追的剧</button>
        <button type="button" :aria-pressed="scope === 'all'" @click="go({ scope: 'all' })">全站更新</button>
      </div>
      <span class="grow" />
      <div class="legend" aria-label="图例">
        <span><i class="key updated" aria-hidden="true" />已更新 · 本站已采集</span>
        <span><i class="key aired" aria-hidden="true" />播出 · TMDB 排期</span>
        <span><i class="key expected" aria-hidden="true" />预计 · 按最近 4 周规律</span>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!week" class="empty">加载中…</p>
    <template v-else>
      <div v-if="empty" class="blank">
        <p>{{ scope === 'following' ? '这一周追的剧没有更新记录。' : '这一周没有更新记录。' }}</p>
        <p v-if="scope === 'following'" class="faint small">
          可以切到 <button type="button" class="link-btn" @click="go({ scope: 'all' })">全站更新</button> 看看这周都更新了什么。
        </p>
      </div>
      <ol class="days" :class="{ dim: loading }">
        <li v-for="d in week.days" :key="d.date" class="day" :class="{ today: d.today, past: isPast(d) }">
          <div class="day-head">
            <span class="num title-serif">{{ Number(d.date.slice(8, 10)) }}</span>
            <span class="day-label">
              <b>周{{ WEEKDAYS[d.weekday - 1] }}<template v-if="d.today"> · 今天</template></b>
              <span>{{ countLine(d) }}</span>
            </span>
          </div>
          <div class="entries">
            <RouterLink
              v-for="e in d.entries"
              :key="`${e.video.id}-${e.kind}`"
              :to="entryTo(e)"
              class="entry"
              :class="[e.kind, { fresh: isFresh(e, d), faded: isPast(d) && e.kind !== 'updated' }]"
            >
              <span class="thumb" :style="{ background: tint(e.video.id) }" aria-hidden="true">
                <img v-if="e.video.poster && !broken.has(e.video.id)" :src="e.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(e.video.id)" />
                <span v-else class="title-serif">{{ e.video.title.slice(0, 2) }}</span>
              </span>
              <span class="info">
                <span class="name">{{ e.video.title }}</span>
                <span class="line">{{ line(e) }}</span>
                <span class="tags">
                  <span class="tag">{{ tag(e, d) }}</span>
                  <span v-if="e.following && scope === 'all'" class="tag follow">在追</span>
                  {{ meta(e) }}
                </span>
              </span>
            </RouterLink>
            <span v-if="!d.entries.length" class="none">没有更新</span>
          </div>
        </li>
      </ol>
    </template>

    <p class="foot">
      更新记录从开始采集后累积；配置 TMDB 后可以看到未来的播出日期。<template v-if="user">时间按 <b class="mono">{{ user.timezone }}</b> 计算，可在 <RouterLink to="/account" class="foot-link">账号</RouterLink> 里修改时区。</template>
    </p>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
h1 { margin: 0; font-size: 32px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-2); }
.summary b { color: var(--accent); }
.small { font-size: 13px; }
.grow { flex: 1; }

.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; padding: 12px 16px; margin-bottom: 20px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.week-nav { display: flex; align-items: center; gap: 6px; }
.nav-btn { width: 38px; height: 38px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface-0); color: var(--text-2); cursor: pointer; display: grid; place-items: center; transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
.nav-btn:hover:not(:disabled) { border-color: var(--line-strong); background: var(--surface-2); color: var(--text); }
.nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.week-label { min-width: 170px; padding: 0 6px; display: grid; justify-items: center; line-height: 1.3; }
.week-label b { font-size: 15.5px; font-weight: 600; }
.week-label .mono { font-size: 12px; color: var(--text-3); }
.seg { display: flex; padding: 3px; border-radius: var(--radius); background: var(--surface-0); border: 1px solid var(--line); }
.seg button { height: 34px; padding: 0 14px; border-radius: 7px; border: 0; background: transparent; color: var(--text-2); font-size: 13px; cursor: pointer; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.seg button:hover { color: var(--text); }
.seg button[aria-pressed='true'] { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12px; color: var(--text-2); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.key { width: 14px; height: 10px; border-radius: 3px; }
.key.updated { background: var(--accent); }
.key.aired { border: 1px solid var(--ad); }
.key.expected { border: 1px dashed var(--text-3); }

.blank { padding: 18px 20px; margin-bottom: 16px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.blank p { margin: 0 0 4px; }
.link-btn { padding: 0; border: 0; background: none; color: var(--accent); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }

.days { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--rim); overflow: hidden; transition: opacity var(--t-mid) var(--ease); }
.days.dim { opacity: 0.55; }
.day { min-width: 0; min-height: 520px; display: flex; flex-direction: column; background: var(--surface); }
.day + .day { border-left: 1px solid var(--line-soft); }
.day.today { background: linear-gradient(180deg, rgb(242 166 59 / 0.08) 0%, var(--surface) 140px); box-shadow: inset 0 3px 0 var(--accent); }
.day-head { padding: 14px 14px 12px; display: flex; align-items: baseline; gap: 8px; border-bottom: 1px solid var(--line-soft); }
.num { font-size: 28px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
.day.past .num { color: var(--text-2); }
.day.today .num, .day.today .day-label b { color: var(--accent); }
.day-label { display: grid; line-height: 1.3; min-width: 0; }
.day-label b { font-size: 13px; color: var(--text-2); white-space: nowrap; font-weight: 600; }
.day-label span { font-size: 11px; color: var(--text-3); white-space: nowrap; }
.entries { padding: 10px; display: grid; gap: 8px; align-content: start; }
.none { padding: 8px 4px; font-size: 12px; color: var(--text-3); opacity: 0.65; }

.entry { display: flex; gap: 8px; padding: 7px; border-radius: var(--radius); border: 1px solid var(--line-soft); background: var(--surface-2); color: var(--text); min-width: 0; transition: border-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
.entry:hover { color: var(--text); border-color: var(--line-strong); transform: translateY(-1px); }
.entry.fresh { background: var(--accent-soft); border-color: var(--accent-border); }
.entry.fresh:hover { border-color: var(--accent); }
.entry.aired { background: transparent; border-color: rgb(130 159 255 / 0.42); }
.entry.expected { background: transparent; border: 1px dashed var(--line); }
.entry.faded { opacity: 0.6; }
.thumb { flex: 0 0 34px; height: 51px; border-radius: 5px; overflow: hidden; display: grid; place-items: center; font-size: 12px; color: rgb(255 255 255 / 0.65); }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.info { flex: 1; min-width: 0; display: grid; gap: 1px; align-content: start; }
.name { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.line { font-size: 11.5px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.entry.fresh .line { color: var(--accent); }
.entry.expected .line { color: var(--text-2); }
.tags { display: flex; flex-wrap: nowrap; align-items: center; gap: 3px; font-size: 10.5px; font-variant-numeric: tabular-nums; color: var(--text-3); white-space: nowrap; overflow: hidden; }
.tag { flex: none; padding: 0 4px; border-radius: 4px; line-height: 16px; background: var(--accent-soft); color: var(--accent); }
.entry.fresh .tag:first-child { background: var(--accent); color: var(--accent-ink); font-weight: 700; }
.entry.aired .tag:first-child { background: var(--ad-soft); color: var(--ad-text); }
.entry.expected .tag:first-child { background: var(--surface-2); color: var(--text-2); }
.tag.follow { background: var(--surface-2); color: var(--accent); }

.foot { margin: 18px 0 0; font-size: 13px; color: var(--text-3); }
.foot b { color: var(--text-2); font-weight: 400; }
.foot-link { color: var(--text-2); text-decoration: underline; text-underline-offset: 2px; }

@media (max-width: 1100px) {
  .days { grid-template-columns: minmax(0, 1fr); }
  .day { min-height: 0; display: grid; grid-template-columns: 120px minmax(0, 1fr); }
  .day + .day { border-left: 0; border-top: 1px solid #221f1c; }
  .day.today { box-shadow: inset 3px 0 0 var(--accent); }
  .day-head { border-bottom: 0; border-right: 1px solid #221f1c; align-items: flex-start; }
  .entries { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .toolbar { gap: 10px; }
  .week-nav { width: 100%; }
  .week-label { flex: 1; min-width: 0; }
  .legend { display: none; }
  .day { grid-template-columns: minmax(0, 1fr); }
  .day-head { border-right: 0; border-bottom: 1px solid #221f1c; padding: 10px 12px; }
  .day.past:not(.today) .entries:has(.none) { display: none; }
  .day.today { box-shadow: inset 0 3px 0 var(--accent); }
  .entries { grid-template-columns: minmax(0, 1fr); }
}
</style>
