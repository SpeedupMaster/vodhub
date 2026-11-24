<script setup lang="ts">
import type { StatsRange, WatchStats } from '@vodhub/shared';
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import { WEEKDAYS, dateLong, daysBetween, dur, durText, monthDay, weekdayOf } from '../lib/duration.ts';

const route = useRoute();
const router = useRouter();

const RANGES: { value: StatsRange; label: string }[] = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
  { value: 365, label: '近一年' },
  { value: 0, label: '全部' },
];
const range = computed<StatsRange>(() => {
  const r = Number(route.query.range ?? 30);
  return (RANGES.find((x) => x.value === r)?.value ?? 30) as StatsRange;
});
const setRange = (r: StatsRange) => void router.replace({ query: r === 30 ? {} : { range: String(r) } });

const data = ref<WatchStats | null>(null);
/** 热力图总是画最近一年；范围不到一年时单独取一次 */
const yearData = ref<WatchStats | null>(null);
const loading = ref(false);
const error = ref('');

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

async function clearAll() {
  if (!confirm('清空你的全部观看统计？观看记录（看到哪一集）不受影响。这个操作不能撤销。')) return;
  try {
    await api.clearStats();
    yearData.value = null;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

// ---------------------------------------------------------------- 概览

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

const kpis = computed(() => {
  const d = data.value;
  if (!d) return [];
  const t = dur(d.totals.seconds);
  return [
    { label: '观看时长', value: t.n, unit: t.unit, sub: `平均每天 ${durText(perDay.value)}`, hot: true },
    { label: '看过的剧', value: String(d.totals.videos), unit: '部', sub: `${d.totals.episodes} 集，看完 ${d.totals.completed} 集` },
    { label: '有观看的天数', value: String(d.totals.activeDays), unit: '天', sub: `共 ${rangeDays.value} 天 · 看满 1 分钟才算` },
    { label: '连续观看', value: String(d.streak.current), unit: '天', sub: `最长连续 ${d.streak.longest} 天` },
  ];
});

/** 坐标轴上的短写：45m / 1.5h */
const short = (sec: number) => (sec < 3600 ? `${Math.round(sec / 60)}m` : `${+(sec / 3600).toFixed(1)}h`);

// ---------------------------------------------------------------- 柱状图（≤ 90 天按天，更长按月）

interface Col { key: string; seconds: number; label: string; aria: string; tip: string; now: boolean }
const byMonth = computed(() => !!data.value && (data.value.range === 0 || data.value.range > 90));
const cols = computed<Col[]>(() => {
  const d = data.value;
  if (!d) return [];
  if (!byMonth.value) {
    const n = d.daily.length;
    const every = n <= 7 ? 1 : n <= 31 ? 5 : 14;
    return d.daily.map((x, i) => {
      const now = x.date === d.today;
      const label = n <= 7 ? WEEKDAYS[weekdayOf(x.date)]! : now ? '今天' : (n - 1 - i) % every === 0 && n - 1 - i > 2 ? monthDay(x.date) : '';
      return { key: x.date, seconds: x.seconds, label, now, tip: dateLong(x.date), aria: `${dateLong(x.date)}：${x.seconds ? durText(x.seconds) : '没有观看'}` };
    });
  }
  const months = new Map<string, number>();
  for (const x of d.daily) months.set(x.date.slice(0, 7), (months.get(x.date.slice(0, 7)) ?? 0) + x.seconds);
  const thisMonth = d.today.slice(0, 7);
  return [...months].map(([m, s]) => {
    const name = `${Number(m.slice(5))}月`;
    const full = `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
    return { key: m, seconds: s, label: m === thisMonth ? '本月' : name, now: m === thisMonth, tip: full, aria: `${full}：${s ? durText(s) : '没有观看'}` };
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

/** y 轴：不到 2 小时用分钟，否则用小时，步长取 1 / 2 / 5 × 10ⁿ */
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
const barColor = (c: Col) => (c.now ? 'now' : c.seconds >= colAvg.value ? 'hi' : 'lo');

// 悬停 / 聚焦提示
const tip = reactive({ on: false, left: 0, top: 0, title: '', seconds: 0, where: '' as 'bars' | 'heat' | '' });
function showTip(e: Event, where: 'bars' | 'heat', title: string, seconds: number) {
  const el = e.currentTarget as HTMLElement;
  const box = el.closest('.plot') as HTMLElement | null;
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  Object.assign(tip, { on: true, where, title, seconds, left: Math.min(Math.max(r.left + r.width / 2 - b.left, 70), b.width - 70), top: r.top - b.top });
}
const hideTip = () => (tip.on = false);

// ---------------------------------------------------------------- 热力图（最近一年）

/** 色阶：0、<30 分钟、30–60 分钟、1–2 小时、2 小时以上 */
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
  const cells: ({ date: string; seconds: number; lv: number } | null)[] = [...Array(pad).fill(null), ...days.map((d) => ({ ...d, lv: level(d.seconds) }))];
  const cols = Math.ceil(cells.length / 7);
  const months: { col: number; text: string }[] = [];
  cells.forEach((c, i) => {
    if (c && c.date.endsWith('-01')) months.push({ col: Math.floor(i / 7) + 1, text: `${Number(c.date.slice(5, 7))}月` });
  });
  return { cells, months, cols, active: days.filter((d) => d.seconds >= 60).length };
});

/** 窄屏下热力图要横向滚动，默认滚到最右，先看到最近几周 */
const heatScroll = useTemplateRef<HTMLElement>('heatScroll');
watch(
  () => heat.value.cols,
  async () => {
    await nextTick();
    if (heatScroll.value) heatScroll.value.scrollLeft = heatScroll.value.scrollWidth;
  },
);

// ---------------------------------------------------------------- 最常看 / 分类 / 星期

const topMax = computed(() => Math.max(1, ...(data.value?.top.map((t) => t.seconds) ?? [1])));
const broken = reactive(new Set<number>());
const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340'];
const tint = (id: number) => TINTS[id % TINTS.length];

const CAT_COLORS = ['var(--accent)', '#7c9cff', '#5bc2a0', '#c79bf2', '#e8705f', '#b5ada3'];
const cats = computed(() => {
  const list = data.value?.categories ?? [];
  const total = Math.max(1, list.reduce((n, c) => n + c.seconds, 0));
  const main = list.slice(0, 5);
  const rest = list.slice(5).reduce((n, c) => n + c.seconds, 0);
  const rows = main.map((c) => ({ key: c.slug ?? c.name, name: c.name, seconds: c.seconds }));
  if (rest > 0) rows.push({ key: '_rest', name: '其他', seconds: rest });
  return rows.map((c, i) => ({ ...c, color: CAT_COLORS[c.key === '_rest' ? 5 : i] ?? '#6e675f', share: Math.round((c.seconds / total) * 100) }));
});

const wdMax = computed(() => Math.max(1, ...(data.value?.weekdays ?? [1])));
const wdBest = computed(() => {
  const w = data.value?.weekdays ?? [];
  const max = Math.max(0, ...w);
  return max > 0 ? WEEKDAYS[w.indexOf(max)] : '';
});
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">观看统计</h1>
        <span v-if="data" class="summary">只有你自己能看到 · 按 <span class="mono">{{ data.timezone }}</span> 计算日期</span>
      </div>
      <MyTabs />
    </div>

    <div class="filters">
      <div class="seg" role="group" aria-label="统计范围">
        <button v-for="r in RANGES" :key="r.value" type="button" :aria-pressed="range === r.value" @click="setRange(r.value)">{{ r.label }}</button>
      </div>
      <span class="grow" />
      <RouterLink v-if="hasAny" to="/stats/year" class="review">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z" /></svg>
        {{ year }} 年度回顾
      </RouterLink>
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <div v-else-if="data && !hasAny" class="panel blank">
      <p class="blank-title title-serif">还没有观看统计</p>
      <p class="faint small">从现在开始，播放时会按实际播放的时长记录（拖动进度条不算），每天、每部剧分开统计，只有你自己能看到。</p>
    </div>

    <div v-else-if="data" class="body" :class="{ stale: loading }">
      <ul class="kpis">
        <li v-for="k in kpis" :key="k.label" class="panel kpi">
          <span class="k-label">{{ k.label }}</span>
          <span class="k-value"><b class="title-serif" :class="{ hot: k.hot }">{{ k.value }}</b>{{ k.unit }}</span>
          <span class="k-sub">{{ k.sub }}</span>
        </li>
      </ul>

      <section class="panel sec" aria-labelledby="h-daily">
        <div class="sec-head">
          <h2 id="h-daily">{{ byMonth ? '每月观看时长' : '每天观看时长' }}</h2>
          <span class="faint small">{{ byMonth ? '最近一年' : colRange }}</span>
          <span class="grow" />
          <span class="avg-key"><i aria-hidden="true" />{{ byMonth ? '月均' : '日均' }} {{ durText(colAvg) }}</span>
        </div>
        <div class="plot" @pointerleave="hideTip">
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
                @pointerenter="showTip($event, 'bars', c.tip, c.seconds)"
                @focus="showTip($event, 'bars', c.tip, c.seconds)"
                @blur="hideTip"
              >
                <i :class="barColor(c)" :style="{ height: c.seconds ? `max(3px, ${(c.seconds / yAxis.top) * 100}%)` : '0' }" />
              </button>
            </div>
          </div>
          <div class="x-labels mono" :style="{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }" :class="{ dense: cols.length > 40 }" aria-hidden="true">
            <span v-for="c in cols" :key="c.key" :class="{ now: c.now }">{{ c.label }}</span>
          </div>
          <div v-if="tip.on && tip.where === 'bars'" class="tooltip" :style="{ left: `${tip.left}px` }" role="status">
            <b>{{ tip.seconds ? durText(tip.seconds) : '没有观看' }}</b>
            <span>{{ tip.title }}</span>
          </div>
        </div>
        <details class="table-view">
          <summary class="small">数据表</summary>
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

      <div class="two">
        <section class="panel sec" aria-labelledby="h-top">
          <h2 id="h-top">最常看的剧</h2>
          <p v-if="!data.top.length" class="faint small">这段时间没有观看记录。</p>
          <ol v-else class="top">
            <li v-for="(t, i) in data.top" :key="t.video.id" class="top-row" :class="{ first: i === 0 }">
              <span class="rank title-serif">{{ i + 1 }}</span>
              <RouterLink :to="`/v/${t.video.id}`" class="thumb" :style="{ background: tint(t.video.id) }" :aria-label="`${t.video.title} 详情`">
                <img v-if="t.video.poster && !broken.has(t.video.id)" :src="t.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(t.video.id)" />
                <span v-else class="title-serif" aria-hidden="true">{{ t.video.title.slice(0, 2) }}</span>
              </RouterLink>
              <div class="top-main">
                <div class="top-label">
                  <RouterLink :to="`/v/${t.video.id}`" class="name">{{ t.video.title }}</RouterLink>
                  <span class="val"><b>{{ durText(t.seconds) }}</b> · {{ t.episodes }} 集</span>
                </div>
                <div class="track" aria-hidden="true"><i :style="{ width: `${Math.max(2, (t.seconds / topMax) * 100)}%` }" /></div>
              </div>
            </li>
          </ol>
        </section>

        <div class="stack">
          <section class="panel sec" aria-labelledby="h-cat">
            <h2 id="h-cat">分类</h2>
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
          </section>

          <section class="panel sec grow-sec" aria-labelledby="h-wd">
            <div class="sec-head">
              <h2 id="h-wd">一周里哪天看得多</h2>
              <span v-if="wdBest" class="faint small">{{ wdBest }}最多</span>
            </div>
            <ul class="wd">
              <li v-for="(s, i) in data.weekdays" :key="i" :aria-label="`${WEEKDAYS[i]}：${durText(s)}`">
                <span class="mono wd-val">{{ s ? short(s) : '–' }}</span>
                <i :class="{ best: s > 0 && s === wdMax }" :style="{ height: `${Math.max(s > 0 ? 3 : 0, (s / wdMax) * 100)}%` }" aria-hidden="true" />
                <span class="wd-name">{{ WEEKDAYS[i] }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>

      <section class="panel sec" aria-labelledby="h-year">
        <div class="sec-head">
          <h2 id="h-year">最近一年</h2>
          <span class="faint small">每格一天，颜色越亮看得越久 · 当前连续 {{ data.streak.current }} 天，最长连续 {{ data.streak.longest }} 天</span>
        </div>
        <p v-if="!heat.cols" class="faint small">加载中…</p>
        <div v-else class="plot heat-box" @pointerleave="hideTip">
          <div ref="heatScroll" class="heat-scroll">
          <div class="heat-plot">
            <div class="months" :style="{ gridTemplateColumns: `repeat(${heat.cols}, 12px)` }" aria-hidden="true">
              <span v-for="m in heat.months" :key="m.col" :style="{ gridColumn: `${m.col} / span 3` }">{{ m.text }}</span>
            </div>
            <div class="heat-row">
              <div class="wd-labels" aria-hidden="true"><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
              <div class="heat" role="img" :aria-label="`最近一年每天的观看时长热力图，共 ${heat.active} 天有观看`">
                <span
                  v-for="(c, i) in heat.cells"
                  :key="i"
                  class="cell"
                  :class="c ? `lv${c.lv}` : 'pad'"
                  @pointerenter="c && showTip($event, 'heat', dateLong(c.date), c.seconds)"
                />
              </div>
            </div>
          </div>
          </div>
          <div v-if="tip.on && tip.where === 'heat'" class="tooltip" :style="{ left: `${tip.left}px`, top: `${tip.top - 52}px` }" role="status">
            <b>{{ tip.seconds ? durText(tip.seconds) : '没有观看' }}</b>
            <span>{{ tip.title }}</span>
          </div>
        </div>
        <div class="legend" aria-label="色阶">
          少
          <span v-for="(l, i) in LEVELS" :key="i" class="cell" :class="`lv${i}`" :title="l.label" />
          多
          <span class="legend-note">（{{ LEVELS.slice(1).map((l) => l.label).join(' / ') }}）</span>
        </div>
      </section>

      <div class="foot">
        <span class="grow">统计从 {{ data.since }} 开始，按实际播放时长记录，拖动进度条不算。删除观看记录不影响统计。</span>
        <a :href="api.statsCsvUrl" class="btn ghost small" download>导出 CSV</a>
        <button type="button" class="btn ghost small danger" @click="clearAll">清空统计</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
h1 { margin: 0; font-size: 32px; }
h2 { margin: 0; font-size: 18px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-2); }
.small { font-size: 13px; }
.grow { flex: 1; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--rim); }
.blank { padding: 48px 28px; text-align: center; }
.blank p { margin: 4px auto; max-width: 480px; }
.blank-title { font-size: 20px; }

.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 20px; }
.seg { display: flex; flex-wrap: wrap; padding: 3px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.seg button { height: 34px; padding: 0 14px; border-radius: 7px; border: 0; background: transparent; color: var(--text-2); font-size: 13px; cursor: pointer; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.seg button:hover { color: var(--text); }
.seg button[aria-pressed='true'] { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }
.review { height: 40px; padding: 0 18px; border-radius: 999px; border: 1px solid var(--accent-border); background: var(--accent-soft); color: var(--accent); font-size: 13.5px; font-weight: 600; display: inline-flex; align-items: center; gap: 8px; transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease); }
.review:hover { background: rgb(242 166 59 / 0.2); border-color: var(--accent); color: var(--accent-hover); }
.review:active { transform: scale(0.97); }

.body { display: grid; gap: 20px; transition: opacity var(--t-fast) var(--ease); }
.body.stale { opacity: 0.55; }

.kpis { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.kpi { padding: 20px 22px; display: grid; gap: 6px; transition: border-color var(--t-fast) var(--ease); }
.kpi:hover { border-color: var(--line-strong); }
.k-label { font-size: 13px; color: var(--text-2); }
.k-value { display: flex; align-items: baseline; gap: 6px; font-size: 15px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.k-value b { font-size: 42px; font-weight: 700; line-height: 1.1; color: var(--text); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.k-value b.hot { color: var(--accent); }
.k-sub { font-size: 12.5px; color: var(--text-3); }

.sec { padding: 22px 24px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0; align-content: start; }
.sec-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 16px; }
.avg-key { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-2); }
.avg-key i { width: 18px; border-top: 2px dashed var(--ad); }

/* 柱状图 */
.plot { position: relative; }
.chart { position: relative; height: 240px; margin-left: 40px; }
.gl { position: absolute; left: 0; right: 0; border-top: 1px solid var(--line-soft); pointer-events: none; }
.tick { position: absolute; left: -40px; top: -9px; width: 32px; text-align: right; font-size: 11px; color: var(--text-3); }
.avg-line { position: absolute; left: 0; right: 0; border-top: 2px dashed var(--ad); z-index: 1; pointer-events: none; }
.cols { position: absolute; inset: 0; display: grid; gap: 6px; align-items: end; }
.cols.dense { gap: 2px; }
.col { height: 100%; padding: 0; border: 0; background: transparent; cursor: default; display: flex; align-items: flex-end; justify-content: center; }
.col i { display: block; width: 100%; max-width: 48px; border-radius: 5px 5px 1px 1px; transition: height var(--t-mid) var(--ease), filter var(--t-fast) var(--ease); }
.col i.now { background: var(--accent); }
.col i.hi { background: color-mix(in srgb, var(--accent) 72%, transparent); }
.col i.lo { background: color-mix(in srgb, var(--accent) 36%, transparent); }
.col:hover i, .col:focus-visible i { filter: brightness(1.22); }
.col:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; border-radius: 4px; }
.x-labels { margin: 8px 0 0 40px; display: grid; gap: 6px; font-size: 11px; color: var(--text-3); }
.x-labels.dense { gap: 2px; }
.x-labels span { text-align: center; white-space: nowrap; overflow: visible; display: flex; justify-content: center; }
.x-labels .now { color: var(--accent); }
.tooltip { position: absolute; top: -8px; transform: translateX(-50%); display: grid; padding: 7px 11px; border-radius: var(--r-sm); background: var(--surface-3); border: 1px solid var(--line-strong); font-size: 12px; white-space: nowrap; pointer-events: none; box-shadow: var(--shadow-md); z-index: 3; }
.tooltip b { font-size: 14px; color: var(--text); }
.tooltip span { color: var(--text-2); }

.table-view summary { cursor: pointer; color: var(--text-3); width: max-content; }
.table-scroll { max-height: 260px; overflow-y: auto; margin-top: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-weight: 500; color: var(--text-2); padding: 6px 8px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--surface); }
td { padding: 5px 8px; border-bottom: 1px solid var(--line-soft); }
.num { text-align: right; }

/* 最常看 */
.two { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 20px; align-items: stretch; }
.stack { display: grid; gap: 20px; grid-template-rows: auto 1fr; min-width: 0; }
.top { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.top-row { display: flex; align-items: center; gap: 14px; }
.rank { flex: 0 0 28px; text-align: center; font-size: 24px; font-weight: 700; line-height: 1; color: var(--text-3); opacity: 0.6; font-variant-numeric: tabular-nums; }
.top-row.first .rank { color: var(--accent); opacity: 1; }
.thumb { flex: 0 0 40px; height: 60px; border-radius: 5px; overflow: hidden; display: grid; place-items: center; font-size: 12px; color: rgb(255 255 255 / 0.65); }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.top-main { flex: 1; min-width: 0; display: grid; gap: 6px; }
.top-label { display: flex; align-items: baseline; gap: 10px; }
.top-label .name { flex: 1; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.val { font-size: 13px; color: var(--text-2); white-space: nowrap; }
.val b { color: var(--text); }
.track { height: 6px; border-radius: 3px; background: #221f1c; overflow: hidden; }
.track i { display: block; height: 100%; border-radius: 3px; background: color-mix(in srgb, var(--accent) 50%, transparent); }
.top-row.first .track i { background: var(--accent); }

/* 分类 */
.cat-bar { display: flex; height: 14px; border-radius: 7px; overflow: hidden; gap: 2px; }
.cat-bar span { flex: 1 1 0; min-width: 3px; }
.cat-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; }
.cat-list li { display: flex; align-items: center; gap: 8px; font-size: 14px; min-width: 0; }
.cat-list i { flex: 0 0 10px; height: 10px; border-radius: 3px; }
.cat-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cat-share { font-size: 12px; color: var(--text-2); white-space: nowrap; }

/* 星期 */
.wd { list-style: none; margin: 0; padding: 0; min-height: 160px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 10px; }
.wd li { display: grid; grid-template-rows: auto 1fr auto; justify-items: center; gap: 6px; min-width: 0; }
.wd i { align-self: end; width: 100%; max-width: 36px; border-radius: 6px 6px 2px 2px; background: #4a443d; }
.wd i.best { background: var(--accent); }
.wd-val { font-size: 11px; color: var(--text-3); }
.wd-name { font-size: 13px; color: #d9d2c8; white-space: nowrap; }

/* 热力图 */
.heat-scroll { overflow-x: auto; padding-top: 4px; }
.heat-plot { width: max-content; }
.months { display: grid; margin-left: 24px; column-gap: 3px; height: 18px; font-size: 11px; color: var(--text-3); }
.months span { white-space: nowrap; }
.heat-row { display: flex; gap: 6px; }
.wd-labels { display: grid; grid-template-rows: repeat(7, 12px); row-gap: 3px; width: 18px; font-size: 10px; line-height: 12px; color: var(--text-3); }
.heat { display: grid; grid-auto-flow: column; grid-template-rows: repeat(7, 12px); grid-auto-columns: 12px; gap: 3px; }
.cell { display: block; width: 12px; height: 12px; border-radius: 3px; }
.heat .cell:not(.pad):hover { outline: 1px solid var(--text); }
.lv0 { background: #1d1a17; }
.lv1 { background: color-mix(in srgb, var(--accent) 25%, #131110); }
.lv2 { background: color-mix(in srgb, var(--accent) 45%, #131110); }
.lv3 { background: color-mix(in srgb, var(--accent) 70%, #131110); }
.lv4 { background: var(--accent); }
.pad { background: transparent; }
.legend { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; font-size: 12px; color: var(--text-3); }
.legend-note { margin-left: 8px; }

.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 13px; color: var(--text-3); }
.foot .grow { flex: 1 1 320px; }
.danger { color: #ff9c8c; }

@media (max-width: 1000px) {
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .kpis { gap: 10px; }
  .kpi { padding: 14px; }
  .k-value b { font-size: 32px; }
  .sec { padding: 18px 16px; }
  .chart { height: 180px; margin-left: 32px; }
  .tick { left: -34px; width: 28px; }
  .x-labels { margin-left: 32px; }
  .cols { gap: 3px; }
  .cols.dense, .x-labels.dense { gap: 1px; }
  .x-labels { gap: 3px; }
  .cat-list { grid-template-columns: minmax(0, 1fr); }
  .wd { gap: 6px; }
}
</style>
