<script setup lang="ts">
import type { StatsRange, WatchStats } from '@vodhub/shared';
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import { WEEKDAYS, dateLong, daysBetween, dur, durText, monthDay, weekdayOf } from '../lib/duration.ts';
import { buildCategoryShares, buildStatsInsight, selectTopShows, topShowSharePct } from '../lib/myPages.ts';

const route = useRoute();
const router = useRouter();

const RANGES: { value: StatsRange; label: string; short: string }[] = [
  { value: 7, label: '近 7 天', short: '7天' },
  { value: 30, label: '近 30 天', short: '30天' },
  { value: 90, label: '近 90 天', short: '90天' },
  { value: 365, label: '近一年', short: '一年' },
  { value: 0, label: '全部', short: '全部' },
];

const range = computed<StatsRange>(() => {
  const r = Number(route.query.range ?? 30);
  return (RANGES.find((x) => x.value === r)?.value ?? 30) as StatsRange;
});
const setRange = (r: StatsRange) => void router.replace({ query: r === 30 ? {} : { range: String(r) } });

const data = ref<WatchStats | null>(null);
const yearData = ref<WatchStats | null>(null);
const loading = ref(false);
const error = ref('');
const clearConfirmOpen = ref(false);
const clearing = ref(false);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    data.value = await api.stats(range.value);
    if (range.value === 365 || range.value === 0) yearData.value = null;
    else if (!yearData.value) yearData.value = await api.stats(365);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
watch(range, load, { immediate: true });

async function confirmClearAll() {
  clearing.value = true;
  try {
    await api.clearStats();
    yearData.value = null;
    clearConfirmOpen.value = false;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    clearing.value = false;
  }
}

// ---------------------------------------------------------------- 主数据带与洞察

const rangeDays = computed(() => {
  const d = data.value;
  if (!d) return 0;
  if (d.range > 0) return d.range;
  if (!d.since) return 0;
  return daysBetween(d.since, d.today) + 1;
});
const hasAny = computed(() => !!data.value?.since);
const perDay = computed(() => (data.value && rangeDays.value ? data.value.totals.seconds / rangeDays.value : 0));
const year = computed(() => data.value?.today.slice(0, 4) ?? '');
const totalDur = computed(() => (data.value ? dur(data.value.totals.seconds) : { n: '0', unit: '分钟' }));
const activePct = computed(() =>
  data.value && rangeDays.value ? Math.min(100, Math.round((data.value.totals.activeDays / rangeDays.value) * 100)) : 0,
);
const insight = computed(() => (data.value ? buildStatsInsight(data.value, rangeDays.value) : ''));
const rangeLabel = computed(() => RANGES.find((r) => r.value === range.value)?.label ?? '本周期');

const short = (sec: number) => (sec < 3600 ? `${Math.round(sec / 60)}m` : `${+(sec / 3600).toFixed(1)}h`);

// ---------------------------------------------------------------- 趋势柱状图

interface Col {
  key: string;
  seconds: number;
  label: string;
  aria: string;
  tip: string;
  now: boolean;
}
const byMonth = computed(() => !!data.value && (data.value.range === 0 || data.value.range > 90));
const cols = computed<Col[]>(() => {
  const d = data.value;
  if (!d) return [];
  if (!byMonth.value) {
    const n = d.daily.length;
    const every = n <= 7 ? 1 : n <= 31 ? 5 : 14;
    return d.daily.map((x, i) => {
      const now = x.date === d.today;
      const label =
        n <= 7
          ? WEEKDAYS[weekdayOf(x.date)]!
          : now
            ? '今天'
            : (n - 1 - i) % every === 0 && n - 1 - i > 2
              ? monthDay(x.date)
              : '';
      return {
        key: x.date,
        seconds: x.seconds,
        label,
        now,
        tip: dateLong(x.date),
        aria: `${dateLong(x.date)}：${x.seconds ? durText(x.seconds) : '没有观看'}`,
      };
    });
  }
  const months = new Map<string, number>();
  for (const x of d.daily) months.set(x.date.slice(0, 7), (months.get(x.date.slice(0, 7)) ?? 0) + x.seconds);
  const thisMonth = d.today.slice(0, 7);
  return [...months].map(([m, s]) => {
    const name = `${Number(m.slice(5))}月`;
    const full = `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
    return {
      key: m,
      seconds: s,
      label: m === thisMonth ? '本月' : name,
      now: m === thisMonth,
      tip: full,
      aria: `${full}：${s ? durText(s) : '没有观看'}`,
    };
  });
});

const colAvg = computed(() => {
  const c = cols.value;
  if (!c.length) return 0;
  return byMonth.value ? c.reduce((n, x) => n + x.seconds, 0) / c.length : perDay.value;
});
const colRange = computed(() => {
  const d = data.value;
  if (!d?.daily.length) return '';
  return `${monthDay(d.daily[0]!.date)} – 今天`;
});

const yAxis = computed(() => {
  const max = Math.max(0, ...cols.value.map((c) => c.seconds));
  const unit = max < 7200 ? 60 : 3600;
  const v = Math.max(max / unit, unit === 60 ? 10 : 1);
  const raw = v / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(v / step) * step;
  const ticks: { value: number; text: string }[] = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push({ value: t * unit, text: t ? short(t * unit) : '0' });
  return { top: top * unit, ticks };
});

const selectedBarKey = ref<string | null>(null);
const readoutText = ref('悬停或点击柱条与热力格查看单日详情');

watch(cols, (list) => {
  const last = list[list.length - 1];
  selectedBarKey.value = last?.key ?? null;
  readoutText.value = last ? `${last.tip} · ${last.seconds ? durText(last.seconds) : '未观看'}` : '悬停或点击柱条查看详情';
});

const barColor = (c: Col) =>
  selectedBarKey.value === c.key || c.now ? 'now' : c.seconds >= colAvg.value ? 'hi' : 'lo';

function pickBar(c: Col) {
  selectedBarKey.value = c.key;
  readoutText.value = `${c.tip} · ${c.seconds ? durText(c.seconds) : '未观看'}`;
}

function inspectHeat(date: string, seconds: number) {
  readoutText.value = `${dateLong(date)} · ${seconds ? durText(seconds) : '未观看'}`;
}

// ---------------------------------------------------------------- 最常看 / 分类 / 星期

const topExpanded = ref(false);
watch(range, () => {
  topExpanded.value = false;
});
const topPack = computed(() => selectTopShows(data.value?.top ?? [], { expanded: topExpanded.value }));
const topFirst = computed(() => topPack.value.first);
const topRest = computed(() => topPack.value.rest);
const topMax = computed(() => Math.max(1, topFirst.value?.seconds ?? 1));
const showDur = (sec: number) => (sec > 0 && sec < 60 ? '不到 1 分钟' : durText(sec));
const broken = reactive(new Set<number>());
const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340'];
const tint = (id: number) => TINTS[id % TINTS.length]!;

const cats = computed(() => buildCategoryShares(data.value?.categories ?? []));
const wdMax = computed(() => Math.max(1, ...(data.value?.weekdays ?? [1])));
const wdBest = computed(() => {
  const w = data.value?.weekdays ?? [];
  const max = Math.max(0, ...w);
  return max > 0 ? { day: WEEKDAYS[w.indexOf(max)]!, seconds: max } : null;
});

// ---------------------------------------------------------------- 热力图（最近一年）

const LEVELS = [
  { max: 0, label: '没看' },
  { max: 1800, label: '不到 30 分钟' },
  { max: 3600, label: '30 分钟–1 小时' },
  { max: 7200, label: '1–2 小时' },
  { max: Infinity, label: '2 小时以上' },
];
const level = (s: number) => (s <= 0 ? 0 : LEVELS.findIndex((l, i) => i > 0 && s < l.max));
const yearDaily = computed(() => {
  const d = data.value;
  if (!d) return [];
  return d.range === 365 || d.range === 0 ? d.daily : (yearData.value?.daily ?? []);
});
const heat = computed(() => {
  const days = yearDaily.value;
  if (!days.length) return { cells: [], months: [], cols: 0, active: 0 };
  const pad = weekdayOf(days[0]!.date);
  const cells: ({ date: string; seconds: number; lv: number } | null)[] = [
    ...Array(pad).fill(null),
    ...days.map((d) => ({ ...d, lv: level(d.seconds) })),
  ];
  const colsCount = Math.ceil(cells.length / 7);
  const months: { col: number; text: string }[] = [];
  cells.forEach((c, i) => {
    if (c && c.date.endsWith('-01')) months.push({ col: Math.floor(i / 7) + 1, text: `${Number(c.date.slice(5, 7))}月` });
  });
  return { cells, months, cols: colsCount, active: days.filter((d) => d.seconds >= 60).length };
});

const heatScroll = useTemplateRef<HTMLElement>('heatScroll');
watch(
  () => heat.value.cols,
  async () => {
    await nextTick();
    if (heatScroll.value) heatScroll.value.scrollLeft = heatScroll.value.scrollWidth;
  },
);
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">观看统计</h1>
        <span v-if="data" class="summary">仅自己可见 · 按 <span class="mono">{{ data.timezone }}</span> 记录实际播放时长</span>
      </div>
      <MyTabs />
    </div>

    <div class="toolbar">
      <div class="seg" role="group" aria-label="统计范围">
        <button
          v-for="r in RANGES"
          :key="r.value"
          type="button"
          :class="{ on: range === r.value }"
          :aria-pressed="range === r.value"
          @click="setRange(r.value)"
        >
          <span class="lbl-full">{{ r.label }}</span>
          <span class="lbl-short">{{ r.short }}</span>
        </button>
      </div>
      <span v-if="hasAny" class="readout mono" role="status">{{ readoutText }}</span>
      <RouterLink v-if="hasAny" to="/stats/year" class="mob-year-pill">✦ {{ year }} 年度回顾 →</RouterLink>
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <div v-else-if="data && !hasAny" class="panel blank">
      <p class="blank-title title-serif">还没有观看统计</p>
      <p class="faint small">播放时会按实际播放的时长记录（拖动进度条不算），每天、每部剧分开统计，只有你自己能看到。</p>
    </div>

    <div v-else-if="data" class="body" :class="{ stale: loading }">
      <!-- Hero Cinema Ledger Ribbon -->
      <section class="ledger" aria-label="观影概览">
        <div class="ledger-hero">
          <span class="lh-eyebrow">{{ rangeLabel }}总观看时长</span>
          <div class="lh-num">
            <b class="title-serif">{{ totalDur.n }}</b>
            <span>{{ totalDur.unit }}</span>
          </div>
          <span class="lh-insight">{{ insight }}</span>
        </div>

        <div class="ledger-stats">
          <div class="ledger-stat">
            <span class="ls-label">看过的剧</span>
            <div class="ls-val"><b class="title-serif">{{ data.totals.videos }}</b><span>部</span></div>
            <span class="ls-sub mono">{{ data.totals.episodes }} 集 · 看完 {{ data.totals.completed }} 集</span>
          </div>
          <div class="ledger-stat">
            <span class="ls-label">活跃天数</span>
            <div class="ls-val"><b class="title-serif">{{ data.totals.activeDays }}</b><span>天</span></div>
            <span class="ls-sub mono">共 {{ rangeDays }} 天 · 占比 {{ activePct }}%</span>
          </div>
          <div class="ledger-stat">
            <span class="ls-label">连续观看</span>
            <div class="ls-val"><b class="title-serif">{{ data.streak.current }}</b><span>天</span></div>
            <span class="ls-sub mono">最长连续 {{ data.streak.longest }} 天</span>
          </div>
        </div>

        <RouterLink to="/stats/year" class="ledger-ticket">
          <span class="lt-kicker">YEAR IN REVIEW</span>
          <span class="lt-title title-serif">{{ year }} 年度回顾 →</span>
          <span class="lt-sub">查看年度海报墙与首看记忆</span>
        </RouterLink>
      </section>

      <!-- Leading Visualization: Daily / Monthly Duration Chart -->
      <section class="panel sec" aria-labelledby="h-daily">
        <div class="sec-head">
          <h2 id="h-daily">
            {{ byMonth ? '每月观看时长' : '每天观看时长' }}
            <span class="sec-sub mono">{{ byMonth ? '最近一年' : colRange }}</span>
          </h2>
          <span class="avg-key"><i aria-hidden="true" />{{ byMonth ? '月均' : '日均' }} {{ durText(colAvg) }}</span>
        </div>

        <div class="plot">
          <div class="chart">
            <div v-for="t in yAxis.ticks" :key="t.value" class="gl" :style="{ bottom: `${(t.value / yAxis.top) * 100}%` }" aria-hidden="true">
              <span class="tick mono">{{ t.text }}</span>
            </div>
            <div v-if="colAvg > 0" class="avg-line" :style="{ bottom: `${(colAvg / yAxis.top) * 100}%` }" aria-hidden="true" />
            <div class="cols" :style="{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }" :class="{ dense: cols.length > 40 }">
              <button
                v-for="c in cols"
                :key="c.key"
                type="button"
                class="col"
                :aria-label="c.aria"
                @pointerenter="pickBar(c)"
                @focus="pickBar(c)"
                @click="pickBar(c)"
              >
                <i :class="barColor(c)" :style="{ height: c.seconds ? `max(3px, ${(c.seconds / yAxis.top) * 100}%)` : '0' }" />
              </button>
            </div>
          </div>
          <div class="x-labels mono" :style="{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }" :class="{ dense: cols.length > 40 }" aria-hidden="true">
            <span v-for="c in cols" :key="c.key" :class="{ now: c.now }">{{ c.label }}</span>
          </div>
        </div>

        <details class="table-view">
          <summary class="small">查看明细数据表</summary>
          <div class="table-scroll">
            <table>
              <thead><tr><th scope="col">日期</th><th scope="col" class="num">观看时长</th></tr></thead>
              <tbody>
                <tr v-for="d in [...data.daily].reverse().filter((x) => x.seconds > 0)" :key="d.date">
                  <td>{{ dateLong(d.date) }}</td>
                  <td class="num mono">{{ durText(d.seconds) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <!-- Asymmetric Editorial Split: Poster-Led Top Ranking + Merged Habits -->
      <div class="split">
        <section class="panel sec" aria-labelledby="h-top">
          <div class="sec-head">
            <h2 id="h-top">最常看的剧 <span class="sec-sub">按实际播放时长排序</span></h2>
            <span v-if="topPack.totalShownPool" class="mono faint small">Top {{ Math.min(topExpanded ? topPack.totalShownPool : 5, topPack.totalShownPool) }}</span>
          </div>
          <p v-if="!topFirst" class="faint small">这段时间没有观看记录。</p>
          <template v-else>
            <div class="top-hero">
              <span class="rank title-serif">01</span>
              <RouterLink :to="`/v/${topFirst.video.id}`" class="thumb lg" :style="{ background: tint(topFirst.video.id) }" :aria-label="`${topFirst.video.title} 详情`">
                <img v-if="topFirst.video.poster && !broken.has(topFirst.video.id)" :src="topFirst.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(topFirst.video.id)" />
                <span v-else class="title-serif" aria-hidden="true">{{ topFirst.video.title.slice(0, 2) }}</span>
              </RouterLink>
              <div class="top-main">
                <div class="top-label">
                  <RouterLink :to="`/v/${topFirst.video.id}`" class="name hero-name">{{ topFirst.video.title }}</RouterLink>
                  <span class="val mono"><b>{{ showDur(topFirst.seconds) }}</b> · {{ topFirst.episodes }} 集</span>
                </div>
                <span class="faint small">占本周期总时长 {{ topShowSharePct(topFirst.seconds, data.totals.seconds) }}% · 最近观看 {{ monthDay(topFirst.lastDay) }}</span>
                <div class="track" aria-hidden="true"><i style="width: 100%" /></div>
              </div>
            </div>

            <ol v-if="topRest.length" class="top" start="2">
              <li v-for="(t, idx) in topRest" :key="t.video.id" class="top-row">
                <span class="rank title-serif">{{ String(idx + 2).padStart(2, '0') }}</span>
                <RouterLink :to="`/v/${t.video.id}`" class="thumb" :style="{ background: tint(t.video.id) }" :aria-label="`${t.video.title} 详情`">
                  <img v-if="t.video.poster && !broken.has(t.video.id)" :src="t.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(t.video.id)" />
                  <span v-else class="title-serif" aria-hidden="true">{{ t.video.title.slice(0, 2) }}</span>
                </RouterLink>
                <div class="top-main">
                  <div class="top-label">
                    <RouterLink :to="`/v/${t.video.id}`" class="name">{{ t.video.title }}</RouterLink>
                    <span class="val mono"><b>{{ showDur(t.seconds) }}</b> · {{ t.episodes }} 集</span>
                  </div>
                  <div class="track" aria-hidden="true"><i :style="{ width: `${Math.max(3, (t.seconds / topMax) * 100)}%` }" /></div>
                </div>
              </li>
            </ol>

            <button
              v-if="topPack.hiddenCount > 0 || topExpanded"
              type="button"
              class="top-more"
              @click="topExpanded = !topExpanded"
            >
              {{ topExpanded ? '收起榜单' : `展开其余 ${topPack.hiddenCount} 部` }}
            </button>
          </template>
        </section>

        <section class="panel sec habits" aria-label="观影偏好与节律">
          <div class="habit-block">
            <div class="sec-head">
              <h2>分类偏好</h2>
              <span v-if="cats.length" class="faint small">共 {{ cats.length }} 类</span>
            </div>
            <p v-if="!cats.length" class="faint small">这段时间没有观看记录。</p>
            <template v-else>
              <div class="cat-bar" aria-hidden="true">
                <span v-for="c in cats" :key="c.key" :style="{ flexGrow: c.seconds, background: c.color }" />
              </div>
              <ul class="cat-list">
                <li v-for="c in cats" :key="c.key">
                  <i :style="{ background: c.color }" aria-hidden="true" />
                  <span class="cat-name">{{ c.name }}</span>
                  <span class="mono cat-share">{{ c.share }}% · {{ short(c.seconds) }}</span>
                </li>
              </ul>
            </template>
          </div>

          <div class="hairline" aria-hidden="true" />

          <div class="habit-block habit-grow">
            <div class="sec-head">
              <h2>一周观影节律</h2>
              <span v-if="wdBest" class="peak-note">{{ wdBest.day }}最多 · {{ short(wdBest.seconds) }}</span>
            </div>
            <ul class="wd">
              <li v-for="(s, i) in data.weekdays" :key="i" :aria-label="`${WEEKDAYS[i]}：${durText(s)}`">
                <span class="mono wd-val" :class="{ peak: s > 0 && s === wdMax }">{{ s ? short(s) : '–' }}</span>
                <i :class="{ best: s > 0 && s === wdMax }" :style="{ height: `${Math.max(s > 0 ? 4 : 0, (s / wdMax) * 100)}%` }" aria-hidden="true" />
                <span class="wd-name" :class="{ peak: s > 0 && s === wdMax }">{{ WEEKDAYS[i]!.replace('周', '') }}</span>
              </li>
            </ul>
          </div>
        </section>
      </div>

      <!-- Annual Activity Heatmap -->
      <section class="panel sec" aria-labelledby="h-year">
        <div class="sec-head">
          <h2 id="h-year">
            最近一年观影轨迹
            <span class="sec-sub">共 {{ heat.active }} 天有观看 · 当前连续 {{ data.streak.current }} 天，最长连续 {{ data.streak.longest }} 天</span>
          </h2>
          <div class="legend" aria-label="色阶">
            少
            <span v-for="(l, i) in LEVELS" :key="i" class="cell" :class="`lv${i}`" :title="l.label" />
            多
          </div>
        </div>
        <p v-if="!heat.cols" class="faint small">加载中…</p>
        <div v-else ref="heatScroll" class="heat-scroll">
          <div class="heat-plot">
            <div class="months mono" :style="{ gridTemplateColumns: `repeat(${heat.cols}, 13px)` }" aria-hidden="true">
              <span v-for="m in heat.months" :key="m.col" :style="{ gridColumn: `${m.col} / span 3` }">{{ m.text }}</span>
            </div>
            <div class="heat-row">
              <div class="wd-labels" aria-hidden="true"><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
              <div class="heat" role="img" :aria-label="`最近一年每天的观看时长热力图，共 ${heat.active} 天有观看`">
                <button
                  v-for="(c, i) in heat.cells"
                  :key="i"
                  type="button"
                  class="cell"
                  :class="c ? `lv${c.lv}` : 'pad'"
                  :disabled="!c"
                  :aria-label="c ? `${dateLong(c.date)}：${c.seconds ? durText(c.seconds) : '没有观看'}` : undefined"
                  @pointerenter="c && inspectHeat(c.date, c.seconds)"
                  @click="c && inspectHeat(c.date, c.seconds)"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="foot">
        <span class="grow">统计从 {{ data.since }} 开始，按实际播放时长记录（拖动进度条不算）；删除观看记录不影响统计。</span>
        <a :href="api.statsCsvUrl" class="btn ghost small" download>导出 CSV</a>
        <button type="button" class="btn ghost small danger" @click="clearConfirmOpen = true">清空统计</button>
      </div>
    </div>

    <!-- Inline Clear Stats Confirmation Modal (replaces native confirm()) -->
    <Teleport to="body">
      <div v-if="clearConfirmOpen" class="cd-backdrop" @click.self="clearConfirmOpen = false">
        <div class="cd-card" role="dialog" aria-modal="true" aria-labelledby="clear-title">
          <h2 id="clear-title" class="title-serif">清空全部观看统计？</h2>
          <p class="faint small" style="margin: 0">
            这会清除所有观看时长与连续天数记录，且无法撤销；观看记录（每部剧看到哪一集）不受影响。
          </p>
          <div class="cd-ops">
            <button type="button" class="btn ghost small" :disabled="clearing" @click="clearConfirmOpen = false">取消</button>
            <button type="button" class="btn small danger" :disabled="clearing" @click="confirmClearAll">
              {{ clearing ? '清空中…' : '确认清空' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 30px; }
h2 { margin: 0; font-size: 16.5px; display: inline-flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.small { font-size: 13px; }
.grow { flex: 1; }
.danger { color: var(--bad-text); }

.panel {
  background: var(--surface);
  border: 1px solid var(--line-soft);
  border-radius: var(--r-md);
  box-shadow: var(--rim);
}
.blank { padding: 48px 28px; text-align: center; }
.blank p { margin: 4px auto; max-width: 480px; }
.blank-title { font-size: 20px; }

.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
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
  height: 30px;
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
.lbl-short { display: none; }

.readout {
  font-size: 12px;
  color: var(--text-2);
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
}
.mob-year-pill {
  display: none;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 12.5px;
  font-weight: 600;
  align-items: center;
}

.body { display: grid; gap: 16px; transition: opacity var(--t-fast) var(--ease); }
.body.stale { opacity: 0.55; }

/* Hero Cinema Ledger Ribbon */
.ledger {
  display: grid;
  grid-template-columns: minmax(260px, 1.35fr) minmax(0, 2.2fr) auto;
  align-items: stretch;
  border-radius: var(--r-lg);
  background: linear-gradient(95deg, rgb(var(--accent-rgb) / 0.11) 0%, var(--surface) 38%);
  border: 1px solid var(--accent-border);
  box-shadow: var(--rim);
  overflow: hidden;
}
.ledger-hero { padding: 20px 24px; display: grid; gap: 4px; align-content: center; }
.lh-eyebrow { font-size: 12px; color: var(--text-2); }
.lh-num { display: flex; align-items: baseline; gap: 7px; }
.lh-num b { font-size: 42px; line-height: 1.05; color: var(--accent-text); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.lh-num span { font-size: 15px; color: var(--text-2); }
.lh-insight { font-size: 12.5px; color: var(--text-2); margin-top: 2px; }

.ledger-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.ledger-stat {
  padding: 18px 20px;
  border-left: 1px solid var(--line-soft);
  display: grid;
  gap: 4px;
  align-content: center;
}
.ls-label { font-size: 12px; color: var(--text-3); }
.ls-val { display: flex; align-items: baseline; gap: 5px; }
.ls-val b { font-size: 28px; line-height: 1.1; color: var(--text); font-variant-numeric: tabular-nums; }
.ls-val span { font-size: 13px; color: var(--text-2); }
.ls-sub { font-size: 11.5px; color: var(--text-3); }

.ledger-ticket {
  padding: 18px 20px;
  border-left: 1px dashed var(--accent-border);
  background: rgb(var(--accent-rgb) / 0.06);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
  min-width: 184px;
  transition: background-color var(--t-fast) var(--ease);
}
.ledger-ticket:hover { background: rgb(var(--accent-rgb) / 0.14); color: var(--text); }
.lt-kicker { font-size: 11px; color: var(--accent-text); font-weight: 600; letter-spacing: 0.04em; }
.lt-title { font-size: 16px; color: var(--text); }
.lt-sub { font-size: 11.5px; color: var(--text-2); }

/* Sections & Charts */
.sec { padding: 18px 22px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; align-content: start; }
.sec-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 14px; }
.sec-sub { font-size: 12.5px; font-weight: 400; color: var(--text-3); }
.avg-key { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: var(--text-2); }
.avg-key i { width: 16px; border-top: 1.5px dashed var(--ad); }

.plot { position: relative; }
.chart { position: relative; height: 196px; margin-left: 38px; }
.gl { position: absolute; left: 0; right: 0; border-top: 1px solid var(--line-soft); pointer-events: none; }
.tick { position: absolute; left: -38px; top: -8px; width: 30px; text-align: right; font-size: 11px; color: var(--text-3); }
.avg-line { position: absolute; left: 0; right: 0; border-top: 1.5px dashed var(--ad); z-index: 2; pointer-events: none; }
.cols { position: absolute; inset: 0; display: grid; gap: 5px; align-items: end; }
.cols.dense { gap: 2px; }
.col { height: 100%; padding: 0; border: 0; background: transparent; cursor: pointer; display: flex; align-items: flex-end; justify-content: center; }
.col i { display: block; width: 100%; max-width: 32px; border-radius: 4px 4px 1px 1px; transition: height var(--t-mid) var(--ease), filter var(--t-fast) var(--ease); }
.col i.now { background: var(--accent-text); }
.col i.hi { background: rgb(var(--accent-rgb) / 0.68); }
.col i.lo { background: rgb(var(--accent-rgb) / 0.28); }
.col:hover i, .col:focus-visible i { filter: brightness(1.24); }
.x-labels { margin: 7px 0 0 38px; display: grid; gap: 5px; font-size: 11px; color: var(--text-3); }
.x-labels.dense { gap: 2px; }
.x-labels span { text-align: center; white-space: nowrap; display: flex; justify-content: center; }
.x-labels .now { color: var(--accent-text); font-weight: 600; }

.table-view summary { cursor: pointer; color: var(--text-3); width: max-content; }
.table-scroll { max-height: 240px; overflow-y: auto; margin-top: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-weight: 500; color: var(--text-2); padding: 6px 8px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--surface); }
td { padding: 5px 8px; border-bottom: 1px solid var(--line-soft); }
.num { text-align: right; }

/* Asymmetric Split */
.split { display: grid; grid-template-columns: minmax(0, 1.38fr) minmax(0, 1fr); gap: 16px; align-items: stretch; }

.top-hero {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  max-width: 100%;
  padding: 12px 14px;
  border-radius: var(--r-sm);
  background: linear-gradient(90deg, rgb(var(--accent-rgb) / 0.1), var(--surface-0) 65%);
  border: 1px solid var(--accent-border);
}
.top-hero .rank { font-size: 28px; color: var(--accent-text); opacity: 1; }
.top-hero .track i { background: var(--accent-text); }

.top { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; min-width: 0; }
.top-row { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 4px 6px; border-radius: var(--r-sm); }
.top-row:hover { background: rgb(var(--ink-rgb) / 0.03); }
.rank { flex: 0 0 28px; text-align: center; font-size: 21px; line-height: 1; color: var(--text-3); opacity: 0.7; font-variant-numeric: tabular-nums; }
.thumb { flex: 0 0 38px; height: 57px; border-radius: 5px; overflow: hidden; display: grid; place-items: center; font-size: 12px; color: rgb(255 255 255 / 0.65); }
.thumb.lg { flex-basis: 56px; height: 84px; border-radius: 6px; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.top-main { flex: 1; min-width: 0; display: grid; gap: 5px; }
.top-label { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 10px; min-width: 0; }
.top-label .name { flex: 1; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top-label .hero-name { font-size: 15.5px; }
.val { font-size: 12.5px; color: var(--text-2); white-space: nowrap; }
.val b { color: var(--text); }
.track { height: 5px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.track i { display: block; height: 100%; border-radius: 99px; background: rgb(var(--accent-rgb) / 0.56); }

/* Merged Habits Panel */
.habits { display: flex; flex-direction: column; gap: 18px; }
.habit-block { display: grid; gap: 12px; flex: none; }
.habit-block.habit-grow { flex: 1; display: flex; flex-direction: column; }
.top-more {
  justify-self: center;
  height: 30px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-0);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.top-more:hover { border-color: var(--line-strong); color: var(--text); background: var(--surface-2); }
.hairline { height: 1px; background: var(--line-soft); }
.cat-bar { display: flex; height: 12px; border-radius: 6px; overflow: hidden; gap: 2px; }
.cat-bar span { flex: 1 1 0; min-width: 4px; }
.cat-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 16px; }
.cat-list li { display: flex; align-items: center; gap: 8px; font-size: 13px; min-width: 0; }
.cat-list i { flex: 0 0 9px; height: 9px; border-radius: 2.5px; }
.cat-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cat-share { font-size: 12px; color: var(--text-2); white-space: nowrap; }

.peak-note { font-size: 12.5px; color: var(--accent-text); font-weight: 600; }
.wd { list-style: none; margin: 0; padding: 0; flex: 1; min-height: 128px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 8px; }
.wd li { display: grid; grid-template-rows: auto 1fr auto; justify-items: center; gap: 5px; min-width: 0; }
.wd i { align-self: end; width: 100%; max-width: 28px; border-radius: 5px 5px 2px 2px; background: var(--surface-3); }
.wd i.best { background: var(--accent-text); }
.wd-val { font-size: 11px; color: var(--text-3); }
.wd-name { font-size: 12.5px; color: var(--text-2); white-space: nowrap; }
.wd-val.peak, .wd-name.peak { color: var(--accent-text); font-weight: 600; }

/* Heatmap */
.heat-scroll { overflow-x: auto; padding-top: 2px; }
.heat-plot { width: max-content; }
.months { display: grid; margin-left: 24px; column-gap: 3px; height: 18px; font-size: 11px; color: var(--text-3); }
.months span { white-space: nowrap; }
.heat-row { display: flex; gap: 6px; }
.wd-labels { display: grid; grid-template-rows: repeat(7, 13px); row-gap: 3px; width: 18px; font-size: 10.5px; line-height: 13px; color: var(--text-3); }
.heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 13px); grid-auto-columns: 13px; gap: 3px; }
.cell { display: block; width: 13px; height: 13px; padding: 0; border: 0; border-radius: 3px; cursor: pointer; }
.cell:disabled { cursor: default; }
.heat .cell:not(.pad):hover { outline: 1px solid var(--text); }
.lv0 { background: var(--surface-2); }
.lv1 { background: rgb(var(--accent-rgb) / 0.22); }
.lv2 { background: rgb(var(--accent-rgb) / 0.44); }
.lv3 { background: rgb(var(--accent-rgb) / 0.7); }
.lv4 { background: var(--accent-text); }
.pad { background: transparent; }
.legend { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-3); }

.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12.5px; color: var(--text-3); }
.foot .grow { flex: 1 1 320px; }

/* Clear Confirmation Dialog */
.cd-backdrop {
  position: fixed;
  inset: 0;
  z-index: 95;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.cd-card {
  width: min(380px, 100%);
  padding: 20px 22px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  display: grid;
  gap: 14px;
}
.cd-card h2 { font-size: 18px; }
.cd-ops { display: flex; justify-content: flex-end; gap: 8px; }

@media (max-width: 1080px) {
  .ledger { grid-template-columns: minmax(0, 1fr); }
  .ledger-stats { border-top: 1px solid var(--line-soft); }
  .ledger-stat:first-child { border-left: 0; }
  .ledger-ticket { border-left: 0; border-top: 1px dashed var(--accent-border); flex-direction: row; align-items: center; justify-content: space-between; }
  .split { grid-template-columns: minmax(0, 1fr); }
}

@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .lbl-full { display: none; }
  .lbl-short { display: inline; }
  .seg { width: 100%; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .seg button { padding: 0 4px; text-align: center; justify-content: center; }
  .readout { width: 100%; text-align: center; }
  .mob-year-pill { display: inline-flex; }
  .ledger-ticket { display: none; }
  .ledger-hero { padding: 14px 16px; }
  .lh-num b { font-size: 34px; }
  .ledger-stat { padding: 12px; }
  .ls-val b { font-size: 20px; }
  .ls-sub { display: none; }
  .sec { padding: 15px 14px; }
  .chart { height: 150px; margin-left: 30px; }
  .tick { left: -32px; width: 26px; }
  .x-labels { margin-left: 30px; }
  .top-hero { gap: 10px; padding: 11px 12px; }
  .top-hero .rank { font-size: 22px; flex-basis: 24px; }
  .thumb.lg { flex-basis: 46px; height: 69px; }
  .top-label { flex-wrap: wrap; }
  .top-label .name { flex: 1 1 100%; }
  .cat-list { grid-template-columns: minmax(0, 1fr); }
}
</style>
