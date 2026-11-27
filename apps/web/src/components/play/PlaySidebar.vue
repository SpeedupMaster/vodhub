<script setup lang="ts">
import type { PlayCandidate, PlayInfo, VideoDetail } from '@vodhub/shared';
import { computed } from 'vue';
import type { LineFailure } from '../../composables/useHlsPlayer.ts';
import { speedLabel } from '../../composables/useLineSpeed.ts';
import type { SpeedResult } from '../../lib/speedtest.ts';
import EpisodeGrid from '../EpisodeGrid.vue';

const props = defineProps<{
  tab: 'eps' | 'lines';
  narrow: boolean;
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
  followBusy: boolean;
}>();

const emit = defineEmits<{
  'update:tab': [val: 'eps' | 'lines'];
  'update:preferFast': [val: boolean];
  pick: [index: number];
  toggleFollow: [];
  speedTest: [];
  cancelSpeed: [];
  toggleSpeedSync: [on: boolean];
  forgetSpeeds: [];
}>();

const HEALTH_TEXT: Record<PlayCandidate['health'], string> = { healthy: '健康', degraded: '降级', down: '不可用', unknown: '未检测' };

/** 侧栏底部：“第 13 集预计” / “11 月 28 日 周五更新” */
const nextAir = computed(() => {
  const n = props.detail?.video.nextAir;
  if (!n) return null;
  const d = new Date(`${n.date}T00:00:00`);
  const wd = '日一二三四五六'[d.getDay()];
  return { head: `${n.ep ? `第 ${n.ep} 集` : '下一集'}预计`, date: `${d.getMonth() + 1} 月 ${d.getDate()} 日 周${wd}更新` };
});

/** 选集标题：“ikun极速源 · 更新至 12 集” */
const epCountText = computed(() => {
  const line = props.episodeLine;
  if (!line) return '';
  const v = props.detail?.video;
  const n = line.episodes.length;
  return `${line.label} · ${v && !v.isFinished ? `更新至 ${n} 集` : `共 ${n} 集`}`;
});

const failedReason = (c: PlayCandidate) => props.failures.find((f) => f.lineId === c.lineId)?.reason;

function candTitle(c: PlayCandidate) {
  return `${c.sourceName} · 源状态：${HEALTH_TEXT[c.health]}${c.demoted ? ' · 最近多次播放失败，已排到后面' : ''}`;
}

function lineNote(c: PlayCandidate, i: number) {
  const parts = [c.sourceName !== c.label ? c.sourceName : '', HEALTH_TEXT[c.health]];
  if (i === props.candIdx && props.proxied) parts.push('去广告代理');
  const why = failedReason(c);
  if (why) return `这一集打不开：${why}`;
  if (c.demoted) return '最近 10 分钟播放失败较多，已排到后面';
  return parts.filter(Boolean).join(' · ');
}

function onPreferFastChange(e: Event) {
  emit('update:preferFast', (e.target as HTMLInputElement).checked);
}

function onSyncChange(e: Event) {
  emit('toggleSpeedSync', (e.target as HTMLInputElement).checked);
}
</script>

<template>
  <Teleport defer to="#side-narrow" :disabled="!narrow">
    <aside class="side" aria-label="选集与线路">
      <div class="side-in">
        <div class="tabs" role="group" aria-label="切换">
          <button type="button" :aria-pressed="tab === 'eps'" @click="emit('update:tab', 'eps')">
            选集<span v-if="episodeLine" class="mono">{{ episodeLine.episodes.length }}</span>
          </button>
          <button type="button" :aria-pressed="tab === 'lines'" @click="emit('update:tab', 'lines')">
            线路<span class="mono">{{ info.candidates.length }}</span>
          </button>
        </div>

        <div v-show="tab === 'eps'" class="pane">
          <EpisodeGrid
            v-if="episodeLine"
            :key="episodeLine.id"
            class="side-eps"
            variant="side"
            :episodes="episodeLine.episodes"
            :current="info.episode.key"
            :watched="curEpIdx > 0 ? curEpIdx : undefined"
            :progress="posPct"
            :to="(ep) => ({ query: { ep: ep.key, line: episodeLine!.id } })"
          >
            <template #head>
              <span class="side-sub">{{ epCountText }}</span>
            </template>
          </EpisodeGrid>
          <div v-if="curEpIdx > 0 || posPct > 0" class="legend" aria-hidden="true">
            <span><i class="lg watched" />看过</span>
            <span><i class="lg now" />正在看</span>
          </div>
          <div v-if="detail" class="side-foot">
            <span class="foot-text">
              <template v-if="nextAir">
                <span class="faint-2">{{ nextAir.head }}</span>
                <strong>{{ nextAir.date }}</strong>
              </template>
              <span v-else class="faint-2">{{ detail.video.isFinished ? '已完结' : '下一集更新时间未知' }}</span>
            </span>
            <button
              type="button"
              class="btn pill small follow-btn"
              :class="{ on: !!detail.follow }"
              :aria-pressed="!!detail.follow"
              :disabled="followBusy"
              @click="emit('toggleFollow')"
            >
              {{ detail.follow ? '在追 · 新集会提醒' : '追剧' }}
            </button>
          </div>
        </div>

        <div v-show="tab === 'lines'" class="pane lines-pane">
          <ul class="lines">
            <li v-for="(c, i) in info.candidates" :key="c.lineId">
              <button
                type="button"
                :class="{ on: i === candIdx, dead: !!failedReason(c) }"
                :aria-pressed="i === candIdx"
                :title="candTitle(c)"
                @click="emit('pick', i)"
              >
                <span class="hdot" :class="c.health" aria-hidden="true"></span>
                <span class="l-text">
                  <span class="l-name">{{ c.label }}</span>
                  <span class="l-note">{{ lineNote(c, i) }}</span>
                </span>
                <span v-if="fastest === c.lineId && !speedBusy" class="tag fast">最快</span>
                <span
                  v-else-if="preferred === c.lineId"
                  class="tag pref"
                  :title="syncSpeedsOn ? '测速记录（包括同步过来的）显示这条线路明显更快，所以先用它' : '这台设备上测得这条线路明显更快，所以先用它'"
                  >{{ syncSpeedsOn ? '测得较快' : '本机较快' }}</span
                >
                <span v-else-if="c.demoted" class="tag weak">不稳定</span>
                <span v-if="speed[c.lineId]" class="spd mono" :class="{ bad: speed[c.lineId] !== 'pending' && !(speed[c.lineId] as SpeedResult).ok }">
                  {{ speedLabel(speed[c.lineId]!) }}
                </span>
              </button>
            </li>
          </ul>
          <button type="button" class="speed-btn" @click="speedBusy ? emit('cancelSpeed') : emit('speedTest')">
            {{ speedBusy ? '停止测速' : '给每条线路测速' }}
          </button>
          <p class="hint faint">依次下载每条线路的一小段视频比较速度，会用掉一些流量。</p>
          <span class="sr-only" role="status">{{ speedBusy ? '正在测速' : fastest !== null ? '测速完成' : '' }}</span>
          <div class="lines-foot">
            <label class="check" title="根据这台设备的测速和播放速度，先用明显更快的线路；记录 14 天后过期">
              <input :checked="preferFast" type="checkbox" @change="onPreferFastChange" />
              <span>优先用测得较快的线路</span>
            </label>
            <label
              class="check"
              title="打开后，这台设备的测速记录会和同一账号下也打开了同步的设备合并（存在服务器上，只有线路的源和速度，不含播放地址）；家里和外面网络不同时可以只在常用的设备上打开"
            >
              <input type="checkbox" :checked="syncSpeedsOn" @change="onSyncChange" />
              <span>在我的设备间同步测速记录</span>
            </label>
            <button type="button" class="link-btn" @click="emit('forgetSpeeds')">{{ syncSpeedsOn ? '清除测速记录' : '清除本机测速记录' }}</button>
          </div>
        </div>
      </div>
    </aside>
  </Teleport>
</template>

<style scoped>
.side { position: relative; min-height: 360px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.side-in { position: absolute; inset: 0; display: flex; flex-direction: column; }
.tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; padding: 6px; border-bottom: 1px solid var(--line-soft); }
.tabs button {
  min-height: 38px; border-radius: var(--r-sm); border: 0; background: transparent; color: var(--text-2); font: inherit; font-size: 14.5px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.tabs button:hover { color: var(--text); background: rgb(244 239 230 / 0.045); }
.tabs button[aria-pressed='true'] { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }
.tabs .mono { font-size: 12px; color: var(--text-3); font-weight: 400; }
.pane { flex: 1; min-height: 0; padding: 14px 14px 16px; display: flex; flex-direction: column; gap: 12px; }
/* 选集网格按内容高，集多时在栏里滚动；图例紧跟网格，底部的更新提示贴底 */
.side-eps { flex: 0 1 auto; min-height: 0; }
.side-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: var(--text-2); }
.legend { flex: none; display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--text-3); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.lg { width: 14px; height: 3px; border-radius: 99px; background: rgb(244 239 230 / 0.28); }
.lg.now { background: var(--accent); }
.side-foot { flex: none; margin-top: auto; display: flex; align-items: center; gap: 12px; padding: 12px 13px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); }
.foot-text { flex: 1; min-width: 0; display: flex; flex-direction: column; font-size: 13px; }
.foot-text strong { font-weight: 600; }
.faint-2 { color: var(--text-2); }
.btn.pill { border-radius: 999px; min-height: 44px; padding: 0 18px; }
.btn.pill.small { min-height: 34px; padding: 0 14px; font-size: 13px; }
.follow-btn { min-height: 36px; border: 0; background: var(--accent); color: var(--accent-ink); font-weight: 600; }
.follow-btn.on { background: var(--surface-3); color: var(--text); border: 1px solid var(--line); }

.lines-pane { overflow-y: auto; }
.lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.lines button {
  width: 100%; min-height: 56px; padding: 8px 11px; border-radius: var(--radius); border: 1px solid transparent; background: transparent;
  color: var(--text); font: inherit; text-align: left; cursor: pointer; display: flex; align-items: center; gap: 10px;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.lines button:hover { background: rgb(244 239 230 / 0.045); }
.lines button.on { background: var(--surface-2); border-color: var(--line); box-shadow: inset 3px 0 0 var(--accent); }
.lines button.dead .l-name { color: var(--text-3); text-decoration: line-through; }
.hdot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--text-3); }
.hdot.healthy { background: var(--ok); }
.hdot.degraded { background: var(--warn); }
.hdot.down { background: var(--bad); }
.l-text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.l-name { font-weight: 700; }
.l-note { font-size: 12px; color: var(--text-3); }
.dead .l-note { color: #e8a397; }
.tag { flex: none; padding: 1px 8px; border-radius: 6px; font-size: 12px; font-weight: 700; }
.tag.fast { background: rgb(79 192 141 / 0.16); color: #7fd9ae; }
.tag.pref { border: 1px solid var(--accent); color: var(--accent); font-weight: 400; }
.tag.weak { background: rgb(243 211 92 / 0.14); color: var(--warn); }
.spd { flex: none; font-size: 12px; color: var(--text-2); text-align: right; }
.spd.bad { color: #e8a397; }
.speed-btn {
  flex: none; min-height: 40px; border-radius: 10px; border: 1px dashed #3a332c; background: transparent; color: #d9d2c8; font: inherit; font-size: 14px; cursor: pointer;
}
.speed-btn:hover { border-color: var(--accent); color: var(--text); }
.hint { margin: 0; font-size: 12px; }
.lines-foot { margin-top: auto; padding-top: 10px; border-top: 1px solid #221f1c; display: flex; flex-direction: column; gap: 2px; }
.check { min-height: 40px; display: flex; align-items: center; gap: 10px; font-size: 14px; cursor: pointer; }
.check input { width: 18px; height: 18px; accent-color: var(--accent); }
.link-btn { min-height: 32px; padding: 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 13px; text-decoration: underline; cursor: pointer; }
.link-btn:hover { color: var(--text); }
.lines-foot .link-btn { align-self: flex-start; }

@media (max-width: 960px) {
  .side { min-height: 0; }
  .side-in { position: static; }
  .pane { padding-bottom: 14px; }
}
</style>
