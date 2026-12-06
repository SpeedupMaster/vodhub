<script setup lang="ts">
import type { YearReview } from '@vodhub/shared';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import PosterCard from '../components/PosterCard.vue';
import { dateLong, dur, durText } from '../lib/duration.ts';
import { CARD_H, CARD_W, drawYearCard } from '../lib/shareCard.ts';

const route = useRoute();
const data = ref<YearReview | null>(null);
const loading = ref(false);
const error = ref('');

const year = computed(() => (route.params.year ? Number(route.params.year) : undefined));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    data.value = await api.statsYear(year.value);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
watch(year, load, { immediate: true });

const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const empty = computed(() => !!data.value && data.value.totals.seconds === 0);
const hero = computed(() => dur(data.value?.totals.seconds ?? 0));
/** 相当于连续看了多少天（24 小时一天） */
const fullDays = computed(() => (data.value ? data.value.totals.seconds / 86400 : 0));

// 每月柱状图
const monthMax = computed(() => Math.max(1, ...(data.value?.monthly ?? [1])));
const monthAxis = computed(() => {
  const hours = monthMax.value / 3600;
  const unit = hours < 2 ? 60 : 3600;
  const v = Math.max(monthMax.value / unit, unit === 60 ? 10 : 1);
  const raw = v / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(v / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= top + 1e-9; t += step) ticks.push(Number(t.toFixed(6)));
  return {
    top: top * unit,
    ticks: ticks.map((t) => ({ value: t * unit, text: String(t) })),
    label: unit === 60 ? '分钟' : '小时',
  };
});
const tip = ref<{ left: number; month: number; seconds: number } | null>(null);
function showTip(e: Event, month: number, seconds: number) {
  const el = e.currentTarget as HTMLElement;
  const box = el.closest('.plot') as HTMLElement | null;
  if (!box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  tip.value = { left: Math.min(Math.max(r.left + r.width / 2 - b.left, 60), b.width - 60), month, seconds };
}
const hideTip = () => (tip.value = null);

const topMax = computed(() => Math.max(1, ...(data.value?.top.map((t) => t.seconds) ?? [1])));
const catTotal = computed(() => Math.max(1, data.value?.categories.reduce((n, c) => n + c.seconds, 0) ?? 1));
const pct = (v: number, max: number) => `${Math.max(v > 0 ? 1.5 : 0, (v / max) * 100)}%`;

// 分享图：在浏览器里画，不经过服务器
const shareDlg = ref<HTMLDialogElement | null>(null);
const card = ref<{ url: string; file: File } | null>(null);
const cardBusy = ref(false);
const cardError = ref('');
const canShareFile = ref(false);
function dropCard() {
  if (card.value) URL.revokeObjectURL(card.value.url);
  card.value = null;
}
async function openShare() {
  if (!data.value) return;
  cardBusy.value = true;
  cardError.value = '';
  dropCard();
  shareDlg.value?.showModal();
  try {
    const blob = await drawYearCard(data.value);
    const file = new File([blob], `vodhub-${data.value.year}.png`, { type: 'image/png' });
    card.value = { url: URL.createObjectURL(blob), file };
    canShareFile.value = !!navigator.canShare?.({ files: [file] });
  } catch (e) {
    cardError.value = (e as Error).message;
  } finally {
    cardBusy.value = false;
  }
}
async function shareCard() {
  if (!card.value) return;
  try {
    await navigator.share({ files: [card.value.file], title: `${data.value?.year} 年度回顾` });
  } catch {
    // 用户取消分享
  }
}
onBeforeUnmount(dropCard);
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">{{ data ? `${data.year} 年度回顾` : '年度回顾' }}</h1>
      <MyTabs />
    </div>

    <div class="filters">
      <RouterLink to="/stats" class="back small">← 观看统计</RouterLink>
      <button v-if="data && !empty" type="button" class="btn small share-btn" @click="openShare">生成分享图</button>
      <nav v-if="data && data.years.length > 1" class="chips" aria-label="年份">
        <RouterLink
          v-for="y in data.years"
          :key="y"
          :to="`/stats/year/${y}`"
          class="chip"
          :aria-current="y === data.year ? 'page' : undefined"
        >
          {{ y }}
        </RouterLink>
      </nav>
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <div v-else-if="data && empty" class="card blank">
      <p>{{ data.year }} 年还没有观看统计。</p>
      <p class="faint small">统计从 M7 版本开始记录，播放时自动累计。</p>
    </div>

    <div v-else-if="data" class="body" :class="{ stale: loading }">
      <section class="card hero" aria-labelledby="h-hero">
        <h2 id="h-hero" class="sr-only">总览</h2>
        <p class="hero-lead faint">{{ data.year }} 年，你一共看了</p>
        <p class="hero-num">{{ hero.n }}<small>{{ hero.unit }}</small></p>
        <p class="hero-sub">
          <template v-if="fullDays >= 1">相当于不吃不睡连看 {{ fullDays.toFixed(1) }} 天。</template>
          {{ data.totals.videos }} 部剧、{{ data.totals.episodes }} 集，其中 {{ data.newShows }} 部是今年开始看的。
        </p>
      </section>

      <ul class="kpis">
        <li class="card kpi">
          <span class="k-label">看完的集</span>
          <span class="k-value">{{ data.totals.completed }}<small>集</small></span>
        </li>
        <li class="card kpi">
          <span class="k-label">有观看的天数</span>
          <span class="k-value">{{ data.totals.activeDays }}<small>天</small></span>
        </li>
        <li class="card kpi">
          <span class="k-label">最长连续观看</span>
          <span class="k-value">{{ data.longestStreak }}<small>天</small></span>
        </li>
        <li class="card kpi">
          <span class="k-label">看得最多的一天</span>
          <span class="k-value small-v">{{ data.busiestDay ? durText(data.busiestDay.seconds) : '—' }}</span>
          <span v-if="data.busiestDay" class="k-sub faint">{{ dateLong(data.busiestDay.date) }}</span>
        </li>
      </ul>

      <section class="card sec" aria-labelledby="h-month">
        <div class="sec-head">
          <h2 id="h-month">每月观看时长</h2>
          <span v-if="data.busiestMonth" class="faint small">{{ data.busiestMonth }} 月看得最多</span>
        </div>
        <div class="plot" @pointerleave="hideTip">
          <div class="y-unit faint">{{ monthAxis.label }}</div>
          <div class="grid-lines" aria-hidden="true">
            <div v-for="t in monthAxis.ticks" :key="t.value" class="gl" :style="{ bottom: `${(t.value / monthAxis.top) * 100}%` }">
              <span class="tick mono">{{ t.text }}</span>
            </div>
          </div>
          <div class="cols">
            <button
              v-for="(s, i) in data.monthly"
              :key="i"
              type="button"
              class="col"
              :aria-label="`${MONTHS[i]}：${durText(s)}`"
              @pointerenter="showTip($event, i + 1, s)"
              @focus="showTip($event, i + 1, s)"
              @blur="hideTip"
            >
              <i :style="{ height: s ? `max(2px, ${(s / monthAxis.top) * 100}%)` : '0' }" />
            </button>
          </div>
          <div class="x-labels" aria-hidden="true">
            <span v-for="m in MONTHS" :key="m" class="xl">{{ m }}</span>
          </div>
          <div v-if="tip" class="tooltip" :style="{ left: `${tip.left}px` }" role="status">
            <b>{{ durText(tip.seconds) }}</b>
            <span>{{ data.year }} 年 {{ tip.month }} 月</span>
          </div>
        </div>
        <details class="table-view">
          <summary class="small">数据表</summary>
          <table>
            <thead><tr><th scope="col">月份</th><th scope="col" class="num">观看时长</th></tr></thead>
            <tbody>
              <tr v-for="(s, i) in data.monthly" :key="i">
                <td>{{ MONTHS[i] }}</td>
                <td class="num mono">{{ durText(s) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
      </section>

      <div class="two">
        <section class="card sec" aria-labelledby="h-top">
          <h2 id="h-top">年度最常看</h2>
          <ol class="bars">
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
          <section v-if="data.firstWatch" class="card sec first" aria-labelledby="h-first">
            <h2 id="h-first">今年看的第一部</h2>
            <div class="first-body">
              <div class="first-poster"><PosterCard :video="data.firstWatch.video" /></div>
              <p class="faint small">{{ dateLong(data.firstWatch.date) }}</p>
            </div>
          </section>

          <section class="card sec" aria-labelledby="h-cat">
            <h2 id="h-cat">分类</h2>
            <ul class="bars">
              <li v-for="c in data.categories" :key="c.slug ?? ''" class="bar-row">
                <div class="bar-main">
                  <div class="bar-label">
                    <span class="name">{{ c.name }}</span>
                    <span class="val"><b>{{ Math.round((c.seconds / catTotal) * 100) }}%</b><span class="faint"> · {{ durText(c.seconds) }}</span></span>
                  </div>
                  <div class="track" aria-hidden="true"><i :style="{ width: pct(c.seconds, catTotal) }" /></div>
                </div>
              </li>
            </ul>
          </section>
        </div>
      </div>

      <p class="foot faint small">日期按 <span class="mono">{{ data.timezone }}</span> 时区计算。</p>
    </div>

    <dialog ref="shareDlg" class="share-dlg" aria-labelledby="share-title" @close="dropCard">
      <form method="dialog" class="share-body">
        <h2 id="share-title">分享图</h2>
        <p class="faint small">只包含时长、数字和片名，不含用户名。</p>
        <div class="share-preview" :style="{ aspectRatio: `${CARD_W} / ${CARD_H}` }">
          <img v-if="card" :src="card.url" :alt="`${data?.year} 年度回顾分享图`" />
          <p v-else-if="cardError" class="error-box" role="alert">{{ cardError }}</p>
          <p v-else class="faint small" role="status">{{ cardBusy ? '正在生成…' : '' }}</p>
        </div>
        <div class="share-ops">
          <button type="submit" class="btn ghost small">关闭</button>
          <button v-if="card && canShareFile" type="button" class="btn small" @click="shareCard">分享…</button>
          <a v-if="card" class="btn primary small" :href="card.url" :download="card.file.name">保存图片</a>
        </div>
      </form>
    </dialog>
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
.share-btn { margin-left: auto; }
.share-dlg { width: min(440px, calc(100vw - 32px)); padding: 0; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--surface); box-shadow: var(--shadow-lg), var(--rim); color: var(--text); }
.share-dlg::backdrop { background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); }
.share-body { padding: 22px; display: grid; gap: 14px; }
.share-body p { margin: 0; }
.share-preview { position: relative; width: 100%; max-height: 62vh; display: grid; place-items: center; border-radius: var(--radius); overflow: hidden; background: var(--bg); border: 1px solid var(--line-soft); }
.share-preview img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; }
.share-ops { display: flex; justify-content: flex-end; gap: 8px; }
.back { color: var(--text-2); min-height: 36px; display: inline-flex; align-items: center; }
.back:hover { color: var(--accent-text); }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); color: var(--text-2); font-size: 14px; font-variant-numeric: tabular-nums; }
.chip[aria-current='page'] { background: var(--accent-soft); color: var(--accent-text); border-color: var(--accent-border); font-weight: 600; }

.body { display: grid; gap: 18px; transition: opacity var(--t-fast) var(--ease); }
.body.stale { opacity: 0.55; }

.hero {
  position: relative;
  overflow: hidden;
  padding: 34px 32px 32px;
  display: grid;
  gap: 6px;
  border-radius: var(--r-lg);
  background: radial-gradient(ellipse 65% 90% at 92% 0%, rgb(var(--accent-rgb) / 0.12), transparent 70%), var(--surface);
}
.hero p { margin: 0; }
.hero-lead { font-size: 15px; }
.hero-num { font-family: var(--serif); font-size: 64px; line-height: 1.08; color: var(--accent-text); font-weight: 700; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.hero-num small { font-family: var(--sans); font-size: 18px; color: var(--text-2); margin-left: 8px; font-weight: 500; }
.hero-sub { color: var(--text-2); font-size: 15px; line-height: 1.7; max-width: 620px; }

.kpis { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
.kpi { padding: 18px 20px; display: grid; gap: 3px; align-content: start; border-radius: var(--r-md); }
.k-label { color: var(--text-2); font-size: 13px; }
.k-value { font-size: 32px; font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; }
.k-value.small-v { font-size: 24px; }
.k-value small { font-size: 14px; font-weight: 500; color: var(--text-2); margin-left: 4px; }
.k-sub { font-size: 12px; }

.sec { padding: 20px 22px; display: grid; gap: 14px; min-width: 0; align-content: start; border-radius: var(--r-md); }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }

.plot { position: relative; }
.y-unit { font-size: 11px; margin-bottom: 4px; }
.grid-lines { position: absolute; left: 0; right: 0; top: 22px; height: 180px; pointer-events: none; }
.gl { position: absolute; left: 34px; right: 0; border-top: 1px solid var(--line); }
.tick { position: absolute; left: -34px; top: -8px; width: 28px; text-align: right; font-size: 11px; color: var(--text-3); }
.cols { height: 180px; margin-left: 34px; display: flex; align-items: flex-end; justify-content: space-around; gap: 2px; }
.col { flex: 1 1 0; max-width: 24px; height: 100%; padding: 0; border: 0; background: none; display: flex; align-items: flex-end; cursor: default; }
.col i { display: block; width: 100%; border-radius: 4px 4px 0 0; background: var(--accent-text); opacity: 0.88; }
.col:hover i, .col:focus-visible i { opacity: 1; filter: brightness(1.15); }
.col:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; border-radius: 4px; }
.x-labels { margin-left: 34px; display: flex; justify-content: space-around; gap: 2px; margin-top: 6px; }
.xl { flex: 1 1 0; max-width: 24px; display: flex; justify-content: center; font-size: 11px; color: var(--text-3); white-space: nowrap; }
.tooltip { position: absolute; top: 0; transform: translateX(-50%); display: grid; padding: 6px 10px; border-radius: 8px; background: var(--surface-3); border: 1px solid var(--line-strong); font-size: 12px; white-space: nowrap; pointer-events: none; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4); z-index: 2; }
.tooltip b { font-size: 14px; color: var(--text); }
.tooltip span { color: var(--text-2); }

.table-view summary { cursor: pointer; color: var(--text-2); width: max-content; }
table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
th { text-align: left; font-weight: 500; color: var(--text-2); padding: 6px 8px; border-bottom: 1px solid var(--line); }
td { padding: 5px 8px; border-bottom: 1px solid var(--line-soft); }
.num { text-align: right; }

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
.track i { display: block; height: 100%; border-radius: 0 4px 4px 0; background: var(--accent-text); }

.first-body { display: flex; gap: 14px; align-items: flex-end; }
.first-poster { width: 120px; flex: 0 0 auto; }
.first-body p { margin: 0; }

.foot { margin: 0; text-align: right; }

@media (max-width: 860px) {
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two { grid-template-columns: 1fr; }
  .hero-num { font-size: 48px; }
}
</style>
