<script setup lang="ts">
import type { PlayCandidate, PlayInfo, VideoDetail } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { splitCredits } from '../../lib/playMode.ts';
import { stripHtmlText } from '../../lib/text.ts';

const props = defineProps<{
  info: PlayInfo;
  detail: VideoDetail | null;
  current: PlayCandidate | undefined;
  phone: boolean;
  singleMovie: boolean;
  multiEp: boolean;
  followBusy: boolean;
  mobileSheet: 'settings' | 'lines' | 'episodes' | null;
}>();

const emit = defineEmits<{
  toggleFollow: [];
  toggleFavorite: [];
  copyShareLink: [];
  openPanel: [kind: 'lines' | 'settings'];
}>();

const descEl = ref<HTMLElement | null>(null);
const descOpen = ref(false);
const descClamped = ref(false);
let descResizeObs: ResizeObserver | null = null;

function measureDescOverflow() {
  const el = descEl.value;
  if (!el || descOpen.value || props.phone) return;
  descClamped.value = el.scrollHeight > el.clientHeight + 1;
}

const meta = computed(() => {
  const v = props.detail?.video;
  if (!v) return '';
  const status =
    !v.isFinished && v.latestEp && v.latestEp > 1
      ? `更新至 ${v.latestEp} 集`
      : v.isFinished && v.totalEps && v.totalEps > 1
        ? `全 ${v.totalEps} 集`
        : v.remarks;
  return [
    v.year,
    v.area,
    v.genres
      ?.split(/[,，/]/)
      .slice(0, 2)
      .join(' / '),
    status,
  ]
    .filter(Boolean)
    .join(' · ');
});

const directors = computed(() => splitCredits(props.detail?.video.director, 6));
const actors = computed(() => splitCredits(props.detail?.video.actors, 10));
const plainDesc = computed(() => stripHtmlText(props.detail?.video.description));

const nextAirText = computed(() => {
  const n = props.detail?.video.nextAir;
  if (!n) return '';
  const d = new Date(`${n.date}T00:00:00`);
  const wd = '日一二三四五六'[d.getDay()];
  return `${n.ep ? `第 ${n.ep} 集` : '下一集'}预计 ${d.getMonth() + 1} 月 ${d.getDate()} 日周${wd}更新`;
});

watch(
  () => props.info.video.id,
  () => {
    descOpen.value = false;
  },
);

watch(descEl, (el) => {
  descResizeObs?.disconnect();
  if (!el || typeof ResizeObserver === 'undefined') {
    descClamped.value = false;
    return;
  }
  descResizeObs = new ResizeObserver(measureDescOverflow);
  descResizeObs.observe(el);
  void nextTick().then(measureDescOverflow);
});

watch(
  () => [props.detail?.video.description, descOpen.value, props.phone],
  () => {
    if (!descOpen.value) void nextTick().then(measureDescOverflow);
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  descResizeObs?.disconnect();
});
</script>

<template>
  <section class="info-block">
    <!-- Row 1: 标题 + 动作同行 -->
    <div class="head-row">
      <div class="head-main">
        <h1 class="ttl">
          <RouterLink :to="`/v/${info.video.id}`" class="title-serif name">{{ info.video.title }}</RouterLink>
          <span class="ep-pill">{{ info.episode.label }}</span>
        </h1>
        <button
          v-if="phone && detail && (plainDesc || directors.length || actors.length)"
          type="button"
          class="mob-desc-toggle"
          :aria-expanded="descOpen"
          @click="descOpen = !descOpen"
        >
          简介 {{ descOpen ? '▴' : '›' }}
        </button>
      </div>

      <!-- 桌面/平板动作栏：同行右对齐 -->
      <div v-if="detail && !phone" class="actions-desktop">
        <button
          v-if="!singleMovie"
          type="button"
          class="btn pill outline"
          :class="{ on: !!detail.follow }"
          :aria-pressed="!!detail.follow"
          :disabled="followBusy"
          @click="emit('toggleFollow')"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" :fill="detail.follow ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" /></svg>
          {{ detail.follow ? '在追 · 新集提醒' : '追剧' }}
        </button>
        <button
          type="button"
          class="btn pill outline"
          :class="{ on: detail.favorite }"
          :aria-pressed="detail.favorite"
          :disabled="followBusy"
          @click="emit('toggleFavorite')"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" :fill="detail.favorite ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></svg>
          {{ detail.favorite ? '已收藏' : '收藏' }}
        </button>
        <button type="button" class="btn pill outline" @click="emit('copyShareLink')">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" /></svg>
          分享
        </button>
        <RouterLink :to="`/v/${detail.video.id}`" class="btn pill outline">影片详情</RouterLink>
        <RouterLink v-if="multiEp && info.prev" class="btn pill" :to="{ query: { ep: info.prev.key, line: current?.lineId } }" title="上一集 (Shift+P)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          上一集
        </RouterLink>
        <RouterLink v-if="multiEp && info.next" class="btn primary pill" :to="{ query: { ep: info.next.key, line: current?.lineId } }" title="下一集 (Shift+N)">
          下一集<span class="hide-sm">&nbsp;{{ info.next.label }}</span>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
        </RouterLink>
      </div>
    </div>

    <!-- Row 2: 紧凑元信息 -->
    <div class="meta-row">
      <span v-if="detail?.video.rating" class="rating mono">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg>
        <span class="sr-only">评分</span>{{ detail.video.rating.toFixed(1) }}
      </span>
      <span v-if="meta">{{ meta }}</span>
      <span v-if="!multiEp && !singleMovie && nextAirText" class="next-air-note">{{ nextAirText }}</span>
    </div>

    <!-- 手机端 4 等分（电影 3 等分）操作按钮行 -->
    <div v-if="detail && phone" class="mob-actions" :class="{ three: singleMovie }">
      <button v-if="!singleMovie" type="button" class="mob-act" :class="{ on: !!detail.follow }" :disabled="followBusy" @click="emit('toggleFollow')">
        {{ detail.follow ? '在追' : '追剧' }}
      </button>
      <button type="button" class="mob-act" :class="{ on: detail.favorite }" :disabled="followBusy" @click="emit('toggleFavorite')">
        {{ detail.favorite ? '已收藏' : '收藏' }}
      </button>
      <button type="button" class="mob-act" :class="{ on: mobileSheet === 'lines' }" @click="emit('openPanel', 'lines')">
        <span v-if="current" class="hdot" :class="current.health" aria-hidden="true" />
        换源
      </button>
      <button type="button" class="mob-act" :class="{ on: mobileSheet === 'settings' }" @click="emit('openPanel', 'settings')">
        设置
      </button>
    </div>

    <!-- Row 3: 折叠简介 + 可点击导演/主演检索标签 -->
    <div v-if="detail && (plainDesc || directors.length || actors.length) && (!phone || descOpen)" class="synopsis-box">
      <div v-if="plainDesc" class="synopsis-row">
        <p ref="descEl" class="desc" :class="{ open: descOpen || phone }">{{ plainDesc }}</p>
        <button
          v-if="!phone && (descClamped || descOpen)"
          type="button"
          class="expand-btn"
          :aria-expanded="descOpen"
          @click="descOpen = !descOpen"
        >
          {{ descOpen ? '收起 ▴' : '展开 ▾' }}
        </button>
      </div>
      <div v-if="directors.length || actors.length" class="cast-row">
        <template v-if="directors.length">
          <span class="cast-lbl">导演</span>
          <RouterLink v-for="name in directors" :key="`d-${name}`" :to="{ name: 'search', query: { q: name } }" class="cast-chip">
            {{ name }}
          </RouterLink>
        </template>
        <template v-if="actors.length">
          <span class="cast-lbl" :class="{ gap: directors.length > 0 }">主演</span>
          <RouterLink v-for="name in actors" :key="`a-${name}`" :to="{ name: 'search', query: { q: name } }" class="cast-chip">
            {{ name }}
          </RouterLink>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.info-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--line-soft);
}
.head-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
}
.head-main {
  flex: 1 1 320px;
  min-width: 0;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.ttl {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-weight: 400;
}
.name { font-size: 26px; line-height: 1.15; font-weight: 700; letter-spacing: -0.015em; color: var(--text); }
.name:hover { color: var(--accent-text); }
.ep-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 23px;
  padding: 0 9px 1px;
  margin-top: 2px;
  border-radius: 6px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  font-size: 12px;
  line-height: 1;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.actions-desktop { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.btn.pill { border-radius: 999px; min-height: 36px; padding: 0 15px; font-size: 13.5px; }
.btn.outline { background: transparent; }
.btn.outline.on { color: var(--accent-text); border-color: var(--accent-border); background: var(--accent-soft); }

.meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  font-size: 13px;
  color: var(--text-2);
}
.rating { display: inline-flex; align-items: center; gap: 4px; color: var(--accent-text); font-weight: 600; }
.next-air-note {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12px;
}
.hdot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }

.synopsis-box { display: flex; flex-direction: column; gap: 8px; margin-top: 2px; }
.synopsis-row { display: flex; align-items: flex-start; gap: 12px; max-width: 960px; }
.desc {
  margin: 0;
  color: var(--text-2);
  font-size: 13.5px;
  line-height: 1.65;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.desc.open { display: block; -webkit-line-clamp: unset; }
.expand-btn {
  flex: none;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent-text);
  font-size: 13px;
  cursor: pointer;
  margin-top: 2px;
}
.cast-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.cast-lbl { font-size: 12.5px; color: var(--text-3); margin-right: 2px; }
.cast-lbl.gap { margin-left: 10px; }
.cast-chip {
  padding: 2px 9px;
  border-radius: var(--r-xs);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  font-size: 12.5px;
  color: var(--text-2);
  transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.cast-chip:hover { border-color: var(--accent-border); color: var(--text); }

.mob-desc-toggle {
  flex: none;
  border: 0;
  background: none;
  color: var(--text-2);
  font-size: 13px;
  padding: 4px 0;
  cursor: pointer;
}
.mob-actions {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin-top: 4px;
}
.mob-actions.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.mob-act {
  min-height: 40px;
  border-radius: var(--r-sm);
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
}
.mob-act.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }

@media (max-width: 640px) {
  .info-block { padding-bottom: 14px; }
  .name { font-size: 20px; }
  .hide-sm { display: none; }
}
</style>
