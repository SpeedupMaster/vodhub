<script setup lang="ts">
import type { VideoCard, VideoDetail } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api, isAbortError } from '../api.ts';
import EpisodeGrid from '../components/EpisodeGrid.vue';
import PosterCard from '../components/PosterCard.vue';
import { fitRows } from '../lib/gridRows.ts';
import { withImgWidth } from '../lib/homeHelpers.ts';
import { stripHtmlText } from '../lib/text.ts';

const route = useRoute();
const detail = ref<VideoDetail | null>(null);
/** 相似影片（M10）：和详情分开加载 */
const similar = ref<VideoCard[]>([]);
const error = ref('');
const lineIdx = ref(0);
const brokenPoster = ref(false);
const desc = ref(false);

const id = computed(() => Number(route.params.id));
const followBusy = ref(false);
const followError = ref('');

async function toggleFollow() {
  const d = detail.value;
  if (!d || followBusy.value) return;
  followBusy.value = true;
  followError.value = '';
  try {
    if (d.follow) {
      await api.unfollow(d.video.id);
      d.follow = null;
    } else {
      d.follow = await api.follow(d.video.id);
    }
  } catch (e) {
    followError.value = (e as Error).message;
  } finally {
    followBusy.value = false;
  }
}

const favBusy = ref(false);
async function toggleFavorite() {
  const d = detail.value;
  if (!d || favBusy.value) return;
  favBusy.value = true;
  followError.value = '';
  try {
    d.favorite = (d.favorite ? await api.unfavorite(d.video.id) : await api.favorite(d.video.id)).favorite;
  } catch (e) {
    followError.value = (e as Error).message;
  } finally {
    favBusy.value = false;
  }
}

async function toggleNotify() {
  const d = detail.value;
  if (!d?.follow || followBusy.value) return;
  followBusy.value = true;
  try {
    d.follow = await api.follow(d.video.id, !d.follow.notify);
  } catch (e) {
    followError.value = (e as Error).message;
  } finally {
    followBusy.value = false;
  }
}
watch(
  id,
  async (v, _prev, onCleanup) => {
    const ctrl = new AbortController();
    onCleanup(() => ctrl.abort());
    detail.value = null;
    similar.value = [];
    error.value = '';
    brokenPoster.value = false;
    void api
      .similar(v, ctrl.signal)
      .then((r) => {
        if (!ctrl.signal.aborted && id.value === v) similar.value = r;
      })
      .catch(() => undefined);
    try {
      const d = await api.detail(v, ctrl.signal);
      if (ctrl.signal.aborted) return;
      detail.value = d;
      const last = d.history?.lineId ? d.lines.findIndex((l) => l.id === d.history!.lineId) : -1;
      lineIdx.value = last >= 0 ? last : 0;
    } catch (e) {
      if (!isAbortError(e)) error.value = (e as Error).message;
    }
  },
  { immediate: true },
);

const line = computed(() => detail.value?.lines[lineIdx.value]);
const similarRows = computed(() => fitRows(similar.value));
const plainDesc = computed(() => stripHtmlText(detail.value?.video.description));
const status = computed(() => {
  const v = detail.value?.video;
  if (!v) return '';
  if (v.isFinished) return v.totalEps ? `已完结 · 共${v.totalEps}集` : '已完结';
  return v.latestEp ? `连载中 · 更新至第${v.latestEp}集` : (v.remarks ?? '');
});
const nextAir = computed(() => {
  const n = detail.value?.video.nextAir;
  if (!n) return '';
  const d = new Date(`${n.date}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((d.getTime() - today.getTime()) / 86400_000);
  const when = days === 0 ? '今天' : days === 1 ? '明天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${when}播出第 ${n.ep} 集`;
});
const playTo = computed(() => {
  const d = detail.value;
  if (!d) return '';
  if (d.history) return `/play/${d.video.id}?ep=${d.history.epKey}`;
  const first = line.value?.episodes[0];
  return first ? `/play/${d.video.id}?ep=${first.key}&line=${line.value!.id}` : '';
});
</script>

<template>
  <div class="detail-wrap">
    <div v-if="detail && (detail.video.backdrop || (detail.video.poster && !brokenPoster))" class="backdrop" :class="{ ambient: !detail.video.backdrop }" aria-hidden="true">
      <img
        :src="withImgWidth(detail.video.backdrop, 1920) || withImgWidth(detail.video.poster, 600)!"
        alt=""
        referrerpolicy="no-referrer"
        @error="detail.video.backdrop ? (detail.video.backdrop = null) : (brokenPoster = true)"
      />
    </div>
  <div class="container page detail-inner">
    <p v-if="error" class="error-box">{{ error }}</p>
    <template v-else-if="detail">
      <section class="hero">
        <div class="poster">
          <img v-if="detail.video.poster && !brokenPoster" :src="withImgWidth(detail.video.poster, 600)!" :alt="detail.video.title" @error="brokenPoster = true" />
          <div v-else class="ph title-serif" aria-hidden="true">{{ detail.video.title.slice(0, 2) }}</div>
        </div>
        <div class="info">
          <h1 class="title-serif">{{ detail.video.title }}</h1>
          <div class="row tags">
            <span v-if="detail.video.category" class="badge">{{ detail.video.category.name }}</span>
            <span v-if="detail.video.year" class="badge mono">{{ detail.video.year }}</span>
            <span v-if="detail.video.area" class="badge">{{ detail.video.area }}</span>
            <span v-if="detail.video.lang" class="badge">{{ detail.video.lang }}</span>
            <span v-if="status" class="badge accent">{{ status }}</span>
            <span v-if="detail.video.rating" class="badge rating mono" title="TMDB 评分">★ {{ detail.video.rating.toFixed(1) }}</span>
            <span v-if="nextAir" class="badge ok">{{ nextAir }}</span>
          </div>
          <dl class="meta">
            <template v-if="detail.video.director"><dt>导演</dt><dd>{{ detail.video.director }}</dd></template>
            <template v-if="detail.video.actors"><dt>主演</dt><dd>{{ detail.video.actors }}</dd></template>
            <template v-if="detail.video.aliases.length"><dt>又名</dt><dd>{{ detail.video.aliases.join(' / ') }}</dd></template>
          </dl>
          <p v-if="plainDesc" class="desc muted" :class="{ open: desc }">{{ plainDesc }}</p>
          <button v-if="plainDesc.length > 120" type="button" class="btn ghost small" @click="desc = !desc">{{ desc ? '收起' : '展开简介' }}</button>
          <div class="row actions">
            <RouterLink v-if="playTo" :to="playTo" class="btn primary">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
              {{ detail.history ? `继续看 ${detail.history.epLabel}` : '立即播放' }}
            </RouterLink>
            <button type="button" class="btn" :class="{ following: detail.follow }" :aria-pressed="!!detail.follow" :disabled="followBusy" @click="toggleFollow">
              <svg v-if="!detail.follow" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
              <svg v-else aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10" /></svg>
              {{ detail.follow ? '已追剧' : '追剧' }}
            </button>
            <button
              v-if="detail.follow"
              type="button"
              class="btn bell"
              :class="{ on: detail.follow.notify }"
              :aria-pressed="detail.follow.notify"
              :aria-label="detail.follow.notify ? '更新提醒：已开启（点击关闭）' : '更新提醒：已关闭（点击开启）'"
              :title="detail.follow.notify ? '更新提醒已开启' : '更新提醒已关闭'"
              :disabled="followBusy"
              @click="toggleNotify"
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" />
                <path v-if="!detail.follow.notify" d="M3 3l18 18" />
              </svg>
            </button>
            <button
              type="button"
              class="btn"
              :class="{ following: detail.favorite }"
              :aria-pressed="detail.favorite"
              :disabled="favBusy"
              :title="detail.favorite ? '已收藏，点击取消' : '收藏到“我的收藏”（不会发更新提醒）'"
              @click="toggleFavorite"
            >
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" :fill="detail.favorite ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
                <path d="m12 3.5 2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />
              </svg>
              {{ detail.favorite ? '已收藏' : '收藏' }}
            </button>
          </div>
          <p v-if="followError" class="error-box">{{ followError }}</p>
          <p v-else-if="detail.follow && !detail.video.isFinished" class="faint hint">
            <template v-if="detail.follow.notify">有新集时会发站内信，并推送到你配置的<RouterLink to="/settings">推送渠道</RouterLink></template>
            <template v-else>这部剧的更新提醒已关闭</template>
          </p>
        </div>
      </section>

      <section v-if="detail.lines.length" class="eps">
        <div class="section-head">
          <h2>选集</h2>
          <span class="faint">{{ detail.lines.length }} 条线路</span>
        </div>
        <div class="row lines" role="tablist" aria-label="播放线路">
          <button
            v-for="(l, i) in detail.lines"
            :key="l.id"
            type="button"
            role="tab"
            class="chip"
            :aria-selected="i === lineIdx"
            :class="{ on: i === lineIdx }"
            @click="lineIdx = i"
          >
            {{ l.label }} <span class="mono faint">&nbsp;{{ l.episodes.length }}</span>
          </button>
        </div>
        <EpisodeGrid
          v-if="line"
          :key="line.id"
          :episodes="line.episodes"
          :seen="detail.history?.epKey"
          :to="(ep) => `/play/${detail!.video.id}?ep=${ep.key}&line=${line!.id}`"
        />
      </section>
      <p v-else class="empty">暂无可播放的线路（采集源可能都已停用）</p>

      <section v-if="similar.length" class="similar" aria-labelledby="h-similar">
        <div class="section-head">
          <h2 id="h-similar">相似影片</h2>
          <span class="faint small">类型、主创或系列相近</span>
        </div>
        <div class="grid-posters" :class="{ 'one-row': similarRows.oneRow }">
          <PosterCard v-for="v in similarRows.items" :key="v.id" :video="v" />
        </div>
      </section>
    </template>
    <p v-else class="empty">加载中…</p>
  </div>
  </div>
</template>

<style scoped>
.detail-wrap { position: relative; isolation: isolate; overflow-x: clip; }
.detail-inner { position: relative; z-index: 1; }
.backdrop {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 460px;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}
.backdrop img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.34;
  mask-image: linear-gradient(to bottom, #000 18%, transparent 96%);
  -webkit-mask-image: linear-gradient(to bottom, #000 18%, transparent 96%);
}
.backdrop.ambient img {
  opacity: 0.24;
  filter: blur(46px) saturate(1.35);
  transform: scale(1.2);
}
.rating { color: var(--accent-text); background: var(--accent-soft); border-color: transparent; }
.hero { display: grid; grid-template-columns: 248px 1fr; gap: 36px; align-items: start; }
.poster {
  aspect-ratio: 2 / 3;
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: var(--shadow-lg), 0 0 0 1px rgb(var(--ink-rgb) / 0.12);
}
.poster img { width: 100%; height: 100%; object-fit: cover; }
.ph { display: grid; place-items: center; height: 100%; font-size: 48px; color: var(--text-3); background: linear-gradient(155deg, var(--surface-2), var(--surface-0)); }
.info { display: grid; align-content: start; gap: 15px; min-width: 0; }
h1 { margin: 0; font-size: clamp(28px, 3.2vw, 38px); line-height: 1.22; letter-spacing: -0.015em; }
.tags { gap: 6px; }
.meta { display: grid; grid-template-columns: auto 1fr; gap: 5px 16px; margin: 0; font-size: 14px; line-height: 1.55; }
.meta dt { color: var(--text-3); }
.meta dd { margin: 0; color: var(--text-2); }
.desc {
  margin: 0;
  max-width: 760px;
  color: var(--text-2);
  line-height: 1.72;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.desc.open { display: block; }
.actions { margin-top: 6px; gap: 10px; }
.actions .btn.primary { min-height: 44px; padding: 0 22px; border-radius: 999px; font-size: 15px; }
.actions .btn:not(.primary) { min-height: 44px; border-radius: 999px; }
.following { color: var(--accent-text); border-color: var(--accent-border); background: var(--accent-soft); }
.bell { width: 44px; padding: 0; color: var(--text-3); }
.bell.on { color: var(--accent-text); border-color: var(--accent-border); background: var(--accent-soft); }
.hint { margin: 0; font-size: 13px; }
.hint a { color: var(--accent-text); text-decoration: underline; text-underline-offset: 2px; }
.eps { margin-top: 8px; }
.lines { gap: 6px; margin-bottom: 16px; }
.similar { margin-top: 12px; }
@media (max-width: 720px) {
  .hero { grid-template-columns: 124px 1fr; gap: 18px; }
  h1 { font-size: 24px; }
  .desc { grid-column: 1 / -1; }
}
</style>
