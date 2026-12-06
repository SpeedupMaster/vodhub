<script setup lang="ts">
import type { CalendarDay, CalendarEntry, FollowingData, FollowItem } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../api.ts';
import EpisodeWindow from '../components/following/EpisodeWindow.vue';
import FollowBottomSheet from '../components/following/FollowBottomSheet.vue';
import ReserveModal from '../components/following/ReserveModal.vue';
import MyTabs from '../components/MyTabs.vue';
import { progressBars, totalEpsOf } from '../lib/followWindow.ts';
import { ago } from '../lib/time.ts';

const data = ref<FollowingData | null>(null);
const days = ref<CalendarDay[]>([]);
const error = ref('');
const kwError = ref('');
const brokenPosters = ref(new Set<number>());
const markingIds = ref(new Set<number>());
const notifyBusy = ref(new Set<number>());
const reserveOpen = ref(false);
const gridPopId = ref<number | null>(null);
const gridPopAlign = ref({ right: false, down: false });
const sheetVideoId = ref<number | null>(null);
const isMobile = ref(false);

function updateViewport() {
  isMobile.value = window.matchMedia('(max-width: 640px)').matches;
}

onMounted(async () => {
  updateViewport();
  window.addEventListener('resize', updateViewport);
  document.addEventListener('mousedown', onDocClick);
  window.addEventListener('keydown', onKeydown);
  try {
    data.value = await api.following();
  } catch (e) {
    error.value = (e as Error).message;
  }
  void loadDays();
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewport);
  document.removeEventListener('mousedown', onDocClick);
  window.removeEventListener('keydown', onKeydown);
});

async function loadDays() {
  try {
    const cur = await api.calendar('following', 0);
    const t = cur.days.findIndex((d) => d.today);
    if (t < 0) return;
    const [prev, next] = await Promise.all([
      t < 3 ? api.calendar('following', -1) : null,
      t > 3 ? api.calendar('following', 1) : null,
    ]);
    const all = [...(prev?.days ?? []), ...cur.days, ...(next?.days ?? [])];
    const i = all.findIndex((d) => d.today);
    days.value = all.slice(i - 3, i + 4);
  } catch {
    days.value = [];
  }
}

const poster = (i: FollowItem) => (i.video.poster && !brokenPosters.value.has(i.video.id) ? i.video.poster : null);
const TINTS = ['#3b2a20', '#2b3a2a', '#23303f', '#33243d', '#402626', '#1f3340', '#2a2a3d', '#3a2e33'];
const tint = (id: number) => TINTS[id % TINTS.length]!;

type GroupKey = 'fresh' | FollowItem['group'];
type FilterKey = 'all' | GroupKey | 'reserved';
const GROUPS: { key: GroupKey; chip: string }[] = [
  { key: 'fresh', chip: '有新集' },
  { key: 'new', chip: '在追' },
  { key: 'finished', chip: '已完结没看完' },
  { key: 'caught', chip: '已追平' },
];
const RANK: Record<GroupKey, number> = { fresh: 0, new: 1, finished: 2, caught: 3 };
const sectionOf = (i: FollowItem): GroupKey => (i.freshEps > 0 ? 'fresh' : i.group);

const SORTS = [
  { key: 'updated', label: '最近更新' },
  { key: 'left', label: '剩余集数' },
  { key: 'followed', label: '加入追剧的时间' },
] as const;
type SortKey = (typeof SORTS)[number]['key'];
const SORT_KEY = 'vodhub.followSort';
const savedSort = localStorage.getItem(SORT_KEY);
const sort = ref<SortKey>(SORTS.some((s) => s.key === savedSort) ? (savedSort as SortKey) : 'updated');
watch(sort, (v) => localStorage.setItem(SORT_KEY, v));

type ViewMode = 'list' | 'grid';
const VIEW_KEY = 'vodhub.followView';
const savedView = localStorage.getItem(VIEW_KEY);
const viewMode = ref<ViewMode>(savedView === 'grid' ? 'grid' : 'list');
watch(viewMode, (v) => {
  localStorage.setItem(VIEW_KEY, v);
  gridPopId.value = null;
});

const filter = ref<FilterKey>('all');
const time = (iso: string) => new Date(iso).getTime();

const sortedItems = computed(() => {
  const items = [...(data.value?.items ?? [])];
  if (sort.value === 'left') {
    items.sort((a, b) => b.newEps - a.newEps || time(b.video.updatedAt) - time(a.video.updatedAt));
  } else if (sort.value === 'followed') {
    items.sort((a, b) => time(b.followedAt) - time(a.followedAt));
  } else {
    items.sort((a, b) => RANK[sectionOf(a)] - RANK[sectionOf(b)] || time(b.video.updatedAt) - time(a.video.updatedAt));
  }
  return items;
});

const visibleItems = computed(() => {
  if (filter.value === 'reserved') return [];
  if (filter.value === 'all') return sortedItems.value;
  return sortedItems.value.filter((i) => sectionOf(i) === filter.value);
});

const freshCount = computed(() => data.value?.items.filter((i) => i.freshEps > 0).length ?? 0);
const pendingKeywords = computed(() => data.value?.keywords.filter((k) => !k.matched) ?? []);
const matchedKeywords = computed(() => data.value?.keywords.filter((k) => k.matched) ?? []);
const keywordTotal = computed(() => data.value?.keywords.length ?? 0);

const chips = computed(() => {
  const items = data.value?.items ?? [];
  const base: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: '全部', count: items.length },
    ...GROUPS.map((g) => ({
      key: g.key as FilterKey,
      label: g.chip,
      count: items.filter((i) => sectionOf(i) === g.key).length,
    })).filter((c) => c.count > 0),
  ];
  if (keywordTotal.value > 0) {
    base.push({ key: 'reserved', label: '预约未收录', count: keywordTotal.value });
  }
  return base;
});

watch(chips, (cs) => {
  if (!cs.some((c) => c.key === filter.value)) filter.value = 'all';
});

const activeSheetItem = computed(() =>
  sheetVideoId.value == null ? null : (data.value?.items.find((i) => i.video.id === sheetVideoId.value) ?? null),
);

/** 单行本周动态条：只保留真有更新或预计更新的条目，跳过空日期 */
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const freshIds = computed(() => new Set(data.value?.items.filter((i) => i.freshEps > 0).map((i) => i.video.id)));
const tickerEntries = computed(() => {
  const list: { key: string; day: string; date: string; entry: CalendarEntry; hot: boolean; to: string; detail: string }[] = [];
  for (const d of days.value) {
    if (!d.entries.length) continue;
    const day = d.today ? '今天' : `周${WEEKDAYS[d.weekday - 1]}`;
    const date = `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`;
    for (const entry of d.entries) {
      const hot = entry.kind === 'updated' && freshIds.value.has(entry.video.id);
      const detail =
        entry.kind === 'updated'
          ? entry.ep
            ? `至第 ${entry.ep} 集`
            : '有更新'
          : entry.kind === 'aired'
            ? `第 ${entry.ep} 集播出`
            : entry.ep
              ? `预计第 ${entry.ep} 集`
              : '预计更新';
      list.push({
        key: `${d.date}-${entry.video.id}-${entry.kind}-${entry.ep}`,
        day,
        date,
        entry,
        hot,
        to: entry.kind === 'updated' ? `/play/${entry.video.id}` : `/v/${entry.video.id}`,
        detail,
      });
    }
  }
  return list;
});

function meta(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  if (!latest) return '暂无剧集';
  if (i.group === 'caught') return i.video.isFinished ? `已看完 · 共 ${latest} 集` : `已追平 · 看到第 ${i.seenEp} 集`;
  if (i.group === 'finished') return i.history ? `看到 ${i.history.epLabel} · 还剩 ${i.newEps} 集` : `还没开始看 · 共 ${latest} 集`;
  if (!i.history) return `还没开始看 · 已更新 ${latest} 集`;
  return `看到 ${i.history.epLabel} · ${i.newEps} 集没看`;
}

function when(i: FollowItem) {
  const latest = i.video.latestEp;
  if (i.video.isFinished) return latest ? `已完结 · 共 ${latest} 集` : '已完结';
  return latest ? `${ago(i.video.updatedAt)}更新至第 ${latest} 集` : '等待更新';
}

function edgeBars(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = totalEpsOf(i.video.latestEp, i.video.totalEps);
  return progressBars(i.seenEp, latest, i.freshEps, total);
}

const playTo = (i: FollowItem) => `/play/${i.video.id}${i.cta?.epKey ? `?ep=${i.cta.epKey}` : ''}`;

async function markSeen(item: FollowItem, ep: number) {
  if (markingIds.value.has(item.video.id) || !data.value) return;
  error.value = '';
  const nextBusy = new Set(markingIds.value);
  nextBusy.add(item.video.id);
  markingIds.value = nextBusy;
  try {
    const updated = await api.markFollowSeen(item.video.id, ep);
    data.value.items = data.value.items.map((x) => (x.video.id === item.video.id ? updated : x));
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    const doneBusy = new Set(markingIds.value);
    doneBusy.delete(item.video.id);
    markingIds.value = doneBusy;
  }
}

async function markNextOne(item: FollowItem) {
  const latest = item.video.latestEp ?? 0;
  if (item.seenEp >= latest) return;
  await markSeen(item, item.seenEp + 1);
}

async function toggleNotify(i: FollowItem) {
  const id = i.video.id;
  if (markingIds.value.has(id) || notifyBusy.value.has(id)) return;
  const nextBusy = new Set(notifyBusy.value);
  nextBusy.add(id);
  notifyBusy.value = nextBusy;
  try {
    const res = await api.follow(id, !i.notify);
    const live = data.value?.items.find((x) => x.video.id === id);
    if (live) live.notify = res.notify;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    const done = new Set(notifyBusy.value);
    done.delete(id);
    notifyBusy.value = done;
  }
}

async function unfollow(i: FollowItem) {
  if (!confirm(`不再追《${i.video.title}》？`)) return;
  try {
    await api.unfollow(i.video.id);
    if (data.value) data.value.items = data.value.items.filter((x) => x.video.id !== i.video.id);
    if (sheetVideoId.value === i.video.id) sheetVideoId.value = null;
    if (gridPopId.value === i.video.id) gridPopId.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function addKeyword(kw: string) {
  kwError.value = '';
  if (!data.value) return;
  try {
    data.value.keywords = await api.addKeyword(kw);
  } catch (e) {
    kwError.value = (e as Error).message;
  }
}

async function removeKeyword(id: number) {
  kwError.value = '';
  if (!data.value) return;
  try {
    data.value.keywords = await api.removeKeyword(id);
  } catch (e) {
    kwError.value = (e as Error).message;
    error.value = (e as Error).message;
  }
}

function toggleGridPop(videoId: number, e: MouseEvent) {
  if (gridPopId.value === videoId) {
    gridPopId.value = null;
    return;
  }
  const card = (e.currentTarget as HTMLElement | null)?.closest('.grid-card');
  if (card) {
    const rect = card.getBoundingClientRect();
    gridPopAlign.value = {
      right: rect.left + 318 > window.innerWidth - 16,
      down: rect.top < 250,
    };
  } else {
    gridPopAlign.value = { right: false, down: false };
  }
  gridPopId.value = videoId;
}

function onDocClick(e: MouseEvent) {
  if (gridPopId.value == null) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest('.grid-pop') || t?.closest('.grid-ep-trigger')) return;
  gridPopId.value = null;
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && gridPopId.value != null) gridPopId.value = null;
}
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">我的追剧</h1>
        <span v-if="data?.items.length" class="summary">
          在追 {{ data.items.length }} 部 ·
          <b v-if="freshCount">{{ freshCount }} 部有新集</b>
          <template v-else>上次看过以后没有新更新</template>
        </span>
      </div>
      <MyTabs :follow-count="data?.items.length ?? null" />
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!data" class="empty">加载中…</p>

    <template v-else>
      <!-- Single-row update ticker: only renders days with actual updates -->
      <section v-if="tickerEntries.length" class="ticker" aria-label="本周追剧动态">
        <span class="ticker-label">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="18" rx="2" />
            <path d="M16 2v4M8 2v4M3 10h18" />
          </svg>
          本周动态
        </span>
        <div class="ticker-chips">
          <RouterLink
            v-for="t in tickerEntries"
            :key="t.key"
            :to="t.to"
            class="ticker-chip"
            :class="{ hot: t.hot }"
          >
            <span class="t-day">{{ t.day }} <span class="mono">{{ t.date }}</span></span>
            <span class="t-name">{{ t.entry.video.title }}</span>
            <span class="t-ep mono">{{ t.detail }}</span>
          </RouterLink>
        </div>
        <RouterLink to="/calendar" class="ticker-more">完整更新日历 →</RouterLink>
      </section>

      <!-- Empty State -->
      <div v-if="!data.items.length && filter !== 'reserved'" class="blank">
        <span class="blank-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
            <path d="M10 20a2 2 0 0 0 4 0" />
          </svg>
        </span>
        <h2>还没有追剧</h2>
        <p>在影片详情页点「追剧」，出了新集会在这里置顶高亮，并按你的推送设置提醒你。还没收录的剧可以先预约，收录后自动加进追剧。</p>
        <div class="blank-ops">
          <RouterLink to="/" class="btn primary">去首页看看</RouterLink>
          <RouterLink to="/calendar?scope=all" class="btn">全站更新日历</RouterLink>
          <button type="button" class="btn" @click="reserveOpen = true">+ 预约新剧</button>
          <button v-if="keywordTotal" type="button" class="btn ghost" @click="filter = 'reserved'">查看已预约 ({{ keywordTotal }})</button>
        </div>
      </div>

      <!-- Unified Main Single-Column Area -->
      <template v-else>
        <div class="toolbar">
          <div class="chips" role="group" aria-label="状态筛选">
            <button
              v-for="c in chips"
              :key="c.key"
              type="button"
              class="pill"
              :class="{ on: filter === c.key }"
              :aria-pressed="filter === c.key"
              @click="filter = c.key"
            >
              {{ c.label }}<span class="mono">{{ c.count }}</span>
            </button>
          </div>

          <div class="toolbar-right">
            <div v-if="!isMobile && viewMode === 'list' && filter !== 'reserved'" class="legend" aria-hidden="true">
              <span><i class="sw seen" />看过</span>
              <span><i class="sw fresh" />新出</span>
              <span><i class="sw aired" />未看</span>
              <span><i class="sw future" />未播</span>
            </div>
            <button type="button" class="btn small" @click="reserveOpen = true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              预约新剧
            </button>
            <label v-if="filter !== 'reserved'" class="sort">
              <span class="sr-only">排序</span>
              <select v-model="sort" class="input sm" aria-label="排序方式">
                <option v-for="s in SORTS" :key="s.key" :value="s.key">{{ s.label }}</option>
              </select>
            </label>
            <div v-if="!isMobile && filter !== 'reserved'" class="seg" role="group" aria-label="视图切换">
              <button type="button" :class="{ on: viewMode === 'list' }" :aria-pressed="viewMode === 'list'" @click="viewMode = 'list'">进度列表</button>
              <button type="button" :class="{ on: viewMode === 'grid' }" :aria-pressed="viewMode === 'grid'" @click="viewMode = 'grid'">海报网格</button>
            </div>
          </div>
        </div>

        <!-- Reserved Keywords Tab Panel -->
        <section v-if="filter === 'reserved'" class="reserved-panel" aria-label="预约还没收录的剧">
          <div class="reserved-grid">
            <article v-for="k in pendingKeywords" :key="k.id" class="reserved-card">
              <div>
                <div class="r-title">“{{ k.keyword }}”</div>
                <div class="r-sub">{{ ago(k.createdAt) }}预约 · 任一采集源收录后自动追剧</div>
              </div>
              <div class="r-ops">
                <span class="state-pill wait">等待收录</span>
                <button type="button" class="btn ghost small" @click="removeKeyword(k.id)">取消</button>
              </div>
            </article>
            <article v-for="k in matchedKeywords" :key="k.id" class="reserved-card">
              <div>
                <div class="r-title">“{{ k.keyword }}”</div>
                <div class="r-sub ok">
                  已上线 · <RouterLink :to="`/v/${k.matched!.id}`">《{{ k.matched!.title }}》</RouterLink>
                </div>
              </div>
              <div class="r-ops">
                <span class="state-pill ok">已自动追</span>
                <button type="button" class="btn ghost small" @click="removeKeyword(k.id)">删除</button>
              </div>
            </article>
          </div>
        </section>

        <!-- Mobile Single-Column Compact Horizontal Card Stream (<= 640px) -->
        <ul v-else-if="isMobile" class="mob-list">
          <li v-for="i in visibleItems" :key="i.video.id" class="mob-card" :class="{ fresh: i.freshEps > 0 }">
            <RouterLink :to="`/v/${i.video.id}`" class="mob-poster" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
              <img v-if="poster(i)" :src="poster(i)!" alt="" loading="lazy" referrerpolicy="no-referrer" @error="brokenPosters.add(i.video.id)" />
              <span v-else class="ph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
            </RouterLink>
            <div class="mob-body">
              <div class="mob-top">
                <RouterLink :to="`/v/${i.video.id}`" class="mob-name">{{ i.video.title }}</RouterLink>
                <span v-if="i.freshEps > 0" class="state-pill fresh mono">+{{ i.freshEps }} 新集</span>
                <span v-else-if="i.video.isFinished && i.group !== 'caught'" class="state-pill ok">已完结</span>
                <span v-else class="mono mob-ratio">{{ i.seenEp }}/{{ i.video.latestEp ?? 0 }}</span>
              </div>
              <div class="mob-meta">{{ meta(i) }}</div>
              <div class="mob-when" :class="{ hot: i.freshEps > 0 }">{{ when(i) }}</div>
              <div class="edge-track">
                <i class="et-aired" :style="{ width: edgeBars(i).aired }" />
                <i v-if="i.freshEps > 0" class="et-fresh" :style="{ left: edgeBars(i).freshLeft, width: edgeBars(i).fresh }" />
                <i class="et-seen" :style="{ width: edgeBars(i).seen }" />
              </div>
              <div class="mob-ops">
                <RouterLink v-if="i.cta" :to="playTo(i)" class="btn mob-play" :class="{ primary: i.freshEps > 0 }">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                  {{ i.cta.label }}
                </RouterLink>
                <span v-else class="mob-caught">{{ i.video.isFinished ? '✓ 已看完' : '✓ 已追平' }}</span>
                <button type="button" class="btn ghost mob-ep-btn" @click="sheetVideoId = i.video.id">选集</button>
              </div>
            </div>
          </li>
        </ul>

        <!-- Desktop Progress List Mode (Embedded Sliding-Window Cells) -->
        <ul v-else-if="viewMode === 'list'" class="prog-list">
          <li v-for="i in visibleItems" :key="i.video.id" class="prog-row" :class="{ fresh: i.freshEps > 0 }">
            <RouterLink :to="`/v/${i.video.id}`" class="thumb" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
              <img v-if="poster(i)" :src="poster(i)!" alt="" loading="lazy" referrerpolicy="no-referrer" @error="brokenPosters.add(i.video.id)" />
              <span v-else class="ph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
              <span v-if="i.freshEps > 0" class="corner mono" aria-hidden="true">+{{ i.freshEps }}</span>
            </RouterLink>

            <div class="row-info">
              <div class="row-title">
                <RouterLink :to="`/v/${i.video.id}`" class="name" :title="i.video.title">{{ i.video.title }}</RouterLink>
                <span v-if="i.freshEps > 0" class="state-pill fresh mono">+{{ i.freshEps }} 新集</span>
                <span v-else-if="i.video.isFinished && i.group !== 'caught'" class="state-pill ok">已完结</span>
                <span v-else-if="i.group === 'caught'" class="state-pill muted">{{ i.video.isFinished ? '已看完' : '已追平' }}</span>
              </div>
              <span class="status">{{ meta(i) }}</span>
              <span class="when" :class="{ hot: i.freshEps > 0 }">{{ when(i) }}</span>
            </div>

            <div class="row-progress">
              <EpisodeWindow :item="i" :page-size="12" :busy="markingIds.has(i.video.id)" @mark="markSeen(i, $event)" />
            </div>

            <div class="row-ops">
              <RouterLink v-if="i.cta" :to="playTo(i)" class="btn small" :class="{ primary: i.freshEps > 0 }">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                {{ i.cta.label }}
              </RouterLink>
              <span v-else class="caught-text">{{ i.video.isFinished ? '已看完' : '已追平' }}</span>
              <button
                type="button"
                class="icon-btn"
                :class="{ on: i.notify }"
                :aria-pressed="i.notify"
                :aria-label="`${i.video.title} 更新提醒：${i.notify ? '已开启' : '已关闭'}`"
                :title="i.notify ? '更新提醒已开启' : '更新提醒已关闭'"
                @click="toggleNotify(i)"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
                  <path d="M10 20a2 2 0 0 0 4 0" />
                  <path v-if="!i.notify" d="M3 3l18 18" />
                </svg>
              </button>
              <button type="button" class="icon-btn" :aria-label="`不再追 ${i.video.title}`" title="取消追剧" @click="unfollow(i)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </li>
        </ul>

        <!-- Desktop Poster Grid Mode (Crisp 2:3 Posters + On-Demand Episode Popover) -->
        <div v-else class="cinema-grid">
          <article
            v-for="i in visibleItems"
            :key="i.video.id"
            class="grid-card"
            :class="{ fresh: i.freshEps > 0, 'pop-open': gridPopId === i.video.id }"
          >
            <!-- On-demand floating sliding-window popover -->
            <div
              v-if="gridPopId === i.video.id"
              class="grid-pop"
              :class="{ alignRight: gridPopAlign.right, alignDown: gridPopAlign.down }"
              role="dialog"
              :aria-label="`${i.video.title} 快速选集标已看`"
            >
              <div class="grid-pop-head">
                <strong>{{ i.video.title }} · 点格子标已看</strong>
                <button type="button" class="btn ghost small pop-x" aria-label="关闭选集浮层" @click="gridPopId = null">✕</button>
              </div>
              <EpisodeWindow :item="i" :page-size="12" :busy="markingIds.has(i.video.id)" @mark="markSeen(i, $event)" />
            </div>

            <div class="grid-poster-wrap">
              <RouterLink :to="`/v/${i.video.id}`" class="grid-poster" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
                <img v-if="poster(i)" :src="poster(i)!" alt="" loading="lazy" referrerpolicy="no-referrer" @error="brokenPosters.add(i.video.id)" />
                <span v-else class="ph lg title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
                <span v-if="i.freshEps > 0" class="fresh-tag mono">新出 {{ i.freshEps }} 集</span>
                <span v-else-if="i.video.isFinished && i.group !== 'caught'" class="done-tag">已完结</span>
              </RouterLink>
              <button
                v-if="(i.video.latestEp ?? 0) > 0"
                type="button"
                class="grid-ep-trigger mono"
                :aria-expanded="gridPopId === i.video.id"
                @click.stop="toggleGridPop(i.video.id, $event)"
              >
                {{ i.seenEp }}/{{ i.video.latestEp }}集 ▾
              </button>
              <div class="poster-edge" aria-hidden="true">
                <i class="pe-aired" :style="{ width: edgeBars(i).aired }" />
                <i class="pe-seen" :style="{ width: edgeBars(i).seen }" />
              </div>
            </div>

            <div class="grid-body">
              <div class="grid-title-row">
                <RouterLink :to="`/v/${i.video.id}`" class="grid-name" :title="i.video.title">{{ i.video.title }}</RouterLink>
                <button
                  type="button"
                  class="icon-btn sm"
                  :class="{ on: i.notify }"
                  :aria-label="`${i.video.title} 更新提醒`"
                  :title="i.notify ? '更新提醒已开启' : '更新提醒已关闭'"
                  @click="toggleNotify(i)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
                    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
                    <path d="M10 20a2 2 0 0 0 4 0" />
                    <path v-if="!i.notify" d="M3 3l18 18" />
                  </svg>
                </button>
              </div>
              <div class="grid-sub">
                <span>{{ i.history ? `看到 ${i.history.epLabel}` : i.group === 'caught' ? '已追平' : '还没开始看' }}</span>
                <span class="mono">{{ i.newEps > 0 ? `剩 ${i.newEps} 集` : '已追平' }}</span>
              </div>
              <div class="grid-when" :class="{ hot: i.freshEps > 0 }">{{ when(i) }}</div>
              <div class="grid-ops">
                <RouterLink v-if="i.cta" :to="playTo(i)" class="btn small grid-play" :class="{ primary: i.freshEps > 0 }">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                  {{ i.cta.label }}
                </RouterLink>
                <RouterLink v-else :to="`/v/${i.video.id}`" class="btn ghost small grid-play">✓ 已追平</RouterLink>
                <button
                  v-if="i.newEps > 0"
                  type="button"
                  class="btn ghost small grid-mark"
                  :disabled="markingIds.has(i.video.id)"
                  :title="`标记第 ${i.seenEp + 1} 集已看`"
                  :aria-label="`标记 ${i.video.title} 下一集已看`"
                  @click="markNextOne(i)"
                >
                  ✓
                </button>
              </div>
            </div>
          </article>
        </div>
      </template>

      <!-- Modals & Mobile Bottom Sheet -->
      <ReserveModal
        :open="reserveOpen"
        :keywords="data.keywords"
        :error="kwError"
        @close="reserveOpen = false"
        @add="addKeyword"
        @remove="removeKeyword"
      />

      <FollowBottomSheet
        :item="activeSheetItem"
        :busy="activeSheetItem ? markingIds.has(activeSheetItem.video.id) : false"
        @close="sheetVideoId = null"
        @mark="activeSheetItem && markSeen(activeSheetItem, $event)"
        @toggle-notify="activeSheetItem && toggleNotify(activeSheetItem)"
        @unfollow="activeSheetItem && unfollow(activeSheetItem)"
      />
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 22px; }
h1 { margin: 0; font-size: 30px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent-text); font-weight: 600; }

/* Single-Row Update Ticker */
.ticker {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  margin-bottom: 20px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.ticker-label {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  padding-right: 10px;
  border-right: 1px solid var(--line);
}
.ticker-label svg { color: var(--accent-text); }
.ticker-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.ticker-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  font-size: 12.5px;
  color: var(--text);
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.ticker-chip:hover { border-color: var(--line-strong); color: var(--text); }
.ticker-chip.hot { background: var(--accent-soft); border-color: var(--accent-border); }
.t-day { color: var(--text-3); font-size: 11.5px; }
.ticker-chip.hot .t-day { color: var(--accent-text); font-weight: 600; }
.t-name { max-width: 12em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.t-ep { font-size: 11.5px; color: var(--text-2); }
.ticker-chip.hot .t-ep { color: var(--accent-text); font-weight: 600; }
.ticker-more { flex: none; font-size: 12.5px; color: var(--text-2); white-space: nowrap; }
.ticker-more:hover { color: var(--accent-text); }

/* Unified Toolbar */
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.chips { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 13px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: all var(--t-fast) var(--ease);
}
.pill:hover { color: var(--text); border-color: var(--line); }
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.pill .mono { font-size: 11.5px; opacity: 0.85; }

.toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.legend { display: flex; align-items: center; gap: 11px; font-size: 12px; color: var(--text-3); margin-right: 4px; }
.legend span { display: inline-flex; align-items: center; gap: 5px; }
.sw { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }
.sw.seen { background: var(--accent); }
.sw.fresh { background: var(--accent-soft); border: 1.5px solid var(--accent); }
.sw.aired { background: var(--surface-3); border: 1px solid var(--line-strong); }
.sw.future { background: transparent; border: 1px dashed var(--line); }

.sort select {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 12.5px;
}
.seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid var(--line);
  gap: 2px;
}
.seg button {
  height: 26px;
  padding: 0 11px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
}
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--surface-3); color: var(--text); font-weight: 600; }

/* Status Pills */
.state-pill {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.state-pill.fresh { background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); }
.state-pill.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.3); color: var(--ok-text); }
.state-pill.muted { background: var(--surface-2); border: 1px solid var(--line); color: var(--text-2); }
.state-pill.wait { background: var(--ad-soft); border: 1px solid rgb(130 159 255 / 0.34); color: var(--ad-text); }

/* Desktop Progress List Mode */
.prog-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 11px; }
.prog-row {
  display: grid;
  grid-template-columns: 52px minmax(190px, 0.95fr) minmax(350px, 1.55fr) auto;
  align-items: center;
  gap: 16px;
  padding: 13px 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease);
}
.prog-row:hover { border-color: var(--line); }
.prog-row.fresh {
  border-color: var(--accent-border);
  background: linear-gradient(90deg, rgb(var(--accent-rgb) / 0.075), var(--surface) 44%);
}
.thumb {
  position: relative;
  width: 52px;
  aspect-ratio: 2 / 3;
  border-radius: var(--r-xs);
  overflow: hidden;
  display: grid;
  place-items: center;
  box-shadow: 0 4px 12px rgb(0 0 0 / 0.4), inset 0 0 0 1px rgb(var(--ink-rgb) / 0.1);
}
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.ph { color: rgb(255 255 255 / 0.72); font-size: 16px; }
.ph.lg { font-size: 28px; }
.corner {
  position: absolute;
  top: 4px;
  right: 4px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
.row-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.row-title { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }
.name { font-size: 15px; font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.name:hover { color: var(--accent-text); }
.status { font-size: 12.5px; color: var(--text-2); }
.when { font-size: 12px; color: var(--text-3); }
.when.hot { color: var(--accent-text); }
.row-progress { min-width: 0; }
.row-ops { display: flex; align-items: center; gap: 6px; flex: none; }
.caught-text { font-size: 12.5px; color: var(--text-3); padding: 0 8px; }

.icon-btn {
  width: 32px;
  height: 32px;
  border-radius: var(--r-xs);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.icon-btn:hover { color: var(--text); background: rgb(var(--ink-rgb) / 0.06); border-color: var(--line-soft); }
.icon-btn.on { color: var(--accent-text); }
.icon-btn.sm { width: 26px; height: 26px; }

/* Desktop Poster Grid Mode */
.cinema-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 18px; }
.grid-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  transition: transform var(--t-mid) var(--ease), border-color var(--t-mid) var(--ease);
}
.grid-card.fresh {
  border-color: var(--accent-border);
  box-shadow: 0 0 0 1px rgb(var(--accent-rgb) / 0.14), var(--shadow-md);
}
.grid-card:hover { transform: translateY(-2px); border-color: var(--line-strong); }
.grid-card.pop-open { z-index: 25; transform: none; }
.grid-card.fresh:hover { border-color: var(--accent-text); }

.grid-poster-wrap { position: relative; border-radius: var(--r-md) var(--r-md) 0 0; overflow: hidden; }
.grid-poster {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 2 / 3;
}
.grid-poster img { width: 100%; height: 100%; object-fit: cover; }
.fresh-tag,
.done-tag {
  position: absolute;
  top: 8px;
  left: 8px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.45);
}
.fresh-tag { background: var(--accent); color: var(--accent-ink); }
.done-tag { background: rgb(16 32 24 / 0.88); border: 1px solid rgb(71 201 134 / 0.4); color: var(--ok-text); }

.grid-ep-trigger {
  position: absolute;
  right: 8px;
  bottom: 12px;
  z-index: 3;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  background: rgb(var(--bg-rgb) / 0.85);
  border: 1px solid rgb(var(--ink-rgb) / 0.22);
  color: var(--text);
  font-size: 11px;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.grid-ep-trigger:hover { border-color: var(--accent-text); color: var(--accent-text); }

.poster-edge { position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: rgb(0 0 0 / 0.58); z-index: 2; }
.poster-edge i { position: absolute; left: 0; top: 0; bottom: 0; }
.pe-aired { background: rgb(var(--ink-rgb) / 0.35); }
.pe-seen { background: var(--accent-text); }

.grid-pop {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  width: 310px;
  max-width: calc(100vw - 32px);
  z-index: 26;
  padding: 12px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--accent-border);
  box-shadow: var(--shadow-lg), var(--rim);
}
.grid-pop.alignRight { left: auto; right: 0; }
.grid-pop.alignDown { bottom: auto; top: calc(100% + 8px); }
.grid-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 9px; font-size: 13px; }
.pop-x { min-height: 24px; padding: 0 7px; font-size: 12px; }

.grid-body { padding: 11px 12px 12px; display: flex; flex-direction: column; gap: 5px; flex: 1; }
.grid-title-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.grid-name { font-size: 14.5px; font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.grid-name:hover { color: var(--accent-text); }
.grid-sub { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--text-2); }
.grid-when { font-size: 11.5px; color: var(--text-3); }
.grid-when.hot { color: var(--accent-text); }
.grid-ops { margin-top: auto; padding-top: 6px; display: flex; align-items: center; gap: 6px; }
.grid-play { flex: 1; min-width: 0; }
.grid-mark { flex: none; padding: 0 9px; }

/* Reserved Panel */
.reserved-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.reserved-card {
  padding: 14px 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.r-title { font-size: 15px; font-weight: 700; }
.r-sub { font-size: 12.5px; color: var(--text-3); margin-top: 3px; }
.r-sub.ok { color: var(--ok-text); }
.r-sub.ok a { color: var(--ok-text); text-decoration: underline; }
.r-ops { display: flex; align-items: center; gap: 8px; flex: none; }

/* Mobile Single-Column Compact Horizontal Card Stream */
.mob-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 11px; }
.mob-card {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: 12px;
  padding: 11px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
}
.mob-card.fresh {
  border-color: var(--accent-border);
  background: linear-gradient(135deg, rgb(var(--accent-rgb) / 0.1), var(--surface) 58%);
}
.mob-poster {
  width: 68px;
  aspect-ratio: 2 / 3;
  border-radius: var(--r-xs);
  overflow: hidden;
  display: grid;
  place-items: center;
  box-shadow: 0 4px 12px rgb(0 0 0 / 0.42);
}
.mob-poster img { width: 100%; height: 100%; object-fit: cover; }
.mob-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.mob-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mob-name { font-size: 15px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mob-ratio { font-size: 11.5px; color: var(--text-3); flex: none; }
.mob-meta { font-size: 12px; color: var(--text-2); }
.mob-when { font-size: 11.5px; color: var(--text-3); }
.mob-when.hot { color: var(--accent-text); }
.edge-track { position: relative; height: 5px; border-radius: 999px; background: var(--surface-3); overflow: hidden; margin: 1px 0; }
.edge-track i { position: absolute; top: 0; bottom: 0; border-radius: 999px; }
.et-aired { left: 0; background: rgb(var(--ink-rgb) / 0.22); }
.et-fresh { background: rgb(var(--accent-rgb) / 0.58); }
.et-seen { left: 0; background: var(--accent-text); }
.mob-ops { display: flex; align-items: center; gap: 8px; margin-top: 3px; }
.mob-play { flex: 1; min-height: 40px; font-size: 13px; }
.mob-caught {
  flex: 1;
  min-height: 40px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line-soft);
  background: var(--surface-0);
  color: var(--ok-text);
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mob-ep-btn { min-height: 40px; padding: 0 13px; font-size: 13px; }

/* Empty & Error */
.blank {
  padding: 52px 24px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.blank-icon {
  width: 52px;
  height: 52px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  display: grid;
  place-items: center;
}
.blank h2 { margin: 4px 0 0; font-size: 20px; }
.blank p { margin: 0; max-width: 480px; color: var(--text-2); font-size: 14px; }
.blank-ops { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; margin-top: 8px; }
.empty { color: var(--text-3); padding: 40px 0; text-align: center; }
.error-box {
  padding: 11px 14px;
  border-radius: var(--r-sm);
  background: var(--bad-soft);
  border: 1px solid rgb(240 110 110 / 0.35);
  color: var(--bad-text);
  margin-bottom: 16px;
}

@media (max-width: 1080px) {
  .cinema-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 960px) {
  .prog-row {
    grid-template-columns: 52px minmax(0, 1fr) auto;
    row-gap: 12px;
  }
  .row-progress { grid-column: 1 / -1; }
  .cinema-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .reserved-grid { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  h1 { font-size: 24px; }
  .head { margin-bottom: 14px; gap: 10px; }
  .ticker { padding: 8px 10px; margin-bottom: 14px; gap: 8px; }
  .ticker-label { display: none; }
  .toolbar { gap: 10px; margin-bottom: 12px; }
  .chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; width: 100%; padding-bottom: 2px; }
  .pill { flex: none; }
  .toolbar-right { width: 100%; justify-content: space-between; }
}
</style>
