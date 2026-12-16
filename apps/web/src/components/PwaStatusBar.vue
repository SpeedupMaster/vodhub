<script setup lang="ts">
import { applyUpdate, dismissUpdate, isOnline, justReconnected, updateAvailable } from '../lib/pwa.ts';

function reloadNow() {
  location.reload();
}
</script>

<template>
  <div
    v-if="!isOnline || justReconnected || updateAvailable"
    class="pwa-stack"
    aria-live="polite"
    aria-atomic="true"
  >
    <div v-if="!isOnline" class="pwa-bar offline" role="status">
      <span class="pwa-dot warn" aria-hidden="true" />
      <span class="pwa-text">当前处于离线状态，仅可浏览已缓存页面</span>
      <button type="button" class="btn small ghost" @click="reloadNow">重试</button>
    </div>

    <div v-else-if="justReconnected" class="pwa-bar online" role="status">
      <span class="pwa-dot ok" aria-hidden="true" />
      <span class="pwa-text">网络已恢复</span>
    </div>

    <div v-if="updateAvailable" class="pwa-bar update" role="status">
      <svg
        class="pwa-ico"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
        <path d="M16 16h5v5" />
      </svg>
      <span class="pwa-text">发现新版本，刷新即可应用更新</span>
      <div class="pwa-ops">
        <button type="button" class="btn small primary" @click="applyUpdate">立即刷新</button>
        <button type="button" class="btn small ghost" @click="dismissUpdate">稍后</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pwa-stack {
  position: fixed;
  left: 50%;
  bottom: calc(18px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 55;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: min(460px, calc(100vw - 28px));
  pointer-events: none;
}
.pwa-bar {
  pointer-events: auto;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px 10px 14px;
  border-radius: var(--r-md);
  background: rgb(20 23 28 / 0.94);
  backdrop-filter: blur(14px) saturate(1.2);
  -webkit-backdrop-filter: blur(14px) saturate(1.2);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  font-size: 13.5px;
  color: var(--text);
}
.pwa-bar.update {
  border-color: var(--accent-border);
}
.pwa-bar.offline {
  border-color: rgb(234 185 73 / 0.36);
}
.pwa-bar.online {
  width: auto;
  padding-right: 16px;
  border-color: rgb(71 201 134 / 0.36);
}
.pwa-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex: none;
}
.pwa-dot.warn {
  background: var(--warn);
  box-shadow: 0 0 0 3px var(--warn-soft);
}
.pwa-dot.ok {
  background: var(--ok);
  box-shadow: 0 0 0 3px var(--ok-soft);
}
.pwa-ico {
  flex: none;
  color: var(--accent-text);
}
.pwa-text {
  flex: 1;
  min-width: 0;
  line-height: 1.4;
}
.pwa-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
@media (max-width: 480px) {
  .pwa-bar {
    flex-wrap: wrap;
    gap: 8px;
  }
  .pwa-ops {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
