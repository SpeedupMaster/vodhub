<script setup lang="ts">
import type { PlayInfo, SkipPrefs, VideoDetail } from '@vodhub/shared';
import { ref, watch } from 'vue';
import type { LineFailure } from '../../composables/useHlsPlayer.ts';
import { shouldDefaultEpisodeList } from '../../lib/playMode.ts';
import type { SpeedResult } from '../../lib/speedtest.ts';
import EpisodeGrid from '../EpisodeGrid.vue';
import LinePopover from './LinePopover.vue';
import SettingsPopover from './SettingsPopover.vue';

/**
 * 移动端底部半屏抽屉：
 * - 手机竖屏（≤ 640px）：从 16:9 吸顶播放器底边开始铺到底部，上方视频持续高亮可见；
 * - 平板档（641–960px）：以底部模态抽屉浮出。
 */
const props = defineProps<{
  panel: 'settings' | 'lines' | 'episodes' | null;
  /** 手机竖屏时吸顶播放器底边距离视口顶部的像素值 */
  belowVideoTop: number;
  phoneMode: boolean;
  isSingleMovie: boolean;
  info: PlayInfo;
  detail: VideoDetail | null;
  episodeLine: VideoDetail['lines'][number] | null;
  curEpIdx: number;
  posPct: number;
  candIdx: number;
  proxied: boolean;
  failures: LineFailure[];
  speed: Record<number, SpeedResult | 'pending'>;
  speedBusy: boolean;
  fastest: number | null;
  preferred: number | null;
  preferFast: boolean;
  syncSpeedsOn: boolean;
  skip: SkipPrefs;
  skipEnabled: boolean;
  adFilter: boolean;
  autoNext: boolean;
  nextCountdownSec: number;
  skipBusy: boolean;
  ready: boolean;
  pos: number;
  dur: number;
}>();

const emit = defineEmits<{
  'update:panel': [val: 'settings' | 'lines' | 'episodes' | null];
  'update:preferFast': [val: boolean];
  'update:skipEnabled': [val: boolean];
  'update:autoNext': [val: boolean];
  pick: [index: number];
  speedTest: [];
  cancelSpeed: [];
  toggleSpeedSync: [on: boolean];
  forgetSpeeds: [];
  toggleAdFilter: [];
  seek: [sec: number];
  savePrefs: [patch: Partial<SkipPrefs>, feedback?: string];
  toast: [msg: string];
}>();

const epLayout = ref<'grid' | 'list'>('grid');
watch(
  () => props.episodeLine?.id,
  () => {
    epLayout.value = shouldDefaultEpisodeList(props.episodeLine?.episodes ?? []) ? 'list' : 'grid';
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="panel"
      class="mbs-wrap"
      :class="{ phone: phoneMode, tablet: !phoneMode }"
      :style="phoneMode ? { top: `${belowVideoTop}px` } : undefined"
      @click.self="emit('update:panel', null)"
    >
      <section class="mbs-sheet" role="dialog" aria-modal="true" :aria-label="panel === 'episodes' ? '全部选集' : '播放设置与换源'">
        <span class="mbs-grabber" aria-hidden="true" />
        <header class="mbs-head">
          <strong v-if="panel === 'episodes'">全部选集（{{ episodeLine?.episodes.length ?? 0 }} 集）</strong>
          <strong v-else>播放设置与换源</strong>
          <div class="mbs-head-ops">
            <template v-if="panel === 'episodes'">
              <button type="button" class="mbs-mini" :class="{ on: epLayout === 'grid' }" @click="epLayout = 'grid'">宫格</button>
              <button type="button" class="mbs-mini" :class="{ on: epLayout === 'list' }" @click="epLayout = 'list'">列表</button>
            </template>
            <button type="button" class="mbs-close" aria-label="关闭" @click="emit('update:panel', null)">×</button>
          </div>
        </header>

        <div v-if="panel === 'settings' || panel === 'lines'" class="mbs-seg" role="tablist">
          <button
            type="button"
            role="tab"
            :aria-selected="panel === 'settings'"
            :class="{ on: panel === 'settings' }"
            @click="emit('update:panel', 'settings')"
          >
            播放设置
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="panel === 'lines'"
            :class="{ on: panel === 'lines' }"
            @click="emit('update:panel', 'lines')"
          >
            切换线路 ({{ info.candidates.length }})
          </button>
        </div>

        <div class="mbs-body">
          <SettingsPopover
            v-if="panel === 'settings'"
            mode="sheet"
            :is-single-movie="isSingleMovie"
            :skip="skip"
            :skip-enabled="skipEnabled"
            :ad-filter="adFilter"
            :auto-next="autoNext"
            :prefer-fast="preferFast"
            :next-countdown-sec="nextCountdownSec"
            :skip-busy="skipBusy"
            :ready="ready"
            :pos="pos"
            :dur="dur"
            @update:skip-enabled="emit('update:skipEnabled', $event)"
            @update:auto-next="emit('update:autoNext', $event)"
            @update:prefer-fast="emit('update:preferFast', $event)"
            @toggle-ad-filter="emit('toggleAdFilter')"
            @seek="emit('seek', $event)"
            @save-prefs="(p, f) => emit('savePrefs', p, f)"
            @toast="emit('toast', $event)"
          />

          <LinePopover
            v-else-if="panel === 'lines'"
            mode="sheet"
            :candidates="info.candidates"
            :cand-idx="candIdx"
            :proxied="proxied"
            :failures="failures"
            :speed="speed"
            :speed-busy="speedBusy"
            :fastest="fastest"
            :preferred="preferred"
            :prefer-fast="preferFast"
            :sync-speeds-on="syncSpeedsOn"
            @pick="emit('pick', $event)"
            @speed-test="emit('speedTest')"
            @cancel-speed="emit('cancelSpeed')"
            @update:prefer-fast="emit('update:preferFast', $event)"
            @toggle-speed-sync="emit('toggleSpeedSync', $event)"
            @forget-speeds="emit('forgetSpeeds')"
            @close="emit('update:panel', null)"
          />

          <EpisodeGrid
            v-else-if="panel === 'episodes' && episodeLine"
            :key="episodeLine.id"
            variant="side"
            :layout="epLayout"
            :episodes="episodeLine.episodes"
            :current="info.episode.key"
            :watched="curEpIdx > 0 ? curEpIdx : undefined"
            :progress="posPct"
            :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
            @select="emit('update:panel', null)"
          />
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.mbs-wrap {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
}
.mbs-wrap.phone {
  /* 仅覆盖 16:9 吸顶播放器下方，保持上方画面 100% 明亮可交互 */
  background: var(--surface);
  border-top: 1px solid var(--line-strong);
  border-radius: 16px 16px 0 0;
  overflow: hidden;
  box-shadow: 0 -12px 36px rgb(0 0 0 / 0.65);
}
.mbs-wrap.tablet {
  top: 0;
  background: rgb(0 0 0 / 0.55);
  backdrop-filter: blur(4px);
}
.mbs-sheet {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  background: var(--surface);
  height: 100%;
  min-height: 0;
}
.mbs-wrap.tablet .mbs-sheet {
  height: auto;
  max-height: 72dvh;
  max-width: 560px;
  width: 100%;
  margin: 0 auto;
  border-radius: 18px 18px 0 0;
  border: 1px solid var(--line-strong);
  border-bottom: 0;
}
.mbs-grabber {
  width: 36px;
  height: 4px;
  border-radius: 99px;
  background: var(--line-strong);
  margin: 0 auto;
  flex: none;
}
.mbs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
}
.mbs-head strong { font-size: 15px; }
.mbs-head-ops { display: flex; align-items: center; gap: 6px; }
.mbs-mini {
  min-height: 30px;
  padding: 0 10px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}
.mbs-mini.on { background: var(--surface-3); color: var(--text); font-weight: 600; }
.mbs-close {
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 18px;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.mbs-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  flex: none;
}
.mbs-seg button {
  min-height: 36px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 13.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.mbs-seg button.on {
  background: var(--surface-3);
  color: var(--text);
  font-weight: 600;
  box-shadow: var(--rim);
}
.mbs-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 2px;
}
</style>
