<script setup lang="ts">
import type { FollowItem } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import EpisodeWindow from './EpisodeWindow.vue';

const props = defineProps<{
  item: FollowItem | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  mark: [ep: number];
  toggleNotify: [];
  unfollow: [];
}>();

const playTo = computed(() => {
  if (!props.item) return '/';
  return `/play/${props.item.video.id}${props.item.cta?.epKey ? `?ep=${props.item.cta.epKey}` : ''}`;
});

const latest = computed(() => props.item?.video.latestEp ?? 0);

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.item) emit('close');
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="item" class="bs-backdrop" @click.self="emit('close')">
      <section class="bs-sheet" role="dialog" aria-modal="true" :aria-label="`${item.video.title} 选集与追剧设置`">
        <div class="grabber" aria-hidden="true" />
        <div class="bs-head">
          <div class="bs-title-wrap">
            <h2 class="title-serif">{{ item.video.title }}</h2>
            <p class="mono bs-sub">
              已看 {{ item.seenEp }} / 更新至 {{ latest }}<template v-if="item.video.totalEps && item.video.totalEps > latest"> / 全 {{ item.video.totalEps }}</template>
              · 点击格子标已看
            </p>
          </div>
          <button type="button" class="btn ghost small" aria-label="关闭抽屉" @click="emit('close')">✕</button>
        </div>

        <div class="bs-legend" aria-hidden="true">
          <span><i class="sw seen" />看过</span>
          <span><i class="sw fresh" />新出</span>
          <span><i class="sw aired" />未看</span>
          <span><i class="sw future" />未播</span>
        </div>

        <EpisodeWindow :item="item" :page-size="15" touch-mode :busy="busy" hide-track @mark="emit('mark', $event)" />

        <div class="bs-switch-row">
          <div>
            <div class="bs-sw-title">新集更新提醒</div>
            <div class="bs-sw-sub">采集源更新后按你的推送设置提醒</div>
          </div>
          <button
            type="button"
            class="toggle-pill"
            role="switch"
            :aria-checked="item.notify"
            :aria-label="`${item.video.title} 更新提醒`"
            @click="emit('toggleNotify')"
          >
            <span class="toggle-knob" />
          </button>
        </div>

        <div class="bs-actions">
          <RouterLink v-if="item.cta" :to="playTo" class="btn primary bs-play" @click="emit('close')">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" /></svg>
            {{ item.cta.label }}
          </RouterLink>
          <RouterLink v-else :to="`/v/${item.video.id}`" class="btn bs-play" @click="emit('close')">影片详情</RouterLink>
          <button type="button" class="btn danger bs-unfollow" @click="emit('unfollow')">取消追剧</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.bs-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: flex-end;
}
.bs-sheet {
  width: 100%;
  border-radius: 20px 20px 0 0;
  background: var(--surface);
  border-top: 1px solid var(--line-strong);
  box-shadow: 0 -16px 44px rgb(0 0 0 / 0.68);
  padding: 10px 16px calc(18px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 82vh;
  overflow-y: auto;
}
.grabber { width: 38px; height: 4px; border-radius: 99px; background: var(--line-strong); margin: 0 auto; }
.bs-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.bs-title-wrap { min-width: 0; }
.bs-title-wrap h2 { margin: 0; font-size: 18px; line-height: 1.3; }
.bs-sub { margin: 3px 0 0; font-size: 12px; color: var(--text-3); }

.bs-legend { display: flex; align-items: center; gap: 12px; font-size: 12px; color: var(--text-3); }
.bs-legend span { display: inline-flex; align-items: center; gap: 5px; }
.sw { width: 10px; height: 10px; border-radius: 2.5px; display: inline-block; }
.sw.seen { background: var(--accent); }
.sw.fresh { background: var(--accent-soft); border: 1.5px solid var(--accent); }
.sw.aired { background: var(--surface-3); border: 1px solid var(--line-strong); }
.sw.future { background: transparent; border: 1px dashed var(--line); }

.bs-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 13px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.bs-sw-title { font-size: 13.5px; font-weight: 600; }
.bs-sw-sub { font-size: 11.5px; color: var(--text-3); margin-top: 2px; }

.toggle-pill {
  position: relative;
  width: 46px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-3);
  padding: 0;
  cursor: pointer;
  flex: none;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.toggle-pill[aria-checked='true'] {
  background: var(--accent);
  border-color: var(--accent-text);
}
.toggle-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 2px 5px rgb(0 0 0 / 0.35);
  transition: transform var(--t-fast) var(--ease);
}
.toggle-pill[aria-checked='true'] .toggle-knob { transform: translateX(20px); }

.bs-actions { display: flex; gap: 8px; }
.bs-play { flex: 1; min-height: 44px; }
.bs-unfollow { min-height: 44px; }
</style>
