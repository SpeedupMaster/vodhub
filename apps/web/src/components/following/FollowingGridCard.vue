<script setup lang="ts">
import type { FollowItem } from '@vodhub/shared';
import EpisodeWindow from './EpisodeWindow.vue';

defineProps<{
  item: FollowItem;
  posterSrc: string | null;
  tintStyle: string;
  whenText: string;
  playTo: string;
  edgeBars: { aired: string; freshLeft: string; fresh: string; seen: string };
  popOpen: boolean;
  popAlign: { right: boolean; down: boolean };
  marking: boolean;
}>();

const emit = defineEmits<{
  posterError: [videoId: number];
  togglePop: [videoId: number, e: MouseEvent];
  closePop: [];
  mark: [ep: number];
  markNext: [];
  toggleNotify: [];
}>();
</script>

<template>
  <article
    class="grid-card"
    :class="{ fresh: item.freshEps > 0, 'pop-open': popOpen }"
  >
    <!-- On-demand floating sliding-window popover -->
    <div
      v-if="popOpen"
      class="grid-pop"
      :class="{ alignRight: popAlign.right, alignDown: popAlign.down }"
      role="dialog"
      :aria-label="`${item.video.title} 快速选集标已看`"
    >
      <div class="grid-pop-head">
        <strong>{{ item.video.title }} · 点格子标已看</strong>
        <button type="button" class="btn ghost small pop-x" aria-label="关闭选集浮层" @click="emit('closePop')">✕</button>
      </div>
      <EpisodeWindow :item="item" :page-size="12" :busy="marking" @mark="emit('mark', $event)" />
    </div>

    <div class="grid-poster-wrap">
      <RouterLink :to="`/v/${item.video.id}`" class="grid-poster" :style="{ background: tintStyle }" :aria-label="`${item.video.title} 详情`">
        <img v-if="posterSrc" :src="posterSrc" alt="" loading="lazy" referrerpolicy="no-referrer" @error="emit('posterError', item.video.id)" />
        <span v-else class="ph lg title-serif" aria-hidden="true">{{ item.video.title.slice(0, 2) }}</span>
        <span v-if="item.freshEps > 0" class="fresh-tag mono">新出 {{ item.freshEps }} 集</span>
        <span v-else-if="item.video.isFinished && item.group !== 'caught'" class="done-tag">已完结</span>
      </RouterLink>
      <button
        v-if="(item.video.latestEp ?? 0) > 0"
        type="button"
        class="grid-ep-trigger mono"
        :aria-expanded="popOpen"
        @click.stop="emit('togglePop', item.video.id, $event)"
      >
        {{ item.seenEp }}/{{ item.video.latestEp }}集 ▾
      </button>
      <div class="poster-edge" aria-hidden="true">
        <i class="pe-aired" :style="{ width: edgeBars.aired }" />
        <i class="pe-seen" :style="{ width: edgeBars.seen }" />
      </div>
    </div>

    <div class="grid-body">
      <div class="grid-title-row">
        <RouterLink :to="`/v/${item.video.id}`" class="grid-name" :title="item.video.title">{{ item.video.title }}</RouterLink>
        <button
          type="button"
          class="icon-btn sm"
          :class="{ on: item.notify }"
          :aria-label="`${item.video.title} 更新提醒`"
          :title="item.notify ? '更新提醒已开启' : '更新提醒已关闭'"
          @click="emit('toggleNotify')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
            <path d="M10 20a2 2 0 0 0 4 0" />
            <path v-if="!item.notify" d="M3 3l18 18" />
          </svg>
        </button>
      </div>
      <div class="grid-sub">
        <span>{{ item.history ? `看到 ${item.history.epLabel}` : item.group === 'caught' ? '已追平' : '还没开始看' }}</span>
        <span class="mono">{{ item.newEps > 0 ? `剩 ${item.newEps} 集` : '已追平' }}</span>
      </div>
      <div class="grid-when" :class="{ hot: item.freshEps > 0 }">{{ whenText }}</div>
      <div class="grid-ops">
        <RouterLink v-if="item.cta" :to="playTo" class="btn small grid-play" :class="{ primary: item.freshEps > 0 }">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
          {{ item.cta.label }}
        </RouterLink>
        <RouterLink v-else :to="`/v/${item.video.id}`" class="btn ghost small grid-play">✓ 已追平</RouterLink>
        <button
          v-if="item.newEps > 0"
          type="button"
          class="btn ghost small grid-mark"
          :disabled="marking"
          :title="`标记第 ${item.seenEp + 1} 集已看`"
          :aria-label="`标记 ${item.video.title} 下一集已看`"
          @click="emit('markNext')"
        >
          ✓
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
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
.ph.lg { font-size: 28px; color: var(--text-2); opacity: 0.75; }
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

.icon-btn.sm {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.icon-btn.sm:hover { background: var(--surface-2); color: var(--text); }
.icon-btn.sm.on { color: var(--accent-text); }
</style>
