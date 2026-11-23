<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { FollowingData, FollowItem, NotificationItem, NotificationList } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api.ts';
import { unread } from '../lib/inbox.ts';
import { ago } from '../lib/time.ts';

const router = useRouter();
const data = ref<FollowingData | null>(null);
const inbox = ref<NotificationList | null>(null);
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
});

/** fresh：上次看过以后又更新了；其余按追剧进度分 */
const GROUPS = [
  { key: 'fresh', title: '有更新', hint: '上次看过以后出了新集', tone: 'accent' },
  { key: 'new', title: '在追 · 还有没看的', hint: '', tone: '' },
  { key: 'finished', title: '已完结 · 还没看完', hint: '', tone: 'ok' },
  { key: 'caught', title: '已追平', hint: '有新集会提醒你', tone: 'muted' },
] as const;
const sectionOf = (i: FollowItem) => (i.freshEps > 0 ? 'fresh' : i.group);

const groups = computed(() =>
  GROUPS.map((g) => ({ ...g, items: data.value?.items.filter((i) => sectionOf(i) === g.key) ?? [] })).filter((g) => g.items.length > 0),
);
const freshCount = computed(() => data.value?.items.filter((i) => i.freshEps > 0).length ?? 0);
const pendingKeywords = computed(() => data.value?.keywords.filter((k) => !k.matched) ?? []);
const matchedKeywords = computed(() => data.value?.keywords.filter((k) => k.matched) ?? []);

function meta(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  if (!latest) return '暂无剧集';
  if (i.group === 'caught') return i.video.isFinished ? `已看完 · 共 ${latest} 集` : `已追平 · 看到第 ${i.seenEp} 集`;
  if (i.group === 'finished') return i.history ? `看到 ${i.history.epLabel} · 还剩 ${i.newEps} 集` : `还没开始看 · 共 ${latest} 集`;
  if (!i.history) return `还没开始看 · 已更新 ${latest} 集`;
  return `看到 ${i.history.epLabel} · ${i.newEps} 集没看`;
}

/** 进度条三段：已看、已更新（其中新出的单独标亮）、还没播 */
function bars(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = Math.max(i.video.totalEps ?? 0, latest, 1);
  const pct = (n: number) => `${(n / total) * 100}%`;
  return { aired: pct(latest), seen: pct(i.seenEp), freshLeft: pct(latest - i.freshEps), fresh: pct(i.freshEps) };
}

/** 进度文字：看了几集 / 更新到几集 / 全多少集 */
function ratio(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = i.video.totalEps && i.video.totalEps > latest ? ` / 全 ${i.video.totalEps} 集` : '';
  return `已看 ${i.seenEp} / 更新到 ${latest}${total}`;
}

function when(i: FollowItem) {
  const latest = i.video.latestEp;
  if (i.video.isFinished) return latest ? `已完结 · 共 ${latest} 集` : '已完结';
  return latest ? `${ago(i.video.updatedAt)}更新至第 ${latest} 集` : '等待更新';
}

const playTo = (i: FollowItem) => `/play/${i.video.id}${i.cta?.epKey ? `?ep=${i.cta.epKey}` : ''}`;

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
          <b v-if="freshCount">{{ freshCount }} 部有更新</b>
          <template v-else>上次看过以后没有新更新</template>
        </span>
      </div>
      <MyTabs :follow-count="data?.items.length ?? null" />
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!data" class="empty">加载中…</p>
    <div v-else class="layout">
      <div class="main">
        <div v-if="!data.items.length && !data.keywords.length" class="card blank">
          <p>还没有追剧。</p>
          <p class="faint">在影片详情页点“追剧”，有新集时会提醒你；还没收录的剧可以在下面预约。</p>
        </div>

        <section v-for="g in groups" :key="g.key" class="group" :aria-label="g.title">
          <h2 :class="g.tone">
            {{ g.title }}<span class="mono n">{{ g.items.length }}</span>
            <span v-if="g.hint" class="hint">{{ g.hint }}</span>
          </h2>
          <ul class="rows">
            <li v-for="i in g.items" :key="i.video.id" class="item" :class="{ fresh: i.freshEps > 0 }">
              <RouterLink :to="`/v/${i.video.id}`" class="thumb" :aria-label="`${i.video.title} 详情`">
                <img
                  v-if="i.video.poster && !brokenPosters.has(i.video.id)"
                  :src="i.video.poster"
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
                  <span v-if="i.freshEps > 0" class="badge">新出 {{ i.freshEps }} 集</span>
                  <span v-else-if="i.video.isFinished" class="badge done">已完结</span>
                </div>
                <span class="status">{{ meta(i) }}</span>
                <div class="progress">
                  <div class="track" aria-hidden="true">
                    <i class="aired" :style="{ width: bars(i).aired }" />
                    <i v-if="i.freshEps > 0" class="new" :style="{ left: bars(i).freshLeft, width: bars(i).fresh }" />
                    <i class="seen" :style="{ width: bars(i).seen }" />
                  </div>
                  <span class="mono ratio">{{ ratio(i) }}</span>
                </div>
                <span class="when" :class="{ hot: i.freshEps > 0 }">{{ when(i) }}</span>
              </div>

              <div class="ops">
                <RouterLink v-if="i.cta" :to="playTo(i)" class="cta" :class="{ quiet: g.key !== 'fresh' }">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
                  {{ i.cta.label }}
                </RouterLink>
                <span v-else class="caught">已追平</span>
                <button
                  type="button"
                  class="icon-btn"
                  :class="{ on: i.notify }"
                  :aria-pressed="i.notify"
                  :aria-label="`${i.video.title} 更新提醒：${i.notify ? '已开启' : '已关闭'}`"
                  :title="i.notify ? '更新提醒已开启' : '更新提醒已关闭'"
                  @click="toggleNotify(i)"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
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
        </section>

        <section class="group">
          <h2 class="muted">预约中 · 尚未收录<span class="mono faint">{{ pendingKeywords.length }}</span></h2>
          <div class="card kw">
            <form class="kw-form" @submit.prevent="addKeyword">
              <label class="sr-only" for="kw-input">预约的片名</label>
              <input id="kw-input" v-model="keyword" class="input" maxlength="40" placeholder="输入片名，收录后提醒并自动追剧" />
              <button class="btn" type="submit" :disabled="!keyword.trim()">预约</button>
            </form>
            <p v-if="kwError" class="error-box">{{ kwError }}</p>
            <ul v-if="pendingKeywords.length || matchedKeywords.length" class="kw-list">
              <li v-for="k in pendingKeywords" :key="k.id">
                <span>“{{ k.keyword }}”</span>
                <span class="faint small">{{ ago(k.createdAt) }}预约</span>
                <button type="button" class="btn ghost small" :aria-label="`取消预约 ${k.keyword}`" @click="removeKeyword(k.id)">取消</button>
              </li>
              <li v-for="k in matchedKeywords" :key="k.id">
                <span>“{{ k.keyword }}”</span>
                <span class="small ok">已上线 · <RouterLink :to="`/v/${k.matched!.id}`">《{{ k.matched!.title }}》</RouterLink></span>
                <button type="button" class="btn ghost small" :aria-label="`删除预约记录 ${k.keyword}`" @click="removeKeyword(k.id)">删除</button>
              </li>
            </ul>
          </div>
        </section>
      </div>

      <aside class="inbox card" aria-labelledby="h-inbox">
        <div class="inbox-head">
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
        <RouterLink to="/settings" class="faint small more">推送渠道与免打扰设置 →</RouterLink>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent); font-weight: 600; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 28px; align-items: start; }
.main { display: grid; gap: 28px; min-width: 0; }
.blank { padding: 28px; text-align: center; }
.blank p { margin: 4px 0; }
.group h2 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 10px; font-size: 15px; }
.group h2 .n { font-size: 12px; font-weight: 500; color: var(--text-3); }
.group h2 .hint { font-size: 12px; font-weight: 400; color: var(--text-3); }
.group h2.accent { color: var(--accent); }
.group h2.ok { color: var(--ok); }
.group h2.muted { color: var(--text-2); }
.small { font-size: 13px; }
.xs { font-size: 12px; }
.rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.item { position: relative; display: grid; grid-template-columns: 60px minmax(0, 1fr) auto; align-items: center; gap: 16px; padding: 12px 14px 12px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); transition: border-color 0.15s; }
.item:hover { border-color: #3d3832; }
/* 有更新的：边框和左侧一道强调色，底色微微发暖 */
.item.fresh { border-color: rgb(243 167 60 / 0.35); background: linear-gradient(90deg, rgb(243 167 60 / 0.08), transparent 60%), var(--surface); }
.item.fresh::before { content: ''; position: absolute; left: -1px; top: 16px; bottom: 16px; width: 3px; border-radius: 0 3px 3px 0; background: var(--accent); }
.thumb { position: relative; width: 60px; aspect-ratio: 2 / 3; border-radius: 6px; overflow: hidden; background: var(--surface-2); }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.ph { display: grid; place-items: center; height: 100%; font-size: 17px; color: var(--text-3); background: #1c1916; }
.corner { position: absolute; top: 4px; right: 4px; padding: 0 5px; border-radius: 4px; font-size: 11px; font-weight: 700; line-height: 18px; background: var(--accent); color: var(--accent-ink); }
.body { min-width: 0; display: grid; gap: 4px; }
.title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.name { min-width: 0; font-weight: 700; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name:hover { color: var(--accent); }
.badge { flex: none; padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 600; line-height: 20px; color: var(--accent); background: rgb(243 167 60 / 0.14); }
.badge.done { color: var(--ok); background: rgb(79 192 141 / 0.12); }
.status { font-size: 13px; color: var(--text-2); }
.progress { display: flex; align-items: center; gap: 10px; max-width: 440px; margin-top: 2px; }
.track { flex: 1; height: 4px; border-radius: 2px; background: var(--line); position: relative; overflow: hidden; }
.track i { position: absolute; left: 0; top: 0; bottom: 0; }
.track .aired { background: #4a443d; }
.track .new { background: rgb(243 167 60 / 0.45); }
.track .seen { background: var(--accent); }
.ratio { flex: none; font-size: 11px; color: var(--text-3); white-space: nowrap; }
.when { font-size: 12px; color: var(--text-3); }
.when.hot { color: var(--accent); }
.ops { display: flex; align-items: center; gap: 4px; }
.cta { display: inline-flex; align-items: center; gap: 6px; height: 36px; margin-right: 6px; padding: 0 16px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-weight: 700; font-size: 14px; white-space: nowrap; }
.cta:hover { color: var(--accent-ink); filter: brightness(1.08); }
.cta.quiet { background: var(--surface-2); color: var(--text); font-weight: 600; }
.cta.quiet:hover { color: var(--text); background: #2a2622; }
.caught { margin-right: 6px; padding: 0 8px; font-size: 13px; color: var(--text-3); }
.icon-btn { width: 36px; height: 36px; border-radius: 999px; border: 0; background: transparent; color: var(--text-3); cursor: pointer; display: grid; place-items: center; }
.icon-btn:hover { color: var(--text); background: var(--surface-2); }
.icon-btn.on { color: var(--accent); }
.kw { padding: 14px 16px; display: grid; gap: 10px; }
.kw-form { display: flex; gap: 8px; }
.kw-list { list-style: none; margin: 0; padding: 0; display: grid; }
.kw-list li { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line); }
.kw-list li > :first-child { font-weight: 600; }
.kw-list li > .btn { margin-left: auto; }
.ok { color: var(--ok); }
.ok a { color: var(--ok); text-decoration: underline; }
.inbox { position: sticky; top: 80px; padding: 18px 20px; display: grid; gap: 8px; }
.inbox-head { display: flex; align-items: center; justify-content: space-between; }
.inbox-head h2 { margin: 0; font-size: 16px; display: flex; align-items: center; gap: 6px; }
.count { font-size: 12px; font-weight: 700; padding: 0 7px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); }
.notes { list-style: none; margin: 0; padding: 0; max-height: 60vh; overflow-y: auto; }
.note { display: flex; gap: 12px; width: 100%; padding: 10px 0; border: 0; border-top: 1px solid var(--line); background: none; text-align: left; cursor: pointer; color: var(--text-2); }
.note.unread { color: var(--text); }
.note:hover .t { color: var(--accent); }
.dot { flex: 0 0 8px; height: 8px; margin-top: 8px; border-radius: 999px; background: transparent; }
.note.unread .dot { background: var(--accent); }
.note.unread .dot.line { background: var(--bad); }
.note.unread .dot.finished, .note.unread .dot.online { background: var(--ok); }
.text { display: grid; gap: 2px; font-size: 14px; min-width: 0; }
.more { margin-top: 4px; }
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .inbox { position: static; order: -1; }
  .notes { max-height: 320px; }
}
@media (max-width: 640px) {
  .item { grid-template-columns: 56px minmax(0, 1fr); gap: 10px 12px; align-items: start; }
  .thumb { width: 56px; }
  .ops { grid-column: 1 / -1; justify-content: flex-end; }
  .cta { margin-right: auto; }
  .ratio { display: none; }
}
</style>
