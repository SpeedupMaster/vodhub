<script setup lang="ts">
import type { HomeData, RecommendItem, UpNextItem, VideoCard } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { api } from '../api.ts';
import PosterCard from '../components/PosterCard.vue';
import { fitRows } from '../lib/gridRows.ts';

const data = ref<HomeData | null>(null);
const error = ref('');
/** 为你推荐（M10）：单独加载，算得慢也不耽误首页 */
const picks = ref<RecommendItem[]>([]);
const pickRows = computed(() => fitRows(picks.value));

/** 接着看里选中的那部（横幅显示它） */
const sel = ref(0);
/** 片库最新当前分类 */
const catId = ref<number | null>(null);

onMounted(async () => {
  void api
    .recommend()
    .then((r) => (picks.value = r))
    .catch(() => undefined);
  try {
    data.value = await api.home();
  } catch (e) {
    error.value = (e as Error).message;
  }
});

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

/** 和服务端一致：看了九成以上或只剩 2 分钟算看完 */
const inProgress = (i: UpNextItem) => {
  const h = i.history;
  if (!h || h.durationSec <= 0 || h.positionSec <= 0) return false;
  return h.positionSec / h.durationSec < 0.9 && h.durationSec - h.positionSec > 120;
};

const statusText = (v: VideoCard) => {
  if (!v.isFinished && v.latestEp && v.latestEp > 1) return `更新至第 ${v.latestEp} 集`;
  if (v.isFinished && v.totalEps && v.totalEps > 1) return `全 ${v.totalEps} 集`;
  return v.remarks ?? '';
};

const catName = computed(() => new Map(data.value?.latest.map((b) => [b.category.id, b.category.name]) ?? []));

const upNext = computed(() =>
  (data.value?.upNext ?? []).map((i) => {
    const going = inProgress(i);
    const h = i.history;
    const latest = i.video.latestEp ?? 0;
    const tag = going
      ? `看到 ${clock(h!.positionSec)}`
      : i.freshEps > 0
        ? `新出 ${i.freshEps} 集`
        : i.newEps > 0
          ? `${i.newEps} 集没看`
          : '下一集已更新';
    let progressLabel: string;
    let pct: number;
    if (going) {
      progressLabel = `${h!.epLabel} 看到 ${clock(h!.positionSec)} / ${clock(h!.durationSec)}`;
      pct = h!.positionSec / h!.durationSec;
    } else if (i.following && !h) {
      progressLabel = latest ? `追了还没开始看，已更新 ${latest} 集` : '追了还没开始看';
      pct = 0;
    } else if (i.following && latest) {
      const seen = Math.max(0, latest - i.newEps);
      progressLabel = `已看 ${seen} 集，还有 ${i.newEps} 集没看`;
      pct = seen / latest;
    } else {
      progressLabel = h ? `${h.epLabel} 已看完` : '';
      pct = h && latest ? Math.min(1, (latest - 1) / latest) : 0;
    }
    return {
      item: i,
      fresh: !going && (i.freshEps > 0 || i.newEps > 0),
      tag,
      kicker: i.following
        ? i.freshEps > 0
          ? `追剧更新 · 新出 ${i.freshEps} 集`
          : `在追 · ${i.newEps} 集没看`
        : going
          ? '没看完'
          : '下一集已更新',
      meta: [i.video.year, i.video.area, i.video.categoryId != null ? catName.value.get(i.video.categoryId) : null, statusText(i.video)]
        .filter(Boolean)
        .join(' · '),
      progressLabel,
      pct,
      cta: going ? `从 ${clock(h!.positionSec)} 接着看` : i.cta.label,
      to: `/play/${i.video.id}${i.cta.epKey ? `?ep=${i.cta.epKey}` : ''}`,
      thumb: i.backdrop ?? i.video.poster,
    };
  }),
);

/** 没有接着看时，横幅放片库里最新更新的一部 */
const fallback = computed(() => {
  const v = data.value?.latest.find((b) => b.items.length)?.items[0];
  if (!v) return null;
  return {
    video: v,
    meta: [v.year, v.area, v.categoryId != null ? catName.value.get(v.categoryId) : null, statusText(v)].filter(Boolean).join(' · '),
  };
});

const hero = computed(() => upNext.value[Math.min(sel.value, upNext.value.length - 1)] ?? null);
const heroVideo = computed(() => hero.value?.item.video ?? fallback.value?.video ?? null);
const heroImage = computed(() => hero.value?.item.backdrop ?? null);
const heroPoster = computed(() => heroVideo.value?.poster ?? null);

const blocks = computed(() => data.value?.latest.filter((b) => b.items.length) ?? []);
const block = computed(() => blocks.value.find((b) => b.category.id === catId.value) ?? blocks.value[0] ?? null);

const dayStart = (() => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
})();
const updatedToday = (v: VideoCard) => Date.parse(v.updatedAt) >= dayStart;
</script>

<template>
  <div class="container page home">
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="data">
      <section v-if="heroVideo" class="top" aria-labelledby="h-hero">
        <div class="hero" :class="{ 'has-image': !!heroImage }">
          <img v-if="heroImage" class="hero-bg" :src="heroImage" alt="" referrerpolicy="no-referrer" />
          <img v-else-if="heroPoster" class="hero-bg blur" :src="heroPoster" alt="" referrerpolicy="no-referrer" />
          <img v-if="!heroImage && heroPoster" class="hero-poster" :src="heroPoster" alt="" referrerpolicy="no-referrer" />
          <div class="hero-shade" aria-hidden="true" />
          <div class="hero-body">
            <template v-if="hero">
              <span class="kicker" :class="{ fresh: hero.fresh }">{{ hero.kicker }}</span>
              <h1 id="h-hero" class="title-serif">{{ hero.item.video.title }}</h1>
              <p class="meta">{{ hero.meta }}</p>
              <div v-if="hero.progressLabel" class="progress-wrap">
                <span>{{ hero.progressLabel }}</span>
                <span class="bar" aria-hidden="true"><i :style="{ width: `${Math.round(hero.pct * 100)}%` }" /></span>
              </div>
              <div class="actions">
                <RouterLink :to="hero.to" class="btn primary big">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
                  </svg>
                  {{ hero.cta }}
                </RouterLink>
                <RouterLink :to="`/v/${hero.item.video.id}`" class="btn big glass">详情与选集</RouterLink>
              </div>
            </template>
            <template v-else-if="fallback">
              <span class="kicker">片库刚更新</span>
              <h1 id="h-hero" class="title-serif">{{ fallback.video.title }}</h1>
              <p class="meta">{{ fallback.meta }}</p>
              <div class="actions">
                <RouterLink :to="`/play/${fallback.video.id}`" class="btn primary big">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
                  </svg>
                  开始看
                </RouterLink>
                <RouterLink :to="`/v/${fallback.video.id}`" class="btn big glass">详情与选集</RouterLink>
              </div>
            </template>
          </div>
        </div>

        <aside v-if="upNext.length" class="queue" aria-labelledby="h-queue">
          <div class="queue-head">
            <h2 id="h-queue">接着看</h2>
            <span class="mono faint">{{ upNext.length }}</span>
            <RouterLink to="/following" class="faint">全部在追 →</RouterLink>
          </div>
          <p class="queue-hint faint">在追的新集和没看完的，按最近动静排</p>
          <ul>
            <li v-for="(q, i) in upNext" :key="q.item.video.id">
              <button type="button" :aria-pressed="i === sel" :class="{ on: i === sel }" @click="sel = i">
                <span class="thumb" aria-hidden="true">
                  <img v-if="q.thumb" :src="q.thumb" alt="" loading="lazy" referrerpolicy="no-referrer" />
                  <span v-else class="title-serif">{{ q.item.video.title.slice(0, 1) }}</span>
                  <span class="bar"><i :style="{ width: `${Math.round(q.pct * 100)}%` }" /></span>
                </span>
                <span class="q-text">
                  <span class="q-title">{{ q.item.video.title }}</span>
                  <span class="q-tag" :class="{ fresh: q.fresh }">{{ q.tag }}</span>
                </span>
              </button>
            </li>
          </ul>
        </aside>
        <aside v-else class="queue empty-queue" aria-labelledby="h-start">
          <h2 id="h-start">接着看会排在这里</h2>
          <p class="faint">看到一半的剧、追的剧出了新集，都会出现在首页最上面，点一下就从上次的位置接着放。</p>
          <div class="actions">
            <RouterLink v-if="blocks[0]" :to="`/browse/${blocks[0].category.slug}`" class="btn">按分类找剧</RouterLink>
            <RouterLink to="/search" class="btn ghost">搜索片名</RouterLink>
          </div>
        </aside>
      </section>

      <section v-if="picks.length >= 4" aria-labelledby="h-picks">
        <div class="section-head">
          <h2 id="h-picks">为你推荐</h2>
          <span class="faint small">根据你看过、在追和收藏的剧</span>
        </div>
        <div class="grid-posters picks" :class="{ 'one-row': pickRows.oneRow }">
          <PosterCard v-for="p in pickRows.items" :key="p.video.id" :video="p.video" :sub="p.reason" />
        </div>
      </section>

      <section v-if="block" aria-labelledby="h-latest">
        <div class="section-head latest-head">
          <h2 id="h-latest">片库最新</h2>
          <div class="tabs" role="group" aria-label="分类">
            <button
              v-for="b in blocks"
              :key="b.category.id"
              type="button"
              :aria-pressed="b.category.id === block.category.id"
              @click="catId = b.category.id"
            >
              {{ b.category.name }}
              <span v-if="b.todayCount" class="mono" :aria-label="`今天更新 ${b.todayCount} 部`">{{ b.todayCount }}</span>
            </button>
          </div>
          <RouterLink :to="`/browse/${block.category.slug}`" class="faint more">全部{{ block.category.name }} →</RouterLink>
        </div>
        <div class="grid-posters">
          <PosterCard v-for="v in block.items" :key="v.id" :video="v" :badge="updatedToday(v) ? '今天更新' : undefined" />
        </div>
        <div class="more-row">
          <RouterLink :to="`/browse/${block.category.slug}`" class="btn">去看全部{{ block.category.name }}</RouterLink>
        </div>
      </section>

      <div v-if="!blocks.length" class="empty">
        <p>片库还是空的。</p>
        <RouterLink to="/admin/sources" class="btn primary">去添加采集源</RouterLink>
      </div>
    </template>
    <p v-else class="empty">加载中…</p>
  </div>
</template>

<style scoped>
.home { display: flex; flex-direction: column; gap: 8px; }

/* ---------------------------------------------------------------- 横幅 + 接着看 */
.top { display: flex; flex-wrap: wrap; gap: 20px; align-items: stretch; }
.hero {
  position: relative; flex: 999 1 560px; min-width: 0; min-height: 440px;
  border-radius: 18px; overflow: hidden; background: var(--surface);
  display: flex; align-items: flex-end;
}
.hero-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 25%; }
.hero-bg.blur { filter: blur(28px) saturate(1.2) brightness(0.6); transform: scale(1.2); }
.hero-poster {
  position: absolute; right: 56px; top: 48px; width: 176px; aspect-ratio: 2 / 3; object-fit: cover;
  border-radius: 10px; box-shadow: 0 24px 60px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.08);
}
.hero-shade {
  position: absolute; inset: 0;
  background:
    linear-gradient(90deg, rgb(14 13 12 / 0.94) 0%, rgb(14 13 12 / 0.7) 42%, rgb(14 13 12 / 0.05) 78%),
    linear-gradient(0deg, rgb(14 13 12 / 0.65) 0%, rgb(14 13 12 / 0) 45%);
}
.hero-body { position: relative; max-width: 600px; padding: 40px 44px 38px; display: flex; flex-direction: column; gap: 12px; }
.kicker {
  align-self: flex-start; height: 28px; padding: 0 12px; border-radius: 999px; display: inline-flex; align-items: center;
  background: rgb(255 255 255 / 0.12); color: var(--text); font-size: 13px; font-weight: 700;
}
.kicker.fresh { background: var(--accent); color: var(--accent-ink); }
.hero h1 { margin: 0; font-size: clamp(32px, 4.2vw, 54px); line-height: 1.15; font-weight: 900; }
.meta { margin: 0; color: #d9d2c8; }
.progress-wrap { display: flex; flex-direction: column; gap: 8px; max-width: 360px; margin-top: 2px; font-size: 14px; color: #d9d2c8; }
.bar { display: block; height: 4px; border-radius: 999px; background: rgb(255 255 255 / 0.16); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); }
.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
.btn.big { min-height: 50px; padding: 0 24px; border-radius: 999px; font-size: 16px; gap: 8px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }

.queue {
  flex: 1 1 320px; min-width: 0; box-sizing: border-box; border-radius: 18px;
  background: #141210; border: 1px solid #221f1c; padding: 18px 12px 12px;
  display: flex; flex-direction: column; gap: 8px;
}
.queue-head { display: flex; align-items: baseline; gap: 10px; padding: 0 8px; }
.queue-head h2 { margin: 0; font-size: 18px; }
.queue-head a { margin-left: auto; font-size: 14px; }
.queue-hint { margin: 0; padding: 0 8px; font-size: 13px; }
.queue ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 392px; overflow-y: auto; }
.queue button {
  width: 100%; min-height: 76px; display: flex; align-items: center; gap: 14px; padding: 9px; border-radius: 12px;
  border: 1px solid transparent; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer;
}
.queue button:hover { background: #1b1815; }
.queue button.on { background: #221e1a; border-color: #3a332c; }
.thumb {
  position: relative; flex: 0 0 104px; height: 58px; border-radius: 8px; overflow: hidden; background: var(--surface-2);
  display: grid; place-items: center; color: var(--text-3); font-size: 24px;
}
.thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.thumb .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; border-radius: 0; }
.q-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.q-title { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.q-tag { font-size: 13px; color: var(--text-2); }
.q-tag.fresh { color: var(--accent); font-weight: 700; }

.empty-queue { border-style: dashed; justify-content: center; padding: 28px; gap: 12px; }
.empty-queue h2 { margin: 0; font-size: 20px; }
.empty-queue p { margin: 0; font-size: 14px; }

/* ---------------------------------------------------------------- 片库最新 */
.latest-head { flex-wrap: wrap; justify-content: flex-start; align-items: center; gap: 12px 18px; }
.tabs { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 999px; background: var(--surface); border: 1px solid #221f1c; }
.tabs button {
  min-height: 36px; padding: 0 16px; border-radius: 999px; border: 0; background: transparent;
  color: var(--text-2); font: inherit; font-size: 14px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
}
.tabs button:hover { color: var(--text); }
.tabs button[aria-pressed='true'] { background: #2a2520; color: var(--text); font-weight: 700; }
.tabs .mono { font-size: 12px; color: var(--accent); }
.more { margin-left: auto; }
.more-row { display: flex; justify-content: center; margin-top: 24px; }

/* ---------------------------------------------------------------- 手机 */
@media (max-width: 760px) {
  .hero { min-height: 320px; border-radius: 14px; }
  .hero-poster { display: none; }
  .hero-shade { background: linear-gradient(0deg, rgb(14 13 12 / 0.95) 0%, rgb(14 13 12 / 0.55) 55%, rgb(14 13 12 / 0.1) 100%); }
  .hero-body { padding: 20px; gap: 10px; width: 100%; box-sizing: border-box; }
  .actions .btn.primary { flex: 1; justify-content: center; }
  .queue { background: none; border: 0; padding: 0; }
  .queue-head, .queue-hint { padding: 0; }
  .queue-hint { display: none; }
  .queue ul { flex-direction: row; gap: 12px; overflow-x: auto; max-height: none; margin: 0 -14px; padding: 0 14px; }
  .queue li { flex: 0 0 168px; }
  .queue button { flex-direction: column; align-items: stretch; gap: 8px; padding: 0; min-height: 0; border: 0; }
  .queue button.on, .queue button:hover { background: none; }
  .queue button.on .thumb { box-shadow: 0 0 0 2px var(--accent); }
  .thumb { flex: none; width: 100%; height: auto; aspect-ratio: 16 / 9; }
  .empty-queue { border: 1px dashed var(--line); padding: 20px; background: #131110; }
  .tabs { width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); }
  .tabs button { justify-content: center; padding: 0 8px; }
  .more { display: none; }
}
</style>
