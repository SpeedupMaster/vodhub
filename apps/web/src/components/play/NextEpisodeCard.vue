<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  nextLabel: string;
  countdown: number;
  totalSec: number;
  fromOutro: boolean;
  /** 全屏右侧选集抽屉展开时自动左移避让，零重叠 */
  drawerOpen?: boolean;
}>();

const emit = defineEmits<{
  playNow: [];
  cancel: [];
}>();

const thumbText = computed(() => props.nextLabel.replace(/\D/g, '').slice(-3) || '›');
const progressPct = computed(() => ((props.totalSec - props.countdown) / props.totalSec) * 100);
</script>

<template>
  <div class="next-card" :class="{ 'avoid-drawer': drawerOpen }" role="status" @click.stop @dblclick.stop>
    <div class="next-row">
      <span class="next-thumb mono" aria-hidden="true">{{ thumbText }}</span>
      <span class="next-text">
        <span class="next-sub">下一集 · <b>{{ countdown }}</b> 秒后播放</span>
        <strong>{{ nextLabel }}</strong>
      </span>
    </div>
    <span class="next-bar" aria-hidden="true"><i :style="{ width: `${progressPct}%` }" /></span>
    <div class="next-actions">
      <button type="button" class="btn primary pill" @click="emit('playNow')">立即播放</button>
      <button type="button" class="btn pill glass" @click="emit('cancel')">{{ fromOutro ? '看完片尾' : '取消' }}</button>
    </div>
  </div>
</template>

<style scoped>
.next-card {
  position: absolute;
  right: 20px;
  bottom: 74px;
  z-index: 7;
  width: min(328px, calc(100% - 40px));
  box-sizing: border-box;
  padding: 15px;
  border-radius: var(--r-md);
  background: rgb(20 23 28 / 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-lg), var(--rim);
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: right var(--t-mid) var(--ease);
}
.next-card.avoid-drawer {
  right: 376px;
}
.next-row { display: flex; align-items: center; gap: 12px; }
.next-thumb {
  flex: 0 0 88px;
  height: 50px;
  border-radius: 8px;
  background: linear-gradient(150deg, var(--surface-3), var(--surface-0));
  display: grid;
  place-items: center;
  font-weight: 600;
  color: rgb(255 255 255 / 0.65);
}
.next-text { display: flex; flex-direction: column; min-width: 0; }
.next-sub { font-size: 13px; color: var(--text-2); }
.next-sub b { color: var(--accent-text); }
.next-bar { height: 3px; border-radius: 999px; background: rgb(255 255 255 / 0.12); overflow: hidden; }
.next-bar i { display: block; height: 100%; background: var(--accent); transition: width 1s linear; }
.next-actions { display: flex; gap: 8px; }
.next-actions .btn { flex: 1; }
.btn.pill { border-radius: 999px; min-height: 44px; padding: 0 18px; }
.btn.glass { background: rgb(255 255 255 / 0.1); border-color: transparent; color: var(--text); }
.btn.glass:hover { background: rgb(255 255 255 / 0.16); }

@media (max-width: 640px) {
  .next-card { bottom: 12px; right: 12px; }
}
</style>
