<script lang="ts">
/** 模块级弹窗栈：保证多层弹窗叠放时只有最顶层响应 Escape，且仅在最后一层关闭时恢复 body 滚动 */
const openStack: symbol[] = [];

function lockBody(id: symbol) {
  if (!openStack.includes(id)) openStack.push(id);
  document.body.style.overflow = 'hidden';
}

function unlockBody(id: symbol) {
  const idx = openStack.indexOf(id);
  if (idx >= 0) openStack.splice(idx, 1);
  if (openStack.length === 0) document.body.style.overflow = '';
}

function isTopSheet(id: symbol) {
  return openStack.length > 0 && openStack[openStack.length - 1] === id;
}
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';

/**
 * 统一弹窗 / 移动半屏抽屉基座。
 * 桌面端居中展示，≤ 640px 自动滑起贴底半屏抽屉，支持栈式 Escape、遮罩关闭及焦点自动归还。
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    subtitle?: string;
    width?: number;
    dismissible?: boolean;
  }>(),
  { width: 560, subtitle: '', dismissible: true },
);

const emit = defineEmits<{ close: [] }>();
const sheetId = Symbol('base-sheet');
const boxEl = ref<HTMLElement | null>(null);
let previousFocus: HTMLElement | null = null;

function requestClose() {
  if (!props.dismissible) return;
  emit('close');
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open && props.dismissible && isTopSheet(sheetId)) {
    e.preventDefault();
    emit('close');
  }
}

function restoreFocus() {
  const target = previousFocus;
  previousFocus = null;
  if (target && typeof target.focus === 'function' && document.contains(target)) {
    target.focus({ preventScroll: true });
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      lockBody(sheetId);
      window.addEventListener('keydown', onKey);
      void nextTick().then(() => {
        if (props.open) boxEl.value?.focus({ preventScroll: true });
      });
    } else {
      window.removeEventListener('keydown', onKey);
      unlockBody(sheetId);
      restoreFocus();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  unlockBody(sheetId);
  restoreFocus();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="sheet-mask" @click.self="requestClose">
      <div
        ref="boxEl"
        class="sheet-box"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
        :style="{ '--sheet-w': `${width}px` }"
      >
        <span class="sheet-grab" aria-hidden="true"></span>
        <header class="sheet-head">
          <div class="sheet-title-wrap">
            <div class="sheet-title-row">
              <h2 class="title-serif">{{ title }}</h2>
              <slot name="badge" />
            </div>
            <p v-if="subtitle" class="sheet-sub">{{ subtitle }}</p>
          </div>
          <button v-if="dismissible" type="button" class="sheet-close" aria-label="关闭" @click="requestClose">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div class="sheet-body">
          <slot />
        </div>
        <div v-if="$slots.banner" class="sheet-banner">
          <slot name="banner" />
        </div>
        <footer v-if="$slots.footer" class="sheet-foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sheet-mask {
  position: fixed;
  inset: 0;
  z-index: 65;
  background: rgb(0 0 0 / 0.64);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.sheet-box {
  width: min(var(--sheet-w, 560px), 100%);
  max-height: calc(100dvh - 40px);
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg), var(--rim);
  overflow: hidden;
  animation: sheet-pop 180ms var(--ease);
}
.sheet-box:focus {
  outline: none;
}
.sheet-grab { display: none; }
.sheet-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--line-soft);
}
.sheet-title-wrap { min-width: 0; display: grid; gap: 3px; }
.sheet-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sheet-title-row h2 { margin: 0; font-size: 20px; line-height: 1.25; }
.sheet-sub { margin: 0; font-size: 12.5px; color: var(--text-3); overflow-wrap: anywhere; }
.sheet-close {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  border: 1px solid var(--line-soft);
  background: transparent;
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.sheet-close:hover { background: rgb(var(--ink-rgb) / 0.07); color: var(--text); }
.sheet-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px 22px 22px;
  display: grid;
  gap: 16px;
  align-content: start;
}
.sheet-banner {
  padding: 10px 22px;
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
}
.sheet-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 22px;
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
}

@keyframes sheet-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

@media (max-width: 640px) {
  .sheet-mask {
    align-items: end;
    justify-items: stretch;
    padding: 0;
  }
  .sheet-box {
    width: 100%;
    max-height: 86dvh;
    border-radius: 20px 20px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
    animation: sheet-up 220ms var(--ease);
  }
  .sheet-grab {
    display: block;
    width: 38px;
    height: 4px;
    border-radius: 99px;
    background: var(--line-strong);
    margin: 10px auto 0;
  }
  .sheet-head { padding: 12px 16px 12px; }
  .sheet-body { padding: 14px 16px 18px; }
  .sheet-banner { padding: 10px 16px; }
  .sheet-foot { padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px)); }
  .sheet-close { width: 44px; height: 44px; }
}

@keyframes sheet-up {
  from { transform: translateY(28px); opacity: 0.7; }
  to { transform: translateY(0); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .sheet-box { animation: none; }
}
</style>
