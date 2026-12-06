<script setup lang="ts">
import type { CalendarDay, CalendarEntry, CalendarWeek } from '@vodhub/shared';
import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, isAbortError } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import { summarizeCalendarWeek, visibleCalendarDays } from '../lib/myPages.ts';
import { user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const week = ref<CalendarWeek | null>(null);
const error = ref('');
const loading = ref(false);
const broken = reactive(new Set<number>());

const selectedDate = ref<string | null>(null);
const hideEmpty = ref(true);

const scope = computed<'following' | 'all'>(() => (route.query.scope === 'all' ? 'all' : 'following'));
const offset = computed(() => {
  const n = Number(route.query.w ?? 0);
  return Number.isInteger(n) ? Math.max(-8, Math.min(4, n)) : 0;
});

watch(
  [scope, offset],
  async (_cur, _prev, onCleanup) => {
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    selectedDate.value = null;
    loading.value = true;
    error.value = '';
    try {
      const w = await api.calendar(scope.value, offset.value, ctrl.signal);
      if (!ctrl.signal.aborted) week.value = w;
    } catch (e) {
      if (!isAbortError(e)) error.value = (e as Error).message;
    } finally {
      if (!ctrl.signal.aborted) loading.value = false;
    }
  },
  { immediate: true },
);

const go = (patch: { scope?: 'following' | 'all'; w?: number }) => {
  const q = { scope: patch.scope ?? scope.value, w: patch.w ?? offset.value };
  void router.replace({
    query: { ...(q.scope === 'all' ? { scope: 'all' } : {}), ...(q.w ? { w: String(q.w) } : {}) },
  });
};

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const range = computed(() => {
  const d = week.value?.days;
  if (!d?.length) return '';
  const fmt = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
  return `${fmt(d[0]!.date)} – ${fmt(d[6]!.date)}`;
});
const weekLabel = computed(() =>
  offset.value === 0
    ? '本周'
    : offset.value === -1
      ? '上周'
      : offset.value === 1
        ? '下周'
        : offset.value < 0
          ? `${-offset.value} 周前`
          : `${offset.value} 周后`,
);

const days = computed(() => week.value?.days ?? []);
const allEmpty = computed(() => days.value.length > 0 && days.value.every((d) => d.entries.length === 0));
const summary = computed(() => summarizeCalendarWeek(days.value));
const shownDays = computed(() =>
  visibleCalendarDays(days.value, { selectedDate: selectedDate.value, hideEmpty: hideEmpty.value }),
);

const todayDate = computed(
  () => days.value.find((d) => d.today)?.date ?? (offset.value < 0 ? '9999-12-31' : '0000-01-01'),
);
const isPast = (d: CalendarDay) => d.date < todayDate.value;
const isFresh = (e: CalendarEntry, d: CalendarDay) => e.kind === 'updated' && d.today;

function toggleDay(date: string) {
  selectedDate.value = selectedDate.value === date ? null : date;
}

function dayNum(date: string) {
  return String(Number(date.slice(8, 10))).padStart(2, '0');
}

function monthDay(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

function epLine(e: CalendarEntry) {
  if (e.kind === 'updated') return e.ep ? `更新至第 ${e.ep} 集` : '有新集更新';
  if (e.kind === 'aired') return e.ep ? `第 ${e.ep} 集首播` : 'TMDB 播出';
  return e.ep ? `预计更新第 ${e.ep} 集` : '可能更新';
}

function tagLabel(e: CalendarEntry, d: CalendarDay) {
  if (isFresh(e, d)) return '今日新集';
  return { updated: '已更新', aired: 'TMDB 播出', expected: '规律预计' }[e.kind];
}

function tagClass(e: CalendarEntry, d: CalendarDay) {
  if (isFresh(e, d)) return 'fresh';
  return { updated: 'muted', aired: 'wait', expected: 'dashed' }[e.kind];
}

function metaText(e: CalendarEntry) {
  if (e.kind === 'updated') return e.time ? `${e.time} 采集` : '本站已采集';
  if (e.kind === 'aired') return 'TMDB 排期';
  return '近 4 周规律';
}

const entryTo = (e: CalendarEntry) => (e.kind === 'updated' ? `/play/${e.video.id}` : `/v/${e.video.id}`);
const countLine = (d: CalendarDay) =>
  d.entries.length ? `${d.entries.length} 部${isPast(d) || d.today ? '更新' : '排期'}` : '无更新';

const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340', '#3a2e33', '#22332e'];
const tint = (id: number) => TINTS[id % TINTS.length]!;
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">更新日历</h1>
        <span v-if="week" class="summary">
          <template v-if="summary.hasToday">今天 <b>{{ summary.freshToday }}</b> 部有新集 · </template>{{ summary.headline }}
        </span>
      </div>
      <MyTabs />
    </div>

    <div class="toolbar">
      <div class="toolbar-left">
        <div class="week-nav">
          <button class="nav-btn" type="button" aria-label="上一周" :disabled="offset <= -8" @click="go({ w: offset - 1 })">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="m15 6-6 6 6 6" />
            </svg>
          </button>
          <span class="week-readout">
            <b>{{ weekLabel }}</b>
            <span class="mono faint">{{ range }}</span>
          </span>
          <button class="nav-btn" type="button" aria-label="下一周" :disabled="offset >= 4" @click="go({ w: offset + 1 })">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </button>
          <button v-if="offset !== 0" class="btn small ghost" type="button" @click="go({ w: 0 })">回到本周</button>
        </div>

        <div class="seg" role="group" aria-label="范围">
          <button type="button" :class="{ on: scope === 'following' }" :aria-pressed="scope === 'following'" @click="go({ scope: 'following' })">
            我追的剧
          </button>
          <button type="button" :class="{ on: scope === 'all' }" :aria-pressed="scope === 'all'" @click="go({ scope: 'all' })">
            全站更新
          </button>
        </div>

        <button v-if="selectedDate" type="button" class="pill on" @click="selectedDate = null">查看整周</button>
      </div>

      <div class="toolbar-right">
        <div class="legend" aria-label="图例">
          <span><i class="swatch updated" aria-hidden="true" />已更新</span>
          <span><i class="swatch aired" aria-hidden="true" />TMDB 播出</span>
          <span><i class="swatch expected" aria-hidden="true" />规律预计</span>
        </div>
        <button type="button" class="pill" :class="{ on: hideEmpty }" :aria-pressed="hideEmpty" @click="hideEmpty = !hideEmpty">
          {{ hideEmpty ? '折叠无更日' : '显示无更日' }}
        </button>
      </div>
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-else-if="!week" class="empty">加载中…</p>

    <template v-else>
      <!-- Interactive 7-Day Index Strip (desktop capsules, mobile single-row strip) -->
      <div class="week-strip" :class="{ dim: loading }" role="tablist" aria-label="本周日期索引">
        <button
          v-for="d in days"
          :key="d.date"
          type="button"
          class="day-pill"
          :class="{ today: d.today, selected: selectedDate === d.date, empty: !d.entries.length }"
          :aria-selected="selectedDate === d.date"
          @click="toggleDay(d.date)"
        >
          <div class="dp-top">
            <span class="dp-wk">周{{ WEEKDAYS[d.weekday - 1] }}<em v-if="d.today" class="today-tag"> · 今天</em></span>
            <span class="dp-num title-serif">{{ dayNum(d.date) }}</span>
          </div>
          <div class="dp-bottom">
            <span class="dp-cnt">{{ countLine(d) }}</span>
            <span class="dp-dots" aria-hidden="true">
              <i v-for="(e, idx) in d.entries.slice(0, 4)" :key="`${e.video.id}-${idx}`" class="dp-dot" :class="e.kind" />
            </span>
          </div>
        </button>
      </div>

      <div v-if="allEmpty && !selectedDate" class="card blank">
        <p>{{ scope === 'following' ? '这一周在追的剧没有更新或排期。' : '这一周没有更新记录。' }}</p>
        <p v-if="scope === 'following'" class="faint small">
          可以切到 <button type="button" class="link-btn" @click="go({ scope: 'all' })">全站更新</button> 看看这周都更新了什么。
        </p>
      </div>

      <!-- Day-Grouped Screening Timeline -->
      <div v-else class="timeline" :class="{ dim: loading }">
        <template v-for="d in shownDays" :key="d.date">
          <div v-if="!d.entries.length" class="quiet-day" :class="{ focused: selectedDate === d.date }">
            <b class="mono">{{ monthDay(d.date) }}</b>
            <span>周{{ WEEKDAYS[d.weekday - 1] }}<template v-if="d.today"> · 今天</template></span>
            <span class="faint">· 这一天暂无更新或排期</span>
            <button v-if="selectedDate === d.date" type="button" class="link-btn ml-auto" @click="selectedDate = null">查看整周</button>
          </div>

          <section v-else class="day-band" :class="{ today: d.today, past: isPast(d) }">
            <div class="band-anchor">
              <span class="band-date title-serif">{{ dayNum(d.date) }}</span>
              <span class="band-wk">
                周{{ WEEKDAYS[d.weekday - 1] }}
                <span v-if="d.today" class="state-pill fresh">今天</span>
              </span>
              <span class="band-sub mono">{{ monthDay(d.date) }} · {{ d.entries.length }} 部</span>
            </div>

            <div class="band-cards">
              <article
                v-for="e in d.entries"
                :key="`${e.video.id}-${e.kind}-${e.ep ?? ''}`"
                class="cal-card"
                :class="[isFresh(e, d) ? 'fresh' : e.kind, { faded: isPast(d) && e.kind !== 'updated' }]"
              >
                <RouterLink :to="`/v/${e.video.id}`" class="thumb" :style="{ background: tint(e.video.id) }" :aria-label="`${e.video.title} 详情`">
                  <img v-if="e.video.poster && !broken.has(e.video.id)" :src="e.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(e.video.id)" />
                  <span v-else class="title-serif" aria-hidden="true">{{ e.video.title.slice(0, 2) }}</span>
                </RouterLink>

                <div class="cal-info">
                  <div class="cal-title-row">
                    <RouterLink :to="`/v/${e.video.id}`" class="cal-title" :title="e.video.title">{{ e.video.title }}</RouterLink>
                    <span v-if="e.following && scope === 'all'" class="state-pill fresh">在追</span>
                  </div>
                  <span class="cal-ep">{{ epLine(e) }}</span>
                  <div class="cal-meta">
                    <span class="state-pill" :class="tagClass(e, d)">{{ tagLabel(e, d) }}</span>
                    <span class="mono">{{ metaText(e) }}</span>
                  </div>
                </div>

                <RouterLink
                  :to="entryTo(e)"
                  class="btn small cal-cta"
                  :class="isFresh(e, d) ? 'primary' : e.kind === 'updated' ? '' : 'ghost'"
                >
                  {{ e.kind === 'updated' ? '▶ 播放' : '详情' }}
                </RouterLink>
              </article>
            </div>
          </section>
        </template>
      </div>
    </template>

    <p class="foot">
      更新记录从开始采集后累积；配置 TMDB 后自动补全未来播出日期。<template v-if="user">时间按 <b class="mono">{{ user.timezone }}</b> 计算，可在 <RouterLink to="/account" class="foot-link">账号</RouterLink> 中修改时区。</template>
    </p>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 30px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent-text); font-weight: 600; }
.small { font-size: 13px; }
.ml-auto { margin-left: auto; }

.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; }
.toolbar-left, .toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.week-nav { display: inline-flex; align-items: center; gap: 6px; }
.nav-btn {
  width: 34px;
  height: 34px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.nav-btn:hover:not(:disabled) { border-color: var(--line-strong); background: var(--surface-2); color: var(--text); }
.nav-btn:disabled { opacity: 0.38; cursor: not-allowed; }
.week-readout {
  height: 34px;
  padding: 0 11px;
  border-radius: var(--r-sm);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  gap: 2px;
}
.seg button {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }

.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.pill:hover { color: var(--text); border-color: var(--line); }
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }

.legend { display: inline-flex; align-items: center; gap: 14px; font-size: 12px; color: var(--text-3); }
.legend span { display: inline-flex; align-items: center; gap: 5px; }
.swatch { width: 9px; height: 9px; border-radius: 2.5px; display: inline-block; }
.swatch.updated { background: var(--accent); }
.swatch.aired { background: var(--ad-soft); border: 1.5px solid var(--ad); }
.swatch.expected { border: 1.5px dashed var(--text-3); }

/* 7-Day Interactive Index Strip */
.week-strip {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 18px;
  transition: opacity var(--t-fast) var(--ease);
}
.dim { opacity: 0.55; }
.day-pill {
  padding: 11px 12px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  text-align: left;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.day-pill:hover { border-color: var(--line-strong); background: var(--surface-2); }
.day-pill.today {
  border-color: var(--accent-border);
  background: linear-gradient(180deg, rgb(var(--accent-rgb) / 0.11), var(--surface) 78%);
}
.day-pill.selected { border-color: var(--accent-text); box-shadow: 0 0 0 1px var(--accent-border), var(--rim); }
.day-pill.empty { opacity: 0.56; }
.dp-top { display: flex; flex-direction: row-reverse; align-items: baseline; justify-content: space-between; gap: 6px; }
.dp-num { font-size: 22px; line-height: 1; font-variant-numeric: tabular-nums; }
.dp-wk { font-size: 12px; font-weight: 600; color: var(--text-2); }
.today-tag { font-style: normal; }
.day-pill.today .dp-num, .day-pill.today .dp-wk { color: var(--accent-text); }
.dp-bottom { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 16px; }
.dp-cnt { font-size: 11.5px; color: var(--text-3); }
.dp-dots { display: inline-flex; gap: 4px; align-items: center; }
.dp-dot { width: 6px; height: 6px; border-radius: 50%; }
.dp-dot.updated { background: var(--accent); }
.dp-dot.aired { background: var(--ad); }
.dp-dot.expected { border: 1px dashed var(--text-3); background: transparent; }

/* Blank & Quiet Days */
.blank { padding: 32px 24px; text-align: center; display: grid; gap: 6px; }
.blank p { margin: 0; }
.link-btn { padding: 0; border: 0; background: none; color: var(--accent-text); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }

.timeline { display: flex; flex-direction: column; gap: 14px; transition: opacity var(--t-fast) var(--ease); }
.quiet-day {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  font-size: 12.5px;
  color: var(--text-2);
}
.quiet-day.focused { padding: 16px 18px; border-color: var(--line); }

/* Day-Grouped Screening Band */
.day-band {
  display: grid;
  grid-template-columns: 118px minmax(0, 1fr);
  gap: 18px;
  padding: 16px 18px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
}
.day-band.today {
  border-color: var(--accent-border);
  background: linear-gradient(90deg, rgb(var(--accent-rgb) / 0.085), var(--surface) 38%);
}
.day-band.past { opacity: 0.9; }
.band-anchor {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 16px;
  border-right: 1px solid var(--line-soft);
}
.band-date { font-size: 28px; line-height: 1.05; font-variant-numeric: tabular-nums; }
.day-band.today .band-date { color: var(--accent-text); }
.band-wk { font-size: 13px; font-weight: 600; color: var(--text); display: inline-flex; align-items: center; gap: 6px; }
.band-sub { font-size: 11.5px; color: var(--text-3); margin-top: 2px; }

.band-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-content: start; }
.cal-card {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  transition: border-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.cal-card:hover { border-color: var(--line-strong); transform: translateY(-1px); }
.cal-card.fresh { background: rgb(var(--accent-rgb) / 0.1); border-color: var(--accent-border); }
.cal-card.aired { background: var(--surface-0); border-color: rgb(130 159 255 / 0.34); }
.cal-card.expected { background: transparent; border: 1px dashed var(--line); }
.cal-card.faded { opacity: 0.65; }

.thumb {
  flex: 0 0 48px;
  height: 72px;
  border-radius: 6px;
  overflow: hidden;
  display: grid;
  place-items: center;
  font-size: 13px;
  color: rgb(255 255 255 / 0.68);
}
.thumb img { width: 100%; height: 100%; object-fit: cover; }

.cal-info { flex: 1; min-width: 0; display: grid; gap: 4px; }
.cal-title-row { display: flex; align-items: center; gap: 7px; min-width: 0; }
.cal-title { font-size: 14.5px; font-weight: 700; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cal-ep { font-size: 12.5px; color: var(--text-2); }
.cal-card.fresh .cal-ep { color: var(--accent-text); font-weight: 600; }
.cal-meta { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--text-3); flex-wrap: wrap; }
.cal-cta { flex: none; }

.state-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.state-pill.fresh { background: var(--accent-soft); color: var(--accent-text); border: 1px solid var(--accent-border); }
.state-pill.muted { background: var(--surface-3); color: var(--text-2); border: 1px solid var(--line); }
.state-pill.wait { background: var(--ad-soft); color: var(--ad-text); border: 1px solid rgb(130 159 255 / 0.34); }
.state-pill.dashed { background: transparent; color: var(--text-3); border: 1px dashed var(--line-strong); }

.foot { margin: 20px 0 0; font-size: 13px; color: var(--text-3); }
.foot b { color: var(--text-2); font-weight: 500; }
.foot-link { color: var(--text-2); text-decoration: underline; text-underline-offset: 2px; }

@media (max-width: 960px) {
  .band-cards { grid-template-columns: minmax(0, 1fr); }
}

@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .legend { display: none; }
  .week-strip { gap: 5px; }
  .day-pill {
    padding: 7px 2px 6px;
    border-radius: 10px;
    align-items: center;
    gap: 3px;
  }
  .dp-top { flex-direction: column; align-items: center; gap: 2px; }
  .dp-wk { font-size: 10.5px; font-weight: 500; }
  .today-tag { display: none; }
  .dp-num { font-size: 16px; }
  .dp-cnt { display: none; }
  .dp-bottom { justify-content: center; min-height: 8px; }
  .dp-dot { width: 5px; height: 5px; }

  .day-band {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 13px 12px;
  }
  .band-anchor {
    flex-direction: row;
    align-items: baseline;
    gap: 8px;
    padding-right: 0;
    padding-bottom: 8px;
    border-right: 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .band-date { font-size: 20px; }
  .band-sub { margin-left: auto; margin-top: 0; }
  .thumb { flex-basis: 44px; height: 66px; }
}
</style>
