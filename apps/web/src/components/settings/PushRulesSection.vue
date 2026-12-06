<script setup lang="ts">
import type { NotificationItem, NotifyPrefs } from '@vodhub/shared';
import { computed } from 'vue';
import {
  buildPreviewCopy,
  computeQuietTimeline,
  DAY_MINUTES,
  formatMinutes,
  formatViaTags,
  PUSH_RULES,
  pctOfDay,
} from '../../lib/pushSettings.ts';
import { ago } from '../../lib/time.ts';
import BrandMark from '../BrandMark.vue';
import ToggleSwitch from '../ToggleSwitch.vue';

const props = defineProps<{
  prefs: NotifyPrefs;
  savedMode: NotifyPrefs['mode'];
  timezone: string;
  nowMin: number;
  recent: NotificationItem[] | null;
  isAdmin: boolean;
  isMobile: boolean;
  mobTab: 'channels' | 'rules' | 'log';
}>();

const rules = computed(() => PUSH_RULES.filter((r) => !r.admin || props.isAdmin));
const quiet = computed(() => computeQuietTimeline(props.prefs.quietStart, props.prefs.quietEnd, props.nowMin));
const nowText = computed(() => formatMinutes(props.nowMin));

/** 从最近通知中提取一部真实片名用于预览，没记录时回退默认 */
const sampleShow = computed(() => {
  const first = props.recent?.find((n) => /《([^》]+)》/.test(n.title));
  return first?.title.match(/《([^》]+)》/)?.[1] ?? null;
});

const preview = computed(() => buildPreviewCopy(props.prefs, sampleShow.value));
const via = (n: NotificationItem) => formatViaTags(n, props.savedMode);
</script>

<template>
  <section v-show="!isMobile || mobTab === 'rules' || mobTab === 'log'" class="sec" aria-labelledby="h-rules">
    <div v-if="!isMobile" class="sec-head">
      <div class="sec-title">
        <h2 id="h-rules">推送规则与实时预览</h2>
        <span class="sec-sub">修改规则后底部弹出保存栏；右侧实时演示当前规则下的提醒样式与最近送达记录</span>
      </div>
    </div>

    <div class="rules-deck">
      <!-- 左：规则面板 -->
      <div v-show="!isMobile || mobTab === 'rules'" class="panel">
        <div class="panel-pad">
          <!-- 推送方式 -->
          <fieldset class="mode-grid">
            <legend class="sr-only">推送方式</legend>
            <label class="mode-card" :class="{ on: prefs.mode === 'realtime' }">
              <input v-model="prefs.mode" type="radio" name="mode" value="realtime" class="sr-only" />
              <span class="mode-head"><b>实时推送</b><span class="radio-dot" aria-hidden="true" /></span>
              <span class="mode-sub">确认新集能播放后马上推送；10 分钟内多个片源的同一次更新只推一次。</span>
            </label>

            <label class="mode-card" :class="{ on: prefs.mode === 'digest' }">
              <input v-model="prefs.mode" type="radio" name="mode" value="digest" class="sr-only" />
              <span class="mode-head"><b>每日汇总</b><span class="radio-dot" aria-hidden="true" /></span>
              <span class="mode-sub">每天固定时间合并推一条，列出这段时间的全部更新；线路异常仍实时提醒。</span>
              <span v-if="prefs.mode === 'digest'" class="digest-row" @click.stop>
                <span>每天</span>
                <input id="digest-time" v-model="prefs.digestTime" type="time" class="time-in" aria-label="每日汇总的推送时间" required />
                <span>推送</span>
              </span>
            </label>
          </fieldset>

          <!-- 免打扰时段与 24h 胶片时间轴 -->
          <div class="quiet-box">
            <div class="quiet-top">
              <div class="quiet-text">
                <b>免打扰时段</b>
                <p>
                  这段时间的提醒先暂存，结束后合并成一条推送（站内信照常）。按 <code class="mono">{{ timezone }}</code> 计算，可在
                  <RouterLink to="/account" class="link">账号</RouterLink> 修改。
                </p>
              </div>
              <ToggleSwitch v-model="prefs.quietEnabled" label="免打扰时段" />
            </div>

            <template v-if="prefs.quietEnabled">
              <div class="quiet-times">
                <label for="qs">从</label>
                <input id="qs" v-model="prefs.quietStart" type="time" class="time-in" required />
                <label for="qe">{{ quiet.crosses ? '到第二天' : '到' }}</label>
                <input id="qe" v-model="prefs.quietEnd" type="time" class="time-in" required />
                <span class="mono faint">{{ quiet.lenText }}</span>
              </div>
              <div
                class="timeline"
                role="img"
                :aria-label="`一天 24 小时里，${prefs.quietStart} 到${quiet.crosses ? '第二天 ' : ' '}${prefs.quietEnd} 免打扰，现在 ${nowText} ${quiet.inQuiet ? '处在免打扰时段' : '会正常推送'}`"
              >
                <div class="track">
                  <span
                    v-for="(b, idx) in quiet.bands"
                    :key="idx"
                    class="band"
                    :style="{ left: pctOfDay(b.from), width: pctOfDay(b.to - b.from) }"
                  />
                  <span v-if="quiet.quietLabel !== null" class="tl-label q" :style="{ left: pctOfDay(quiet.quietLabel) }">免打扰</span>
                  <span v-if="quiet.normalLabel !== null" class="tl-label n" :style="{ left: pctOfDay(quiet.normalLabel) }">正常推送</span>
                  <span class="now-line" :style="{ left: pctOfDay(nowMin) }" />
                </div>
                <div class="ticks mono" aria-hidden="true">
                  <span style="left: 0" :class="{ hide: nowMin < 110 }">0:00</span>
                  <span
                    v-for="h in [6, 12, 18]"
                    :key="h"
                    class="mid"
                    :style="{ left: pctOfDay(h * 60) }"
                    :class="{ hide: Math.abs(nowMin - h * 60) < 100 }"
                  >
                    {{ h }}:00
                  </span>
                  <span class="mid now-t" :style="{ left: pctOfDay(nowMin) }">现在 {{ nowText }}</span>
                  <span style="right: 0" :class="{ hide: nowMin > DAY_MINUTES - 150 }">24:00</span>
                </div>
              </div>
            </template>
          </div>

          <!-- 提醒事件开关（2×2 紧凑格） -->
          <ul class="rule-grid">
            <li v-for="r in rules" :key="r.key" class="rule-tile">
              <div class="rule-tile-info">
                <span class="rule-tile-name">
                  <b>{{ r.label }}</b>
                  <span v-if="r.admin" class="state-pill admin">管理员</span>
                </span>
                <span class="rule-tile-hint">{{ r.hint }}</span>
              </div>
              <ToggleSwitch v-model="prefs[r.key]" :label="r.label" />
            </li>
          </ul>
        </div>
      </div>

      <!-- 右：联动提醒预览 + 最近推送记录合卡 -->
      <aside v-show="!isMobile || mobTab === 'log'" class="panel side-split">
        <div v-if="!isMobile || mobTab === 'log'" class="side-top">
          <div class="side-head">
            <h3>收到的提醒预览</h3>
            <span class="state-pill accent">{{ preview.badge }}</span>
          </div>
          <div class="toast-preview">
            <BrandMark :size="34" variant="solid" />
            <span class="toast-body">
              <span class="toast-meta"><span>VodHub</span><span>刚刚</span></span>
              <b>{{ preview.title }}</b>
              <span>{{ preview.body }}</span>
            </span>
          </div>
          <span class="preview-cap">{{ preview.caption }}</span>
        </div>

        <div class="side-log">
          <div class="side-head">
            <h3>最近推送记录</h3>
            <span class="mono faint xs">近 {{ recent?.length ?? 0 }} 条</span>
          </div>
          <p v-if="!recent" class="faint xs">加载中…</p>
          <p v-else-if="!recent.length" class="faint xs">还没有推送记录，点上方按钮可发一条测试消息。</p>
          <ul v-else class="log-list">
            <li v-for="n in recent" :key="n.id" class="log-row">
              <component :is="n.href ? 'RouterLink' : 'span'" :to="n.href ?? undefined" class="log-title">{{ n.title }}</component>
              <span class="log-meta">
                <span class="mono faint">{{ ago(n.createdAt) }}</span>
                <span v-for="v in via(n)" :key="v.text" class="via-tag" :class="v.cls">{{ v.text }}</span>
              </span>
            </li>
          </ul>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.sec { display: flex; flex-direction: column; gap: 12px; margin-bottom: 24px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.sec-title { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.sec-head h2 { margin: 0; font-size: 16.5px; font-weight: 700; }
.sec-sub { font-size: 12.5px; color: var(--text-3); }
.xs { font-size: 12px; margin: 0; }
.link { color: var(--accent-text); text-decoration: underline; text-underline-offset: 2px; }

.state-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.state-pill.accent { background: var(--accent-soft); color: var(--accent-text); }
.state-pill.admin { background: var(--surface-2); color: var(--text-2); border: 1px solid var(--line-soft); }

.rules-deck {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr);
  gap: 14px;
  align-items: stretch;
}
.panel {
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.panel-pad { padding: 18px; display: grid; gap: 14px; }

.mode-grid { margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.mode-card {
  padding: 13px 15px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--surface-0);
  display: grid;
  gap: 5px;
  align-content: start;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.mode-card:hover { border-color: var(--line-strong); }
.mode-card.on { border-color: var(--accent-text); background: rgb(var(--accent-rgb) / 0.08); }
.mode-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mode-head b { font-size: 14.5px; font-weight: 600; }
.radio-dot {
  width: 16px;
  height: 16px;
  border-radius: 999px;
  border: 1.5px solid var(--line-strong);
  display: grid;
  place-items: center;
  flex: none;
}
.mode-card.on .radio-dot { border-color: var(--accent-text); }
.mode-card.on .radio-dot::after { content: ''; width: 8px; height: 8px; border-radius: 999px; background: var(--accent); }
.mode-sub { font-size: 12.5px; color: var(--text-3); line-height: 1.48; }
.digest-row { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: 12.5px; color: var(--text-2); cursor: default; }

.time-in {
  height: 34px;
  padding: 0 9px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 13px;
  color-scheme: dark;
  transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease);
}
.time-in:focus { border-color: var(--accent-text); box-shadow: 0 0 0 3px rgb(var(--accent-rgb) / 0.14); outline: none; }

.quiet-box {
  padding: 14px 15px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 12px;
}
.quiet-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
.quiet-text { min-width: 0; }
.quiet-text b { font-size: 14.5px; font-weight: 600; }
.quiet-text p { margin: 3px 0 0; font-size: 12.5px; color: var(--text-3); line-height: 1.5; }
.quiet-times { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--text-2); }

.timeline { display: grid; gap: 6px; }
.track {
  position: relative;
  height: 28px;
  border-radius: var(--r-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  overflow: hidden;
}
.band {
  position: absolute;
  top: 0;
  bottom: 0;
  background: repeating-linear-gradient(135deg, var(--surface-3) 0 6px, var(--surface-2) 6px 12px);
}
.tl-label {
  position: absolute;
  top: 0;
  bottom: 0;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}
.tl-label.q { color: var(--text-2); }
.tl-label.n { color: var(--accent-text); font-weight: 600; }
.now-line { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text); }
.ticks { position: relative; height: 16px; font-size: 11px; color: var(--text-3); }
.ticks span { position: absolute; white-space: nowrap; }
.ticks .mid { transform: translateX(-50%); }
.ticks .now-t { color: var(--text); }
.ticks .hide { visibility: hidden; }

.rule-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.rule-tile {
  padding: 12px 13px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.rule-tile-info { min-width: 0; display: grid; gap: 3px; }
.rule-tile-name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.rule-tile-name b { font-size: 13.5px; font-weight: 600; }
.rule-tile-hint { font-size: 12px; color: var(--text-3); line-height: 1.4; }

.side-split { display: flex; flex-direction: column; }
.side-top {
  padding: 18px;
  display: grid;
  gap: 11px;
  border-bottom: 1px solid var(--line-soft);
}
.side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.side-head h3 { margin: 0; font-size: 14.5px; font-weight: 600; }
.toast-preview {
  padding: 12px 13px;
  border-radius: var(--r-md);
  background: var(--surface-2);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm), var(--rim);
  display: flex;
  gap: 11px;
  align-items: flex-start;
}
.toast-body { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 12.5px; color: var(--text-2); }
.toast-body b { font-size: 13.5px; color: var(--text); font-weight: 600; }
.toast-meta { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-3); }
.preview-cap { font-size: 12px; color: var(--text-3); line-height: 1.5; }

.side-log { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 10px; flex: 1; }
.log-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.log-row {
  padding: 9px 11px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 4px;
}
.log-title { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; }
.via-tag { padding: 1px 6px; border-radius: 4px; font-size: 11px; line-height: 17px; }
.via-tag.ok { background: var(--ok-soft); color: var(--ok-text); }
.via-tag.wait { background: var(--warn-soft); color: var(--warn); }
.via-tag.muted { background: var(--surface-2); color: var(--text-2); }

@media (max-width: 1080px) {
  .rules-deck { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  .panel-pad { padding: 14px; }
  .mode-grid,
  .rule-grid { grid-template-columns: minmax(0, 1fr); }
  .side-top,
  .side-log { padding: 14px; }
}
</style>
