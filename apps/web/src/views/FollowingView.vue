<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { CalendarDay, CalendarEntry, FollowingData, FollowItem, NotificationItem, NotificationList } from '@vodhub/shared';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api.ts';
import { unread } from '../lib/inbox.ts';
import { ago } from '../lib/time.ts';

const router = useRouter();
const data = ref<FollowingData | null>(null);
const inbox = ref<NotificationList | null>(null);
const days = ref<CalendarDay[]>([]);
const daysBox = ref<HTMLElement | null>(null);
const error = ref('');
const keyword = ref('');
const kwError = ref('');
const brokenPosters = ref(new Set<number>());

onMounted(async () => {
  try {
    const [f, n] = await Promise.all([api.following(), api.notifications()]);
    data.value = f;
    inbox.value = n;
    unread.value = n.unread;
  } catch (e) {
    error.value = (e as Error).message;
  }
  void loadDays();
});

/** 时间表：今天前后各 3 天。日历接口按周给，今天靠周初/周末时再取相邻一周 */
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
    // 窄屏时时间表横向滚动，把今天滚到看得见的地方
    await nextTick();
    const box = daysBox.value;
    const today = box?.querySelector<HTMLElement>('.today');
    if (box && today && box.scrollWidth > box.clientWidth) box.scrollLeft = today.offsetLeft - 24;
  } catch {
    days.value = []; // 时间表只是辅助信息，取不到就不显示
  }
}

const poster = (i: FollowItem) => (i.video.poster && !brokenPosters.value.has(i.video.id) ? i.video.poster : null);
/** 没有海报时用的底色：按 id 取一个暗色 */
const TINTS = ['#3b2a20', '#2b3a2a', '#23303f', '#33243d', '#402626', '#1f3340', '#2a2a3d', '#3a2e33'];
const tint = (id: number) => TINTS[id % TINTS.length]!;

/** fresh：上次看过以后又更新了；其余按追剧进度分 */
type GroupKey = 'fresh' | FollowItem['group'];
const GROUPS: { key: GroupKey; title: string; chip: string; hint: string; tone: string }[] = [
  { key: 'fresh', title: '有新集', chip: '有新集', hint: '上次看完以后又更新了', tone: 'accent' },
  { key: 'new', title: '在追 · 还有没看的', chip: '在追', hint: '', tone: '' },
  { key: 'finished', title: '已完结 · 还没看完', chip: '已完结没看完', hint: '', tone: 'ok' },
  { key: 'caught', title: '已追平', chip: '已追平', hint: '出了新集会提醒你', tone: 'muted' },
];
const sectionOf = (i: FollowItem): GroupKey => (i.freshEps > 0 ? 'fresh' : i.group);

const SORTS = [
  { key: 'updated', label: '最近更新' },
  { key: 'left', label: '剩余集数' },
  { key: 'followed', label: '加入追剧的时间' },
] as const;
type SortKey = (typeof SORTS)[number]['key'];
const SORT_KEY = 'vodhub.followSort';
const saved = localStorage.getItem(SORT_KEY);
const sort = ref<SortKey>(SORTS.some((s) => s.key === saved) ? (saved as SortKey) : 'updated');
watch(sort, (v) => localStorage.setItem(SORT_KEY, v));
const filter = ref<'all' | GroupKey>('all');

const time = (iso: string) => new Date(iso).getTime();
const sorted = computed(() => {
  const items = [...(data.value?.items ?? [])];
  if (sort.value === 'left') items.sort((a, b) => b.newEps - a.newEps);
  else if (sort.value === 'followed') items.sort((a, b) => time(b.followedAt) - time(a.followedAt));
  else items.sort((a, b) => time(b.video.updatedAt) - time(a.video.updatedAt));
  return items;
});

const groups = computed(() =>
  GROUPS.filter((g) => filter.value === 'all' || filter.value === g.key)
    .map((g) => ({ ...g, items: sorted.value.filter((i) => sectionOf(i) === g.key) }))
    .filter((g) => g.items.length > 0),
);
const chips = computed(() => {
  const items = data.value?.items ?? [];
  return [
    { key: 'all' as const, label: '全部', count: items.length },
    ...GROUPS.map((g) => ({ key: g.key, label: g.chip, count: items.filter((i) => sectionOf(i) === g.key).length })).filter((c) => c.count > 0),
  ];
});
// 筛到的分组被取消追剧清空时，回到全部
watch(chips, (cs) => {
  if (!cs.some((c) => c.key === filter.value)) filter.value = 'all';
});

const freshCount = computed(() => data.value?.items.filter((i) => i.freshEps > 0).length ?? 0);
const pendingKeywords = computed(() => data.value?.keywords.filter((k) => !k.matched) ?? []);
const matchedKeywords = computed(() => data.value?.keywords.filter((k) => k.matched) ?? []);

/** 接着看：有新集的在前，然后是在追、已完结没看完；同组按更新时间 */
const RANK: Record<GroupKey, number> = { fresh: 0, new: 1, finished: 2, caught: 3 };
const upNext = computed(() =>
  (data.value?.items ?? [])
    .filter((i) => i.cta)
    .sort((a, b) => RANK[sectionOf(a)] - RANK[sectionOf(b)] || time(b.video.updatedAt) - time(a.video.updatedAt))
    .slice(0, 4),
);

/** 卡片上的大字：从按钮文字里拆出“继续看 / 下一集”和集数 */
function upNextLabel(i: FollowItem) {
  const label = i.cta?.label ?? '';
  if (label.startsWith('继续 ')) return { kicker: '继续看', ep: label.slice(3) };
  if (label.startsWith('看 ')) return { kicker: '下一集', ep: label.slice(2) };
  if (label === '开始看') return { kicker: '还没开始看', ep: '从第 1 集看起' };
  return { kicker: '接着看', ep: label };
}

function upNextMeta(i: FollowItem) {
  const when = `${ago(i.video.updatedAt)}更新`;
  if (i.freshEps > 0) return `新出 ${i.freshEps} 集 · ${when}`;
  return i.newEps > 0 ? `还剩 ${i.newEps} 集 · ${when}` : when;
}

const totalOf = (i: FollowItem) => Math.max(i.video.totalEps ?? 0, i.video.latestEp ?? 0, 1);
const pct = (n: number, total: number) => `${Math.min(100, (n / total) * 100)}%`;

function meta(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  if (!latest) return '暂无剧集';
  if (i.group === 'caught') return i.video.isFinished ? `已看完 · 共 ${latest} 集` : `已追平 · 看到第 ${i.seenEp} 集`;
  if (i.group === 'finished') return i.history ? `看到 ${i.history.epLabel} · 还剩 ${i.newEps} 集` : `还没开始看 · 共 ${latest} 集`;
  if (!i.history) return `还没开始看 · 已更新 ${latest} 集`;
  return `看到 ${i.history.epLabel} · ${i.newEps} 集没看`;
}

/** 60 集以内逐集画格子：看过、上次看完后新出、已更新没看、还没播；再多就画进度条 */
const GRID_MAX = 60;
type Cell = 'seen' | 'fresh' | 'aired' | 'future';
function cells(i: FollowItem): Cell[] {
  const latest = i.video.latestEp ?? 0;
  return Array.from({ length: totalOf(i) }, (_, n) => {
    const e = n + 1;
    if (e <= i.seenEp) return 'seen';
    if (e <= latest && e > latest - i.freshEps) return 'fresh';
    return e <= latest ? 'aired' : 'future';
  });
}

function bars(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = totalOf(i);
  return { aired: pct(latest, total), seen: pct(i.seenEp, total), freshLeft: pct(latest - i.freshEps, total), fresh: pct(i.freshEps, total) };
}

function ratio(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = i.video.totalEps && i.video.totalEps > latest ? ` / 全 ${i.video.totalEps}` : '';
  return `已看 ${i.seenEp} / 更新到 ${latest}${total}`;
}

function when(i: FollowItem) {
  const latest = i.video.latestEp;
  if (i.video.isFinished) return latest ? `已完结 · 共 ${latest} 集` : '已完结';
  return latest ? `${ago(i.video.updatedAt)}更新至第 ${latest} 集` : '等待更新';
}

const playTo = (i: FollowItem) => `/play/${i.video.id}${i.cta?.epKey ? `?ep=${i.cta.epKey}` : ''}`;

/** 时间表 */
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const dayLabel = (d: CalendarDay) => (d.today ? '今天' : `周${WEEKDAYS[d.weekday - 1]}`);
const dayDate = (d: CalendarDay) => `${Number(d.date.slice(5, 7))}/${Number(d.date.slice(8, 10))}`;
const freshIds = computed(() => new Set(data.value?.items.filter((i) => i.freshEps > 0).map((i) => i.video.id)));
function entryLine(e: CalendarEntry) {
  if (e.kind === 'updated') return e.ep ? `更新至第 ${e.ep} 集` : '有更新';
  if (e.kind === 'aired') return `第 ${e.ep} 集播出`;
  return '可能更新';
}
const entryTo = (e: CalendarEntry) => (e.kind === 'updated' ? `/play/${e.video.id}` : `/v/${e.video.id}`);
const showDays = computed(() => days.value.length === 7 && days.value.some((d) => d.entries.length > 0));

async function toggleNotify(i: FollowItem) {
  try {
    i.notify = (await api.follow(i.video.id, !i.notify)).notify;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function unfollow(i: FollowItem) {
  if (!confirm(`不再追《${i.video.title}》？`)) return;
  await api.unfollow(i.video.id);
  if (data.value) data.value.items = data.value.items.filter((x) => x !== i);
}

async function addKeyword() {
  kwError.value = '';
  const k = keyword.value.trim();
  if (!k || !data.value) return;
  try {
    data.value.keywords = await api.addKeyword(k);
    keyword.value = '';
  } catch (e) {
    kwError.value = (e as Error).message;
  }
}

async function removeKeyword(id: number) {
  if (data.value) data.value.keywords = await api.removeKeyword(id);
}

function delivery(n: NotificationItem) {
  if (n.push === 'pending') return '等待推送（免打扰 / 每日汇总）';
  if (n.deliveredVia.length) return `${n.deliveredVia.join('、')} 已送达`;
  return '';
}

async function open(n: NotificationItem) {
  if (!n.readAt && inbox.value) {
    n.readAt = new Date().toISOString();
    const r = await api.readNotifications([n.id]).catch(() => null);
    if (r) inbox.value.unread = unread.value = r.unread;
  }
  if (n.href) void router.push(n.href);
}

async function readAll() {
  if (!inbox.value) return;
  await api.readAllNotifications();
  for (const n of inbox.value.items) n.readAt ??= new Date().toISOString();
  inbox.value.unread = unread.value = 0;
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
      <section v-if="upNext.length" class="upnext" aria-labelledby="h-upnext">
        <div class="sec-head">
          <h2 id="h-upnext">接着看</h2>
          <span class="hint">{{ freshCount ? '有新集的排在最前面' : '按最近更新排序' }}</span>
          <a href="#all" class="more">全部在追 ↓</a>
        </div>
        <div class="cards" :class="{ few: upNext.length < 3 }">
          <RouterLink
            v-for="i in upNext"
            :key="i.video.id"
            :to="playTo(i)"
            class="card-next"
            :aria-label="`${upNextLabel(i).kicker} ${i.video.title} ${upNextLabel(i).ep}`"
          >
            <div class="backdrop" :style="{ background: tint(i.video.id) }">
              <img v-if="poster(i)" class="blur" :src="poster(i)!" alt="" referrerpolicy="no-referrer" />
              <span v-else class="glyph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
              <span class="scrim" aria-hidden="true" />
              <span v-if="i.freshEps > 0" class="fresh-tag">新出 {{ i.freshEps }} 集</span>
              <div class="overlay">
                <span class="mini-poster" :style="{ background: tint(i.video.id) }" aria-hidden="true">
                  <img
                    v-if="poster(i)"
                    :src="poster(i)!"
                    alt=""
                    loading="lazy"
                    referrerpolicy="no-referrer"
                    @error="brokenPosters.add(i.video.id)"
                  />
                  <span v-else class="title-serif">{{ i.video.title.slice(0, 2) }}</span>
                </span>
                <span class="ep-text">
                  <span class="kicker">{{ upNextLabel(i).kicker }}</span>
                  <span class="ep">{{ upNextLabel(i).ep }}</span>
                </span>
                <span class="play" :class="{ hot: i.freshEps > 0 }" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                </span>
              </div>
              <span class="edge" aria-hidden="true"><i :style="{ width: pct(Math.max(i.seenEp, totalOf(i) * 0.02), totalOf(i)) }" /></span>
            </div>
            <span class="caption">
              <span class="name">{{ i.video.title }}</span>
              <span class="sub" :class="{ hot: i.freshEps > 0 }">{{ upNextMeta(i) }}</span>
            </span>
          </RouterLink>
        </div>
      </section>

      <div class="layout">
        <div class="main">
          <div v-if="!data.items.length" class="blank">
            <span class="blank-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>
            </span>
            <h2>还没有追剧</h2>
            <p>在影片详情页点「追剧」，出了新集会在这里排到最前面，并按你的推送设置提醒你。还没收录的剧，可以先在旁边预约。</p>
            <div class="blank-ops">
              <RouterLink to="/" class="btn primary">去首页看看</RouterLink>
              <RouterLink to="/calendar?scope=all" class="btn">全站更新日历</RouterLink>
            </div>
          </div>

          <section v-if="showDays" class="days" aria-labelledby="h-days">
            <div class="sec-head">
              <h2 id="h-days">这几天的更新</h2>
              <span class="hint">只看你在追的 · 今天之后是预计</span>
              <RouterLink to="/calendar" class="more">完整更新日历 →</RouterLink>
            </div>
            <div ref="daysBox" class="days-scroll">
              <ol class="days-grid">
                <li v-for="d in days" :key="d.date" :class="{ today: d.today }">
                  <span class="day-head">
                    <b>{{ dayLabel(d) }}</b>
                    <span class="mono">{{ dayDate(d) }}</span>
                  </span>
                  <RouterLink
                    v-for="e in d.entries"
                    :key="`${e.video.id}-${e.kind}-${e.ep}`"
                    :to="entryTo(e)"
                    class="entry"
                    :class="[e.kind, { hot: e.kind === 'updated' && freshIds.has(e.video.id) }]"
                  >
                    <span class="t">{{ e.video.title }}</span>
                    <span class="l">{{ entryLine(e) }}</span>
                  </RouterLink>
                  <span v-if="!d.entries.length" class="none">没有更新</span>
                </li>
              </ol>
            </div>
          </section>

          <section v-if="data.items.length" id="all" class="all" aria-labelledby="h-all">
            <div class="toolbar">
              <h2 id="h-all">全部在追</h2>
              <div class="chips" role="group" aria-label="筛选">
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
              <label class="sort">
                排序
                <select v-model="sort" class="input sm">
                  <option v-for="s in SORTS" :key="s.key" :value="s.key">{{ s.label }}</option>
                </select>
              </label>
            </div>

            <div class="legend" aria-hidden="true">
              <span><i class="c seen" />看过</span>
              <span><i class="c fresh" />上次看完后新出</span>
              <span><i class="c aired" />已更新没看</span>
              <span><i class="c future" />还没播</span>
            </div>

            <div v-for="g in groups" :key="g.key" class="group">
              <h3 :class="g.tone">
                {{ g.title }}<span class="mono n">{{ g.items.length }}</span>
                <span v-if="g.hint" class="hint">{{ g.hint }}</span>
              </h3>
              <ul class="rows">
                <li v-for="i in g.items" :key="i.video.id" class="item" :class="{ fresh: i.freshEps > 0 }">
                  <RouterLink :to="`/v/${i.video.id}`" class="thumb" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
                    <img
                      v-if="poster(i)"
                      :src="poster(i)!"
                      alt=""
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="brokenPosters.add(i.video.id)"
                    />
                    <span v-else class="ph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
                    <span v-if="i.freshEps > 0" class="corner mono" aria-hidden="true">+{{ i.freshEps }}</span>
                  </RouterLink>

                  <div class="body">
                    <div class="title-row">
                      <RouterLink :to="`/v/${i.video.id}`" class="name" :title="i.video.title">{{ i.video.title }}</RouterLink>
                      <span v-if="i.video.isFinished && i.group !== 'caught'" class="badge done">已完结</span>
                    </div>
                    <span class="status">{{ meta(i) }}</span>
                    <span class="when" :class="{ hot: i.freshEps > 0 }">{{ when(i) }}</span>
                  </div>

                  <div class="progress">
                    <div v-if="totalOf(i) <= GRID_MAX" class="cells" role="img" :aria-label="ratio(i)">
                      <i v-for="(c, n) in cells(i)" :key="n" class="c" :class="c" />
                    </div>
                    <div v-else class="track" role="img" :aria-label="ratio(i)">
                      <i class="aired" :style="{ width: bars(i).aired }" />
                      <i v-if="i.freshEps > 0" class="new" :style="{ left: bars(i).freshLeft, width: bars(i).fresh }" />
                      <i class="seen" :style="{ width: bars(i).seen }" />
                    </div>
                    <span class="mono ratio">{{ ratio(i) }}</span>
                  </div>

                  <div class="ops">
                    <RouterLink v-if="i.cta" :to="playTo(i)" class="cta" :class="{ quiet: i.freshEps === 0 }">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                      {{ i.cta.label }}
                    </RouterLink>
                    <span v-else class="caught">{{ i.video.isFinished ? '已看完' : '已追平' }}</span>
                    <button
                      type="button"
                      class="icon-btn"
                      :class="{ on: i.notify }"
                      :aria-pressed="i.notify"
                      :aria-label="`${i.video.title} 更新提醒：${i.notify ? '已开启' : '已关闭'}`"
                      :title="i.notify ? '更新提醒已开启' : '更新提醒已关闭'"
                      @click="toggleNotify(i)"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" />
                        <path v-if="!i.notify" d="M3 3l18 18" />
                      </svg>
                    </button>
                    <button type="button" class="icon-btn" :aria-label="`不再追 ${i.video.title}`" title="取消追剧" @click="unfollow(i)">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                    </button>
                  </div>
                </li>
              </ul>
            </div>
          </section>
        </div>

        <aside class="side" :class="{ first: inbox?.unread }">
          <section class="panel" aria-labelledby="h-inbox">
            <div class="panel-head">
              <h2 id="h-inbox">通知 <span v-if="inbox?.unread" class="count mono">{{ inbox.unread }}</span></h2>
              <button type="button" class="btn ghost small" :disabled="!inbox?.unread" @click="readAll">全部已读</button>
            </div>
            <p v-if="!inbox?.items.length" class="faint small">还没有通知。追的剧更新、预约的剧上线时会出现在这里。</p>
            <ul v-else class="notes">
              <li v-for="n in inbox.items" :key="n.id">
                <button type="button" class="note" :class="{ unread: !n.readAt }" @click="open(n)">
                  <span class="dot" :class="n.kind" aria-hidden="true" />
                  <span class="text">
                    <span class="t">{{ n.title }}</span>
                    <span v-if="n.body" class="faint small">{{ n.body }}</span>
                    <span class="faint xs">{{ ago(n.createdAt) }}<template v-if="delivery(n)"> · {{ delivery(n) }}</template></span>
                  </span>
                  <span v-if="!n.readAt" class="sr-only">（未读）</span>
                </button>
              </li>
            </ul>
            <RouterLink to="/settings" class="faint small more-link">推送渠道与免打扰设置 →</RouterLink>
          </section>

          <section class="panel" aria-labelledby="h-kw">
            <div class="kw-head">
              <h2 id="h-kw">预约还没收录的剧</h2>
              <span class="faint small">任一采集源收录后提醒你，并自动加进追剧</span>
            </div>
            <form class="kw-form" @submit.prevent="addKeyword">
              <label class="sr-only" for="kw-input">预约的片名</label>
              <input id="kw-input" v-model="keyword" class="input" maxlength="40" placeholder="输入片名" />
              <button class="btn" type="submit" :disabled="!keyword.trim()">预约</button>
            </form>
            <p v-if="kwError" class="error-box">{{ kwError }}</p>
            <ul v-if="pendingKeywords.length || matchedKeywords.length" class="kw-list">
              <li v-for="k in pendingKeywords" :key="k.id">
                <span class="kw-text">
                  <b>“{{ k.keyword }}”</b>
                  <span class="faint xs">{{ ago(k.createdAt) }}预约 · 等待收录</span>
                </span>
                <button type="button" class="btn ghost small" :aria-label="`取消预约 ${k.keyword}`" @click="removeKeyword(k.id)">取消</button>
              </li>
              <li v-for="k in matchedKeywords" :key="k.id">
                <span class="kw-text">
                  <b>“{{ k.keyword }}”</b>
                  <span class="xs ok">已上线 · <RouterLink :to="`/v/${k.matched!.id}`">《{{ k.matched!.title }}》</RouterLink></span>
                </span>
                <button type="button" class="btn ghost small" :aria-label="`删除预约记录 ${k.keyword}`" @click="removeKeyword(k.id)">删除</button>
              </li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
h1 { margin: 0; font-size: 32px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent); font-weight: 600; }
.small { font-size: 13px; }
.xs { font-size: 12px; }
.ok { color: var(--ok); }
.ok a { color: var(--ok); text-decoration: underline; }

.sec-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.sec-head h2 { margin: 0; font-size: 18px; }
.sec-head .hint { font-size: 13px; color: var(--text-3); }
.sec-head .more { margin-left: auto; font-size: 14px; color: var(--text-2); }
.sec-head .more:hover { color: var(--accent); }

/* ---------- 接着看 ---------- */
.upnext { margin-bottom: 40px; }
.upnext .sec-head h2 { font-size: 20px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 20px; }
.cards.few { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
.card-next { display: flex; flex-direction: column; gap: 10px; color: var(--text); min-width: 0; }
.backdrop {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: var(--r-md);
  overflow: hidden;
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.36), inset 0 0 0 1px rgb(255 248 235 / 0.08);
  transition: transform var(--t-mid) var(--ease), box-shadow var(--t-mid) var(--ease);
}
.backdrop .blur { position: absolute; inset: -10%; width: 120%; height: 120%; object-fit: cover; filter: blur(26px) brightness(0.55) saturate(1.2); transition: transform 360ms var(--ease); }
.glyph { position: absolute; right: -10px; top: -22px; font-size: 124px; font-weight: 700; line-height: 1; color: rgb(255 255 255 / 0.07); white-space: nowrap; }
.scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgb(12 11 10 / 0.04) 26%, rgb(12 11 10 / 0.88) 100%); }
.fresh-tag { position: absolute; left: 12px; top: 12px; height: 24px; padding: 0 10px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-size: 11.5px; font-weight: 700; display: inline-flex; align-items: center; box-shadow: 0 2px 8px rgb(0 0 0 / 0.35); }
.overlay { position: absolute; left: 14px; right: 14px; bottom: 16px; display: flex; align-items: flex-end; gap: 13px; }
.mini-poster { flex: 0 0 54px; height: 81px; border-radius: var(--r-xs); overflow: hidden; box-shadow: 0 8px 20px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 248 235 / 0.12); display: grid; place-items: center; font-size: 15px; color: rgb(255 255 255 / 0.7); }
.mini-poster img { width: 100%; height: 100%; object-fit: cover; }
.ep-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.kicker { font-size: 12px; color: #ddd5ca; }
.ep { font-size: 21px; font-weight: 700; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.play { flex: 0 0 46px; height: 46px; border-radius: 999px; background: var(--text); color: var(--accent-ink); display: grid; place-items: center; box-shadow: 0 4px 14px rgb(0 0 0 / 0.35); transition: transform var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
.play.hot { background: var(--accent); }
.card-next:hover .play { transform: scale(1.08); }
.card-next:hover .backdrop { transform: translateY(-3px); box-shadow: 0 14px 32px rgb(0 0 0 / 0.52), 0 0 0 1px rgb(242 166 59 / 0.36); }
.card-next:hover .backdrop .blur { transform: scale(1.06); }
.edge { position: absolute; left: 0; right: 0; bottom: 0; height: 3.5px; background: rgb(255 255 255 / 0.14); }
.edge i { display: block; height: 100%; background: var(--accent); }
.caption { display: flex; flex-direction: column; gap: 2px; padding: 0 2px; min-width: 0; }
.caption .name { font-size: 15.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: color var(--t-fast) var(--ease); }
.card-next:hover .name { color: var(--accent); }
.caption .sub { font-size: 12.5px; color: var(--text-3); }
.caption .sub.hot { color: var(--accent); }

/* ---------- 主体两栏 ---------- */
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 344px; gap: 34px; align-items: start; }
.main { display: grid; gap: 36px; min-width: 0; }
.main > * { min-width: 0; }

.blank { padding: 52px 32px; border: 1px dashed var(--line); border-radius: var(--r-lg); background: var(--surface); display: grid; justify-items: center; gap: 12px; text-align: center; }
.blank h2 { margin: 0; font-size: 20px; }
.blank p { margin: 0; max-width: 440px; font-size: 14px; color: var(--text-2); }
.blank-icon { width: 56px; height: 56px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--line); color: var(--accent); display: grid; place-items: center; }
.blank-ops { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; margin-top: 8px; }

/* ---------- 这几天的更新 ---------- */
.days-scroll { position: relative; overflow-x: auto; border: 1px solid var(--line); border-radius: var(--r-md); box-shadow: var(--rim); }
.days-grid { list-style: none; margin: 0; padding: 0; min-width: 760px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.days-grid > li { min-height: 120px; padding: 12px; border-left: 1px solid var(--line-soft); background: var(--surface); display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.days-grid > li:first-child { border-left: 0; }
.days-grid > li.today { background: linear-gradient(180deg, rgb(242 166 59 / 0.07) 0%, var(--surface) 72px); box-shadow: inset 0 2px 0 var(--accent); }
.day-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; font-size: 13px; color: var(--text-2); }
.today .day-head b { color: var(--accent); }
.day-head .mono { font-size: 11px; color: var(--text-3); }
.entry { display: flex; flex-direction: column; padding: 6px 8px; border-radius: var(--r-sm); background: var(--surface-2); color: var(--text); font-size: 12px; line-height: 1.42; min-width: 0; transition: background-color var(--t-fast) var(--ease); }
.entry:hover { background: var(--surface-3); color: var(--text); }
.entry .t { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.entry .l { color: var(--text-2); }
.entry.hot { background: var(--accent-soft); }
.entry.hot .l { color: var(--accent); }
.entry.expected, .entry.aired { background: transparent; box-shadow: inset 0 0 0 1px var(--line); }
.entry.expected .l { color: var(--text-3); }
.none { font-size: 12px; color: var(--text-3); opacity: 0.65; }

/* ---------- 全部在追 ---------- */
.all { display: grid; gap: 16px; scroll-margin-top: 88px; }
@media (max-width: 760px) { .all { scroll-margin-top: 190px; } }
.toolbar { display: flex; align-items: center; gap: 12px 16px; flex-wrap: wrap; }
.toolbar h2 { margin: 0; font-size: 18px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.pill { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text-2); font-size: 13px; cursor: pointer; transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.pill:hover { color: var(--text); border-color: var(--line-strong); background: rgb(244 239 230 / 0.04); }
.pill .mono { font-size: 12px; opacity: 0.75; }
.pill.on { background: var(--text); border-color: var(--text); color: var(--bg); font-weight: 600; }
.sort { margin-left: auto; display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-3); white-space: nowrap; }

.legend { display: flex; gap: 16px; flex-wrap: wrap; font-size: 12px; color: var(--text-3); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }

.c { display: block; width: 9px; height: 12px; border-radius: 2px; }
.c.seen { background: var(--accent); }
.c.fresh { background: rgb(242 166 59 / 0.35); box-shadow: inset 0 0 0 1px var(--accent); }
.c.aired { background: #4a443d; }
.c.future { box-shadow: inset 0 0 0 1px #3a352f; }

.group h3 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 10px; font-size: 14px; font-weight: 600; }
.group h3 .n { font-size: 12px; font-weight: 500; color: var(--text-3); }
.group h3 .hint { font-size: 12px; font-weight: 400; color: var(--text-3); }
.group h3.accent { color: var(--accent); }
.group h3.ok { color: var(--ok); }
.group h3.muted { color: var(--text-2); }

.rows { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); box-shadow: var(--rim); overflow: hidden; }
.item { display: grid; grid-template-columns: 48px minmax(0, 1fr) minmax(200px, 320px) auto; align-items: center; gap: 14px 24px; padding: 14px 16px; border-top: 1px solid var(--line-soft); transition: background-color var(--t-fast) var(--ease); }
.item:hover { background: rgb(244 239 230 / 0.025); }
.item:first-child { border-top: 0; }
.item.fresh { background: rgb(242 166 59 / 0.045); box-shadow: inset 3px 0 0 var(--accent); }
.item.fresh:hover { background: rgb(242 166 59 / 0.07); }
.thumb { position: relative; width: 48px; aspect-ratio: 2 / 3; border-radius: var(--r-xs); overflow: visible; }
.thumb img { width: 100%; height: 100%; object-fit: cover; border-radius: var(--r-xs); box-shadow: 0 2px 8px rgb(0 0 0 / 0.3); }
.ph { display: grid; place-items: center; height: 100%; font-size: 13px; color: rgb(255 255 255 / 0.7); }
.corner { position: absolute; top: -6px; right: -8px; padding: 0 5px; border-radius: 5px; font-size: 11px; font-weight: 700; line-height: 18px; background: var(--accent); color: var(--accent-ink); box-shadow: 0 2px 6px rgb(0 0 0 / 0.4); }
.body { min-width: 0; display: grid; gap: 3px; }
.title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.name { min-width: 0; font-weight: 600; font-size: 15.5px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name:hover { color: var(--accent); }
.badge { flex: none; padding: 0 8px; border-radius: 999px; font-size: 12px; line-height: 20px; }
.badge.done { color: var(--ok-text); background: var(--ok-soft); }
.status { font-size: 13px; color: var(--text-2); }
.when { font-size: 12px; color: var(--text-3); }
.when.hot { color: var(--accent); }

.progress { display: grid; gap: 6px; min-width: 0; }
.cells { display: flex; flex-wrap: wrap; gap: 3px; }
.track { position: relative; height: 6px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.track i { position: absolute; left: 0; top: 0; bottom: 0; }
.track .aired { background: #4a443d; }
.track .new { background: rgb(242 166 59 / 0.45); }
.track .seen { background: var(--accent); }
.ratio { font-size: 11px; color: var(--text-3); white-space: nowrap; }

.ops { display: flex; align-items: center; gap: 4px; justify-content: flex-end; }
.cta { display: inline-flex; align-items: center; gap: 6px; height: 38px; margin-right: 6px; padding: 0 16px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-weight: 600; font-size: 13.5px; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease); }
.cta:hover { color: var(--accent-ink); background: var(--accent-hover); }
.cta:active { transform: scale(0.97); }
.cta.quiet { background: var(--surface-2); border: 1px solid var(--line); color: var(--text); }
.cta.quiet:hover { color: var(--text); background: var(--surface-3); border-color: var(--line-strong); }
.caught { margin-right: 6px; padding: 0 10px; font-size: 13px; color: var(--text-3); }
.icon-btn { width: 38px; height: 38px; border-radius: 999px; border: 0; background: transparent; color: var(--text-3); cursor: pointer; display: grid; place-items: center; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.icon-btn:hover { color: var(--text); background: var(--surface-2); }
.icon-btn.on { color: var(--accent); }

/* ---------- 右栏 ---------- */
.side { position: sticky; top: 82px; display: grid; gap: 20px; }
.panel { padding: 18px 20px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); display: grid; gap: 10px; }
.panel h2 { margin: 0; font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.count { font-size: 11.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); }
.notes { list-style: none; margin: 0; padding: 0; max-height: 46vh; overflow-y: auto; }
.note { display: flex; gap: 12px; width: 100%; padding: 10px 6px; border: 0; border-top: 1px solid var(--line-soft); border-radius: 0; background: none; text-align: left; cursor: pointer; color: var(--text-2); transition: background-color var(--t-fast) var(--ease); }
.note:hover { background: rgb(244 239 230 / 0.035); }
.note.unread { color: var(--text); }
.note:hover .t { color: var(--accent); }
.dot { flex: 0 0 8px; height: 8px; margin-top: 8px; border-radius: 999px; background: transparent; }
.note.unread .dot { background: var(--accent); }
.note.unread .dot.line { background: var(--bad); }
.note.unread .dot.finished, .note.unread .dot.online { background: var(--ok); }
.text { display: grid; gap: 2px; font-size: 13.5px; min-width: 0; }
.more-link:hover { color: var(--accent); }
.kw-head { display: grid; gap: 2px; }
.kw-form { display: flex; gap: 8px; }
.kw-form .input { flex: 1; min-width: 0; }
.kw-list { list-style: none; margin: 0; padding: 0; display: grid; }
.kw-list li { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line-soft); }
.kw-text { flex: 1; min-width: 0; display: grid; font-size: 13.5px; }

@media (max-width: 1180px) {
  .item { grid-template-columns: 48px minmax(0, 1fr) auto; }
  .progress { grid-column: 2 / -1; grid-row: 2; max-width: 420px; }
}
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .side { position: static; }
  /* 有未读通知时才把右栏提到列表前面 */
  .side.first { order: -1; }
  .notes { max-height: 320px; }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .upnext { margin-bottom: 28px; }
  .cards, .cards.few { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding: 0 14px; gap: 12px; margin: 0 -14px; padding: 0 14px 10px; }
  .card-next { flex: 0 0 272px; scroll-snap-align: start; }
  .ep { font-size: 19px; }
  .mini-poster { display: none; }
  .item { grid-template-columns: 44px minmax(0, 1fr); gap: 10px 12px; align-items: start; padding: 12px; }
  .progress { grid-column: 2; grid-row: auto; }
  .ops { grid-column: 1 / -1; justify-content: flex-end; }
  .cta { margin-right: auto; }
  .sort { margin-left: 0; }
}
</style>
