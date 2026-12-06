<script setup lang="ts">
import type { PlayInfo, VideoDetail } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { shouldDefaultEpisodeList } from '../../lib/playMode.ts';
import EpisodeGrid from '../EpisodeGrid.vue';

/**
 * 桌面端 100% 专注选集侧栏（同时承担全屏右侧毛玻璃抽屉）。
 * 线路切换已独立上移至播放器控栏浮层，这里不再放双 Tab。
 */
const props = defineProps<{
  mount: 'inline' | 'drawer';
  hidden: boolean;
  info: PlayInfo;
  detail: VideoDetail | null;
  episodeLine: VideoDetail['lines'][number] | null;
  curEpIdx: number;
  posPct: number;
}>();

const emit = defineEmits<{
  close: [];
}>();

const layout = ref<'grid' | 'list'>('grid');

watch(
  () => props.episodeLine?.id,
  () => {
    const eps = props.episodeLine?.episodes ?? [];
    layout.value = shouldDefaultEpisodeList(eps) ? 'list' : 'grid';
  },
  { immediate: true },
);

const nextAir = computed(() => {
  const n = props.detail?.video.nextAir;
  if (!n) return null;
  const d = new Date(`${n.date}T00:00:00`);
  const wd = '日一二三四五六'[d.getDay()];
  return {
    head: `${n.ep ? `第 ${n.ep} 集` : '下一集'}预计`,
    date: `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${wd}更新`,
  };
});

const epCountText = computed(() => {
  const line = props.episodeLine;
  if (!line) return '';
  const v = props.detail?.video;
  const n = line.episodes.length;
  return v && !v.isFinished ? `更新至 ${n} 集` : `共 ${n} 集`;
});
</script>

<template>
  <Teleport defer to="#side-drawer" :disabled="mount === 'inline'">
    <aside v-show="!hidden" class="side" :class="`m-${mount}`" aria-label="选集">
      <div class="side-in">
        <div class="side-head">
          <div class="side-title-group">
            <h2>选集</h2>
            <span v-if="epCountText" class="mono">{{ epCountText }}</span>
          </div>
          <div class="side-tools">
            <button
              type="button"
              class="tool-btn"
              :class="{ on: layout === 'grid' }"
              :aria-pressed="layout === 'grid'"
              title="宫格视图"
              @click="layout = 'grid'"
            >
              宫格
            </button>
            <button
              type="button"
              class="tool-btn"
              :class="{ on: layout === 'list' }"
              :aria-pressed="layout === 'list'"
              title="标题列表视图"
              @click="layout = 'list'"
            >
              列表
            </button>
            <button type="button" class="tool-btn close" title="收起选集 (E)" aria-label="收起选集" @click="emit('close')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          </div>
        </div>

        <div class="pane">
          <EpisodeGrid
            v-if="episodeLine"
            :key="episodeLine.id"
            class="side-eps"
            variant="side"
            :layout="layout"
            :episodes="episodeLine.episodes"
            :current="info.episode.key"
            :watched="curEpIdx > 0 ? curEpIdx : undefined"
            :progress="posPct"
            :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
          >
            <template #head>
              <span class="side-sub">{{ episodeLine.label }}</span>
            </template>
          </EpisodeGrid>

          <div class="ep-legend" aria-hidden="true">
            <span><i class="leg-dot on" />正在看</span>
            <span><i class="leg-dot watched" />已看过</span>
          </div>

          <p v-if="nextAir" class="side-foot">
            <span class="faint-2">{{ nextAir.head }}</span>
            <strong>{{ nextAir.date }}</strong>
          </p>
        </div>
      </div>
    </aside>
  </Teleport>
</template>

<style scoped>
.side {
  position: relative;
  min-height: 360px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.side-in {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
}
.side-head {
  padding: 11px 12px 10px 14px;
  border-bottom: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.side-title-group {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.side-title-group h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}
.side-title-group span {
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}
.side-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.tool-btn {
  min-height: 28px;
  padding: 0 8px;
  border-radius: var(--r-xs);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.tool-btn:hover { color: var(--text); background: var(--surface-2); }
.tool-btn.on { color: var(--text); background: var(--surface-3); border-color: var(--line); font-weight: 600; }
.tool-btn.close { padding: 0 6px; margin-left: 2px; }

.pane {
  flex: 1;
  min-height: 0;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.side-eps { flex: 0 1 auto; min-height: 0; }
.side-sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--text-3);
}
.ep-legend {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 11.5px;
  color: var(--text-3);
}
.leg-dot {
  display: inline-block;
  width: 10px;
  height: 3px;
  border-radius: 2px;
  margin-right: 5px;
  vertical-align: middle;
}
.leg-dot.on { background: var(--accent); }
.leg-dot.watched { background: rgb(var(--ink-rgb) / 0.25); }
.side-foot {
  flex: none;
  margin: auto 0 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 8px;
  padding: 9px 12px;
  border-radius: var(--radius);
  background: var(--surface-2);
  font-size: 12.5px;
}
.side-foot strong { font-weight: 600; }
.faint-2 { color: var(--text-2); }

/* 全屏右侧毛玻璃抽屉 */
.side.m-drawer {
  height: 100%;
  min-height: 0;
  background: rgb(20 23 28 / 0.9);
  backdrop-filter: blur(16px);
  border-color: var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
}
.side.m-drawer :deep(.epg-grid) {
  overflow-y: auto;
}
</style>
