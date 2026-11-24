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
          <Transition name="hero-bg-fade">
            <img v-if="heroImage" :key="`bg-${heroVideo.id}`" class="hero-bg" :src="heroImage" alt="" referrerpolicy="no-referrer" />
            <img v-else-if="heroPoster" :key="`blur-${heroVideo.id}`" class="hero-bg blur" :src="heroPoster" alt="" referrerpolicy="no-referrer" />
          </Transition>
          <Transition name="hero-poster-swap" mode="out-in">
            <img v-if="!heroImage && heroPoster" :key="`p-${heroVideo.id}`" class="hero-poster" :src="heroPoster" alt="" referrerpolicy="no-referrer" />
          </Transition>
          <div class="hero-shade" aria-hidden="true" />
          <Transition name="hero-copy-swap" mode="out-in">
            <div :key="heroVideo.id" class="hero-body">
              <template v-if="hero">
                <span class="kicker" :class="{ fresh: hero.fresh }">{{ hero.kicker }}</span>
                <h1 id="h-hero" class="title-serif">{{ hero.item.video.title }}</h1>
                <p class="meta">{{ hero.meta }}</p>
                <div v-if="hero.progressLabel" class="progress-wrap">
                  <span class="mono-inline">{{ hero.progressLabel }}</span>
                  <span class="bar" aria-hidden="true"><i :style="{ width: `${Math.round(hero.pct * 100)}%` }" /></span>
                </div>
                <div class="actions">
                  <RouterLink :to="hero.to" class="btn primary big">
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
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
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
                    </svg>
                    开始看
                  </RouterLink>
                  <RouterLink :to="`/v/${fallback.video.id}`" class="btn big glass">详情与选集</RouterLink>
                </div>
              </template>
            </div>
          </Transition>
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
    <div v-else class="home-skel" aria-label="加载中">
      <div class="top">
        <div class="skel hero-skel" />
        <div class="skel queue-skel" />
      </div>
      <div class="grid-posters" style="margin-top: 40px">
        <div v-for="n in 6" :key="n" class="skel poster-skel" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.home { display: flex; flex-direction: column; gap: 10px; }
.home-skel { display: grid; gap: 20px; }
.hero-skel { flex: 999 1 560px; min-height: 440px; border-radius: var(--r-xl); }
.queue-skel { flex: 1 1 320px; min-height: 440px; border-radius: var(--r-xl); }
.poster-skel { aspect-ratio: 2 / 3; border-radius: var(--radius); }

/* ---------------------------------------------------------------- 横幅 + 接着看 */
.top { display: flex; flex-wrap: wrap; gap: 20px; align-items: stretch; }
.hero {
  position: relative;
  flex: 999 1 560px;
  min-width: 0;
  min-height: 448px;
  border-radius: var(--r-xl);
  overflow: hidden;
  background: var(--surface);
  box-shadow: inset 0 0 0 1px rgb(255 248 235 / 0.08), var(--shadow-lg);
  display: flex;
  align-items: flex-end;
}
.hero-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 25%;
}
.hero-bg.blur {
  filter: blur(34px) saturate(1.25) brightness(0.55);
  transform: scale(1.22);
}
.hero-poster {
  position: absolute;
  right: 52px;
  top: 46px;
  width: 184px;
  aspect-ratio: 2 / 3;
  object-fit: cover;
  border-radius: var(--r-md);
  box-shadow: 0 24px 60px rgb(0 0 0 / 0.58), 0 0 0 1px rgb(255 248 235 / 0.14);
  transition: transform 360ms var(--ease);
}
.hero:hover .hero-poster { transform: translateY(-3px); }
.hero-shade {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(92deg, rgb(12 11 10 / 0.94) 0%, rgb(12 11 10 / 0.72) 44%, rgb(12 11 10 / 0.14) 80%),
    linear-gradient(0deg, rgb(12 11 10 / 0.72) 0%, rgb(12 11 10 / 0) 48%);
  pointer-events: none;
}
.hero-body {
  position: relative;
  max-width: 600px;
  padding: 42px 46px 40px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.kicker {
  align-self: flex-start;
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  background: rgb(255 248 235 / 0.12);
  border: 1px solid rgb(255 248 235 / 0.1);
  backdrop-filter: blur(8px);
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
}
.kicker.fresh { background: var(--accent); border-color: transparent; color: var(--accent-ink); font-weight: 700; }
.hero h1 {
  margin: 0;
  font-size: clamp(32px, 3.8vw, 50px);
  line-height: 1.15;
  font-weight: 700;
  letter-spacing: -0.02em;
  text-shadow: 0 4px 20px rgb(0 0 0 / 0.45);
}
.meta { margin: 0; color: #ddd5ca; font-size: 14.5px; font-variant-numeric: tabular-nums; }
.progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 360px;
  margin-top: 2px;
  font-size: 13.5px;
  color: #ddd5ca;
  font-variant-numeric: tabular-nums;
}
.bar { display: block; height: 4px; border-radius: 999px; background: rgb(255 255 255 / 0.16); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); border-radius: 999px; transition: width var(--t-slow) var(--ease); }
.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 8px; }
.btn.big { min-height: 48px; padding: 0 24px; border-radius: 999px; font-size: 15.5px; gap: 8px; }
.btn.glass {
  background: rgb(255 248 235 / 0.1);
  border-color: rgb(255 248 235 / 0.12);
  backdrop-filter: blur(10px);
  box-shadow: none;
  color: var(--text);
}
.btn.glass:hover { background: rgb(255 248 235 / 0.17); border-color: rgb(255 248 235 / 0.22); }

/* Hero swap transitions */
.hero-bg-fade-enter-active, .hero-bg-fade-leave-active { transition: opacity 360ms var(--ease); }
.hero-bg-fade-enter-from, .hero-bg-fade-leave-to { opacity: 0; }
.hero-poster-swap-enter-active, .hero-poster-swap-leave-active { transition: opacity 220ms var(--ease), transform 260ms var(--ease); }
.hero-poster-swap-enter-from { opacity: 0; transform: translateY(8px) scale(0.98); }
.hero-poster-swap-leave-to { opacity: 0; transform: translateY(-6px) scale(0.98); }
.hero-copy-swap-enter-active { transition: opacity 220ms var(--ease), transform 260ms var(--ease); }
.hero-copy-swap-leave-active { transition: opacity 120ms ease; }
.hero-copy-swap-enter-from { opacity: 0; transform: translateY(8px); }
.hero-copy-swap-leave-to { opacity: 0; }

.queue {
  flex: 1 1 324px;
  min-width: 0;
  box-sizing: border-box;
  border-radius: var(--r-xl);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  padding: 18px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.queue-head { display: flex; align-items: baseline; gap: 8px; padding: 0 8px; }
.queue-head h2 { margin: 0; font-size: 17px; font-weight: 600; }
.queue-head a { margin-left: auto; font-size: 13px; color: var(--text-2); }
.queue-head a:hover { color: var(--accent); }
.queue-hint { margin: 0; padding: 0 8px; font-size: 12.5px; }
.queue ul {
  list-style: none;
  margin: 0;
  padding: 2px 2px 2px 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 368px;
  overflow-y: auto;
}
.queue button {
  position: relative;
  width: 100%;
  min-height: 74px;
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.queue button:hover { background: rgb(244 239 230 / 0.045); }
.queue button:active { transform: scale(0.99); }
.queue button.on {
  background: var(--surface-2);
  border-color: var(--line);
  box-shadow: inset 3px 0 0 var(--accent), var(--rim);
}
.thumb {
  position: relative;
  flex: 0 0 100px;
  height: 56px;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: inset 0 0 0 1px rgb(255 248 235 / 0.08);
  display: grid;
  place-items: center;
  color: var(--text-3);
  font-size: 22px;
}
.thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform 280ms var(--ease); }
.queue button:hover .thumb img { transform: scale(1.05); }
.thumb .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; border-radius: 0; }
.q-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.q-title { font-size: 14.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.queue button.on .q-title { color: var(--text); }
.q-tag { font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.q-tag.fresh { color: var(--accent); font-weight: 600; }

.empty-queue { border-style: dashed; justify-content: center; padding: 28px; gap: 12px; }
.empty-queue h2 { margin: 0; font-size: 19px; }
.empty-queue p { margin: 0; font-size: 14px; }

/* ---------------------------------------------------------------- 片库最新 */
.latest-head { flex-wrap: wrap; justify-content: flex-start; align-items: center; gap: 12px 18px; }
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  padding: 4px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.tabs button {
  min-height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 13.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.tabs button:hover { color: var(--text); background: rgb(244 239 230 / 0.045); }
.tabs button[aria-pressed='true'] {
  background: var(--surface-3);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--rim);
}
.tabs .mono { font-size: 12px; color: var(--accent); }
.more { margin-left: auto; font-size: 13.5px; }
.more:hover { color: var(--accent); }
.more-row { display: flex; justify-content: center; margin-top: 28px; }

/* ---------------------------------------------------------------- 手机 */
@media (max-width: 760px) {
  .hero { min-height: 320px; border-radius: var(--r-lg); }
  .hero-poster { display: none; }
  .hero-shade { background: linear-gradient(0deg, rgb(12 11 10 / 0.95) 0%, rgb(12 11 10 / 0.55) 55%, rgb(12 11 10 / 0.12) 100%); }
  .hero-body { padding: 22px 20px; gap: 10px; width: 100%; box-sizing: border-box; }
  .actions .btn.primary { flex: 1; justify-content: center; }
  .queue { background: none; border: 0; box-shadow: none; padding: 0; }
  .queue-head, .queue-hint { padding: 0; }
  .queue-hint { display: none; }
  .queue ul { flex-direction: row; gap: 12px; overflow-x: auto; max-height: none; margin: 0 -14px; padding: 2px 14px; scrollbar-width: none; }
  .queue ul::-webkit-scrollbar { display: none; }
  .queue li { flex: 0 0 168px; }
  .queue button { flex-direction: column; align-items: stretch; gap: 8px; padding: 0; min-height: 0; border: 0; box-shadow: none; }
  .queue button.on, .queue button:hover { background: none; box-shadow: none; }
  .queue button.on .thumb { box-shadow: 0 0 0 2px var(--accent); }
  .thumb { flex: none; width: 100%; height: auto; aspect-ratio: 16 / 9; }
  .empty-queue { border: 1px dashed var(--line); padding: 20px; background: var(--surface); border-radius: var(--r-md); }
  .tabs { width: 100%; display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); }
  .tabs button { justify-content: center; padding: 0 8px; }
  .more { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .hero-bg-fade-enter-active, .hero-bg-fade-leave-active,
  .hero-poster-swap-enter-active, .hero-poster-swap-leave-active,
  .hero-copy-swap-enter-active, .hero-copy-swap-leave-active { transition: none; }
}
</style>
