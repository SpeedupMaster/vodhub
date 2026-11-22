<script setup lang="ts">
import type { StatsRange, WatchStats } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';

const route = useRoute();
const router = useRouter();

const RANGES: { value: StatsRange; label: string }[] = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 365, label: '一年' },
  { value: 0, label: '全部' },
];
const range = computed<StatsRange>(() => {
  const r = Number(route.query.range ?? 30);
  return (RANGES.find((x) => x.value === r)?.value ?? 30) as StatsRange;
});
const setRange = (r: StatsRange) => void router.replace({ query: r === 30 ? {} : { range: String(r) } });

const data = ref<WatchStats | null>(null);
const loading = ref(false);
const error = ref('');

async function load() {
  loading.value = true;
  error.value = '';
  try {
    data.value = await api.stats(range.value);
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
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

// ---------------------------------------------------------------- 格式化

/** 时长：不到 1 小时显示分钟，否则显示小时 */
function dur(sec: number): { n: string; unit: string } {
  if (sec < 3600) return { n: String(Math.round(sec / 60)), unit: '分钟' };
  const h = sec / 3600;
  return { n: h >= 100 ? String(Math.round(h)) : h.toFixed(1), unit: '小时' };
}
const durText = (sec: number) => {
  const d = dur(sec);
  return `${d.n} ${d.unit}`;
};

const WD = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const parse = (d: string) => new Date(`${d}T00:00:00Z`);
const weekdayOf = (d: string) => (parse(d).getUTCDay() + 6) % 7; // 0 = 周一
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const dateLong = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日 ${WD[weekdayOf(d)]}`;

const rangeDays = computed(() => {
  const d = data.value;
  if (!d) return 0;
  if (d.range > 0) return d.range;
  if (!d.since) return 0;
  return Math.round((parse(d.today).getTime() - parse(d.since).getTime()) / 86400_000) + 1;
});
const hasAny = computed(() => !!data.value?.since);
const perDay = computed(() => (data.value && rangeDays.value ? data.value.totals.seconds / rangeDays.value : 0));

// ---------------------------------------------------------------- 每日柱状图（≤ 90 天）

const showColumns = computed(() => !!data.value && data.value.range > 0 && data.value.range <= 90);

/** y 轴刻度：不到 2 小时用分钟，否则用小时，步长取 1 / 2 / 5 × 10ⁿ */
const yAxis = computed(() => {
  const max = Math.max(0, ...(data.value?.daily.map((d) => d.seconds) ?? [0]));
  const unit = max < 7200 ? 60 : 3600;
  const label = unit === 60 ? '分钟' : '小时';
  const v = Math.max(max / unit, unit === 60 ? 10 : 1);
  const raw = v / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(v / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push(Number(t.toFixed(6)));
  return { top: top * unit, ticks: ticks.map((t) => ({ value: t * unit, text: `${t}` })), label };
});

const xLabelEvery = computed(() => {
  const n = data.value?.daily.length ?? 0;
  return n <= 7 ? 1 : n <= 31 ? 7 : 14;
});
function xLabel(d: string, i: number, n: number) {
  if (n <= 7) return WD[weekdayOf(d)];
  return (n - 1 - i) % xLabelEvery.value === 0 ? md(d) : '';
}

// 悬停 / 聚焦提示
const tip = ref<{ left: number; date: string; seconds: number } | null>(null);
function showTip(e: Event, date: string, seconds: number) {
  const el = e.currentTarget as HTMLElement;
  const box = el.closest('.plot') as HTMLElement | null;
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  tip.value = { left: Math.min(Math.max(r.left + r.width / 2 - b.left, 70), b.width - 70), date, seconds };
}
const hideTip = () => (tip.value = null);

// ---------------------------------------------------------------- 热力图（一年 / 全部）

/** 色阶：0、<30 分钟、30–60 分钟、1–2 小时、2 小时以上 */
const LEVELS = [
  { max: 0, label: '没看' },
  { max: 1800, label: '不到 30 分钟' },
  { max: 3600, label: '30 分钟–1 小时' },
  { max: 7200, label: '1–2 小时' },
  { max: Infinity, label: '2 小时以上' },
];
const level = (s: number) => (s <= 0 ? 0 : LEVELS.findIndex((l, i) => i > 0 && s < l.max));
const heat = computed(() => {
  const days = data.value?.daily ?? [];
  if (!days.length) return { cells: [], months: [], cols: 0 };
  const pad = weekdayOf(days[0]!.date);
  const cells: ({ date: string; seconds: number; lv: number } | null)[] = [...Array(pad).fill(null), ...days.map((d) => ({ ...d, lv: level(d.seconds) }))];
  const cols = Math.ceil(cells.length / 7);
  const months: { col: number; text: string }[] = [];
  cells.forEach((c, i) => {
    if (c && c.date.endsWith('-01')) months.push({ col: Math.floor(i / 7) + 1, text: `${Number(c.date.slice(5, 7))}月` });
  });
  return { cells, months, cols };
});

// ---------------------------------------------------------------- 条形

const topMax = computed(() => Math.max(1, ...(data.value?.top.map((t) => t.seconds) ?? [1])));
const catTotal = computed(() => Math.max(1, data.value?.categories.reduce((n, c) => n + c.seconds, 0) ?? 1));
const catMax = computed(() => Math.max(1, ...(data.value?.categories.map((c) => c.seconds) ?? [1])));
const wdMax = computed(() => Math.max(1, ...(data.value?.weekdays ?? [1])));
const pct = (v: number, max: number) => `${Math.max(v > 0 ? 1.5 : 0, (v / max) * 100)}%`;
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">观看统计</h1>
      <MyTabs />
    </div>

    <div class="filters">
      <div class="chips" role="group" aria-label="统计范围">
        <button v-for="r in RANGES" :key="r.value" type="button" class="chip" :aria-pressed="range === r.value" @click="setRange(r.value)">
          {{ r.label }}
        </button>
      </div>
      <span v-if="data" class="faint small">按 <span class="mono">{{ data.timezone }}</span> 时区计算日期</span>
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <div v-else-if="data && !hasAny" class="card blank">
      <p>还没有观看统计。</p>
      <p class="faint small">从现在开始，播放时会按实际播放的时长记录（拖动进度条不算），每天、每部剧分开统计，只有你自己能看到。</p>
    </div>

    <div v-else-if="data" class="body" :class="{ stale: loading }">
      <!-- 概览 -->
      <ul class="kpis">
        <li class="card kpi">
          <span class="k-label">观看时长</span>
          <span class="k-value">{{ dur(data.totals.seconds).n }}<small>{{ dur(data.totals.seconds).unit }}</small></span>
          <span class="k-sub faint">平均每天 {{ durText(perDay) }}</span>
        </li>
        <li class="card kpi">
          <span class="k-label">看过的剧</span>
          <span class="k-value">{{ data.totals.videos }}<small>部</small></span>
          <span class="k-sub faint">{{ data.totals.episodes }} 集，看完 {{ data.totals.completed }} 集</span>
        </li>
        <li class="card kpi">
          <span class="k-label">有观看的天数</span>
          <span class="k-value">{{ data.totals.activeDays }}<small>天</small></span>
          <span class="k-sub faint">共 {{ rangeDays }} 天 · 看满 1 分钟才算</span>
        </li>
        <li class="card kpi">
          <span class="k-label">连续观看</span>
          <span class="k-value">{{ data.streak.current }}<small>天</small></span>
          <span class="k-sub faint">最长连续 {{ data.streak.longest }} 天</span>
        </li>
      </ul>

      <!-- 每天 -->
      <section class="card sec" aria-labelledby="h-daily">
        <div class="sec-head">
          <h2 id="h-daily">每天观看时长</h2>
          <span v-if="!showColumns" class="faint small">{{ data.range === 0 ? '最近一年' : '' }}</span>
        </div>

        <div v-if="showColumns" class="plot" @pointerleave="hideTip">
          <div class="y-unit faint">{{ yAxis.label }}</div>
          <div class="grid-lines" aria-hidden="true">
            <div v-for="t in yAxis.ticks" :key="t.value" class="gl" :style="{ bottom: `${(t.value / yAxis.top) * 100}%` }">
              <span class="tick mono">{{ t.text }}</span>
            </div>
          </div>
          <div class="cols" :class="{ dense: data.daily.length > 31 }">
            <button
              v-for="d in data.daily"
              :key="d.date"
              type="button"
              class="col"
              :class="{ today: d.date === data.today }"
              :aria-label="`${dateLong(d.date)}：${durText(d.seconds)}`"
              @pointerenter="showTip($event, d.date, d.seconds)"
              @focus="showTip($event, d.date, d.seconds)"
              @blur="hideTip"
            >
              <i :style="{ height: d.seconds ? `max(2px, ${(d.seconds / yAxis.top) * 100}%)` : '0' }" />
            </button>
          </div>
          <div class="x-labels" aria-hidden="true">
            <span v-for="(d, i) in data.daily" :key="d.date" class="xl">{{ xLabel(d.date, i, data.daily.length) }}</span>
          </div>
          <div v-if="tip" class="tooltip" :style="{ left: `${tip.left}px` }" role="status">
            <b>{{ durText(tip.seconds) }}</b>
            <span>{{ dateLong(tip.date) }}</span>
          </div>
        </div>

        <div v-else class="heat-wrap" @pointerleave="hideTip">
          <div class="plot heat-plot">
            <div class="months" :style="{ gridTemplateColumns: `repeat(${heat.cols}, minmax(0, 1fr))` }" aria-hidden="true">
              <span v-for="m in heat.months" :key="m.col" :style="{ gridColumn: `${m.col} / span 3` }">{{ m.text }}</span>
            </div>
            <div class="heat-row">
              <div class="wd-labels faint" aria-hidden="true"><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
              <div class="heat" :style="{ gridTemplateColumns: `repeat(${heat.cols}, minmax(0, 1fr))` }" role="img" :aria-label="`最近一年每天的观看时长热力图，共 ${data.totals.activeDays} 天有观看；详细数据见下方数据表`">
                <span
                  v-for="(c, i) in heat.cells"
                  :key="i"
                  class="cell"
                  :class="c ? `lv${c.lv}` : 'pad'"
                  @pointerenter="c && showTip($event, c.date, c.seconds)"
                />
              </div>
            </div>
            <div v-if="tip" class="tooltip" :style="{ left: `${tip.left}px` }" role="status">
              <b>{{ durText(tip.seconds) }}</b>
              <span>{{ dateLong(tip.date) }}</span>
            </div>
          </div>
          <div class="legend faint" aria-label="色阶">
            <span>少</span>
            <span v-for="(l, i) in LEVELS" :key="i" class="cell" :class="`lv${i}`" :title="l.label" />
            <span>多</span>
            <span class="legend-note">（{{ LEVELS.slice(1).map((l) => l.label).join(' / ') }}）</span>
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
        <!-- 最常看 -->
        <section class="card sec" aria-labelledby="h-top">
          <h2 id="h-top">最常看的剧</h2>
          <p v-if="!data.top.length" class="faint small">这段时间没有观看记录。</p>
          <ol v-else class="bars top">
            <li v-for="(t, i) in data.top" :key="t.video.id" class="bar-row">
              <span class="rank mono faint">{{ i + 1 }}</span>
              <div class="bar-main">
                <div class="bar-label">
                  <RouterLink :to="`/v/${t.video.id}`" class="name">{{ t.video.title }}</RouterLink>
                  <span class="val"><b>{{ durText(t.seconds) }}</b><span class="faint"> · {{ t.episodes }} 集</span></span>
                </div>
                <div class="track" aria-hidden="true"><i :style="{ width: pct(t.seconds, topMax) }" /></div>
              </div>
            </li>
          </ol>
        </section>

        <div class="stack">
          <!-- 分类 -->
          <section class="card sec" aria-labelledby="h-cat">
            <h2 id="h-cat">分类</h2>
            <p v-if="!data.categories.length" class="faint small">这段时间没有观看记录。</p>
            <ul v-else class="bars">
              <li v-for="c in data.categories" :key="c.slug ?? ''" class="bar-row">
                <div class="bar-main">
                  <div class="bar-label">
                    <span class="name">{{ c.name }}</span>
                    <span class="val"><b>{{ durText(c.seconds) }}</b><span class="faint"> · {{ Math.round((c.seconds / catTotal) * 100) }}%</span></span>
                  </div>
                  <div class="track" aria-hidden="true"><i :style="{ width: pct(c.seconds, catMax) }" /></div>
                </div>
              </li>
            </ul>
          </section>

          <!-- 星期 -->
          <section class="card sec" aria-labelledby="h-wd">
            <h2 id="h-wd">一周里哪天看得多</h2>
            <ul class="bars wd">
              <li v-for="(s, i) in data.weekdays" :key="i" class="wd-row">
                <span class="wd-name">{{ WD[i] }}</span>
                <div class="track" aria-hidden="true"><i :style="{ width: pct(s, wdMax) }" /></div>
                <span class="val mono">{{ durText(s) }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>

      <p class="foot faint small">
        统计从 {{ data.since }} 开始。删除观看记录不影响统计。
        <button type="button" class="btn ghost small danger" @click="clearAll">清空统计</button>
      </p>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
h2 { margin: 0; font-size: 16px; }
.small { font-size: 13px; }
.blank { padding: 28px; text-align: center; }
.blank p { margin: 4px 0; }

.filters { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text-2); cursor: pointer; font: inherit; font-size: 14px; }
.chip[aria-pressed='true'] { background: var(--surface-2); color: var(--accent); border-color: transparent; }

.body { display: grid; gap: 16px; transition: opacity 0.15s; }
.body.stale { opacity: 0.55; }

.kpis { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.kpi { padding: 16px 18px; display: grid; gap: 2px; }
.k-label { color: var(--text-2); font-size: 13px; }
.k-value { font-size: 30px; font-weight: 650; line-height: 1.25; color: var(--text); }
.k-value small { font-size: 14px; font-weight: 500; color: var(--text-2); margin-left: 4px; }
.k-sub { font-size: 12px; }

.sec { padding: 18px 20px; display: grid; gap: 14px; min-width: 0; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }

/* 柱状图 */
.plot { position: relative; }
.y-unit { font-size: 11px; margin-bottom: 4px; }
.grid-lines { position: absolute; left: 0; right: 0; top: 22px; height: 180px; pointer-events: none; }
.gl { position: absolute; left: 28px; right: 0; border-top: 1px solid var(--line); }
.tick { position: absolute; left: -28px; top: -8px; width: 22px; text-align: right; font-size: 11px; color: var(--text-3); }
.cols { height: 180px; margin-left: 28px; display: flex; align-items: flex-end; justify-content: space-between; gap: 2px; position: relative; }
.col { flex: 1 1 0; max-width: 24px; height: 100%; padding: 0; border: 0; background: none; display: flex; align-items: flex-end; justify-content: center; cursor: default; }
.col i { display: block; width: 100%; border-radius: 4px 4px 0 0; background: var(--accent); }
.col:hover i, .col:focus-visible i { filter: brightness(1.2); }
.col:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; border-radius: 4px; }
.col:not(:hover):not(.today) i { opacity: 0.88; }
.x-labels { margin-left: 28px; display: flex; justify-content: space-between; gap: 2px; margin-top: 6px; }
.xl { flex: 1 1 0; max-width: 24px; text-align: center; font-size: 11px; color: var(--text-3); white-space: nowrap; overflow: visible; display: flex; justify-content: center; }
.tooltip { position: absolute; top: 0; transform: translateX(-50%); display: grid; gap: 0; padding: 6px 10px; border-radius: 8px; background: #2a2622; border: 1px solid #3a352f; font-size: 12px; white-space: nowrap; pointer-events: none; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4); z-index: 2; }
.tooltip b { font-size: 14px; color: var(--text); }
.tooltip span { color: var(--text-2); }

/* 热力图 */
.heat-wrap { overflow-x: auto; display: grid; gap: 10px; }
.heat-plot { min-width: 640px; padding-top: 4px; }
.months { display: grid; margin-left: 22px; font-size: 11px; color: var(--text-3); height: 16px; }
.months span { white-space: nowrap; }
.heat-row { display: flex; gap: 4px; }
.wd-labels { display: grid; grid-template-rows: repeat(7, 1fr); width: 18px; font-size: 10px; align-items: center; }
.heat { flex: 1; display: grid; grid-template-rows: repeat(7, auto); grid-auto-flow: column; gap: 2px; }
.cell { display: block; aspect-ratio: 1; border-radius: 2px; }
.heat .cell:not(.pad):hover { outline: 1px solid var(--text); }
.lv0 { background: var(--surface-2); }
.lv1 { background: color-mix(in oklab, var(--accent) 28%, var(--surface)); }
.lv2 { background: color-mix(in oklab, var(--accent) 50%, var(--surface)); }
.lv3 { background: color-mix(in oklab, var(--accent) 74%, var(--surface)); }
.lv4 { background: var(--accent); }
.pad { background: transparent; }
.legend { display: flex; align-items: center; gap: 4px; font-size: 11px; flex-wrap: wrap; }
.legend .cell { width: 11px; }
.legend-note { margin-left: 6px; }

.table-view summary { cursor: pointer; color: var(--text-2); width: max-content; }
.table-scroll { max-height: 260px; overflow-y: auto; margin-top: 8px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-weight: 500; color: var(--text-2); padding: 6px 8px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--surface); }
td { padding: 5px 8px; border-bottom: 1px solid #221f1c; }
.num { text-align: right; }

/* 条形 */
.two { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 16px; align-items: start; }
.stack { display: grid; gap: 16px; min-width: 0; }
.bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.bar-row { display: flex; gap: 10px; align-items: flex-start; }
.rank { width: 18px; text-align: right; font-size: 13px; padding-top: 1px; }
.bar-main { flex: 1; min-width: 0; display: grid; gap: 5px; }
.bar-label { display: flex; justify-content: space-between; gap: 10px; font-size: 14px; }
.bar-label .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.val { flex: 0 0 auto; font-size: 13px; color: var(--text-2); }
.val b { color: var(--text); font-weight: 600; }
.track { height: 8px; border-radius: 0 4px 4px 0; background: var(--surface-2); overflow: hidden; }
.track i { display: block; height: 100%; border-radius: 0 4px 4px 0; background: var(--accent); }
.wd { gap: 8px; }
.wd-row { display: grid; grid-template-columns: 36px minmax(0, 1fr) 84px; align-items: center; gap: 10px; font-size: 13px; }
.wd-row .val { text-align: right; }

.foot { display: flex; align-items: center; justify-content: flex-end; gap: 12px; flex-wrap: wrap; margin: 0; }

@media (max-width: 860px) {
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two { grid-template-columns: 1fr; }
}
@media (max-width: 520px) {
  .k-value { font-size: 24px; }
  .cols.dense { gap: 1px; }
}
</style>
