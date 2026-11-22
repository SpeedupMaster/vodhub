<script setup lang="ts">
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

const GROUPS = [
  { key: 'new', title: '有新集', tone: 'accent' },
  { key: 'finished', title: '已完结 · 还没看完', tone: 'ok' },
  { key: 'caught', title: '已追平', tone: 'muted' },
] as const;

const groups = computed(() =>
  GROUPS.map((g) => ({ ...g, items: data.value?.items.filter((i) => i.group === g.key) ?? [] })).filter((g) => g.items.length > 0),
);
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

/** 进度条：已播出 / 总集数，已看 / 总集数 */
function bars(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  const total = Math.max(i.video.totalEps ?? 0, latest, 1);
  return { aired: `${(latest / total) * 100}%`, seen: `${(i.seenEp / total) * 100}%` };
}

function ratio(i: FollowItem) {
  const latest = i.video.latestEp ?? 0;
  return i.video.totalEps && i.video.totalEps > latest ? `${i.seenEp} / ${latest} / ${i.video.totalEps}` : `${i.seenEp} / ${latest}`;
}

function next(i: FollowItem) {
  if (i.video.isFinished) return '已完结';
  const latest = i.video.latestEp;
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
      <h1 class="title-serif">我的追剧</h1>
      <nav class="tabs" aria-label="我的">
        <RouterLink to="/following" class="tab on" aria-current="page">追剧 <span class="mono">{{ data?.items.length ?? '' }}</span></RouterLink>
        <RouterLink to="/calendar" class="tab">更新日历</RouterLink>
        <RouterLink to="/history" class="tab">观看记录</RouterLink>
        <RouterLink to="/settings" class="tab">推送设置</RouterLink>
        <RouterLink to="/account" class="tab">账号</RouterLink>
      </nav>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-else-if="!data" class="empty">加载中…</p>
    <div v-else class="layout">
      <div class="main">
        <div v-if="!data.items.length && !data.keywords.length" class="card blank">
          <p>还没有追剧。</p>
          <p class="faint">在影片详情页点“追剧”，有新集时会提醒你；还没收录的剧可以在下面预约。</p>
        </div>

        <section v-for="g in groups" :key="g.key" class="group">
          <h2 :class="g.tone">{{ g.title }}<span class="mono faint">{{ g.items.length }}</span></h2>
          <ul class="rows">
            <li v-for="i in g.items" :key="i.video.id" class="item">
              <RouterLink :to="`/v/${i.video.id}`" class="thumb" :aria-label="`${i.video.title} 详情`">
                <img
                  v-if="i.video.poster && !brokenPosters.has(i.video.id)"
                  :src="i.video.poster"
                  alt=""
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  @error="brokenPosters.add(i.video.id)"
                />
                <span v-else class="title-serif" aria-hidden="true">{{ i.video.title.slice(0, 1) }}</span>
              </RouterLink>
              <div class="body">
                <RouterLink :to="`/v/${i.video.id}`" class="name">{{ i.video.title }}</RouterLink>
                <span class="muted small">{{ meta(i) }}</span>
                <div class="progress">
                  <div class="track" aria-hidden="true">
                    <i class="aired" :style="{ width: bars(i).aired }" />
                    <i class="seen" :style="{ width: bars(i).seen }" />
                  </div>
                  <span class="mono faint xs" :title="'已看 / 已更新' + (i.video.totalEps ? ' / 总集数' : '')">{{ ratio(i) }}</span>
                </div>
              </div>
              <span class="next muted small">{{ next(i) }}</span>
              <div class="ops">
                <RouterLink v-if="i.cta" :to="playTo(i)" class="cta">{{ i.cta.label }}</RouterLink>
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
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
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
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 14px; border-radius: 999px; color: var(--text-2); }
.tab.on { background: var(--surface-2); color: var(--accent); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 28px; align-items: start; }
.main { display: grid; gap: 28px; min-width: 0; }
.blank { padding: 28px; text-align: center; }
.blank p { margin: 4px 0; }
.group h2 { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; font-size: 15px; }
.group h2.accent { color: var(--accent); }
.group h2.ok { color: var(--ok); }
.group h2.muted { color: var(--text-2); }
.rows { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
.item { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 20px; padding: 14px 18px; background: #131110; }
.item + .item { border-top: 1px solid #221f1c; }
.thumb { flex: 0 0 52px; height: 78px; border-radius: 6px; overflow: hidden; background: var(--surface-2); display: grid; place-items: center; color: var(--text-3); font-size: 20px; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.body { flex: 1 1 220px; min-width: 0; display: grid; gap: 4px; }
.name { font-weight: 700; font-size: 16px; }
.small { font-size: 13px; }
.xs { font-size: 12px; }
.progress { display: flex; align-items: center; gap: 10px; max-width: 360px; }
.track { flex: 1; height: 4px; border-radius: 2px; background: var(--line); position: relative; overflow: hidden; }
.track i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 2px; }
.track .aired { background: #4a443d; }
.track .seen { background: var(--accent); }
.next { flex: 0 0 auto; min-width: 140px; }
.ops { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; }
.cta { display: inline-flex; align-items: center; height: 40px; padding: 0 16px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-weight: 700; font-size: 14px; white-space: nowrap; }
.cta:hover { color: var(--accent-ink); filter: brightness(1.08); }
.icon-btn { width: 44px; height: 44px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text-3); cursor: pointer; display: grid; place-items: center; }
.icon-btn:hover { color: var(--text); }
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
@media (max-width: 600px) {
  .item { padding: 12px 14px; gap: 10px 14px; }
  .next { min-width: 0; flex-basis: 100%; order: 3; }
  .ops { order: 4; margin-left: auto; }
}
</style>
