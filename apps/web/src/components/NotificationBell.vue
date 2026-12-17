<script setup lang="ts">
import type { NotificationItem } from '@vodhub/shared';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useMediaQuery } from '../composables/useMediaQuery.ts';
import {
  inbox,
  inboxError,
  inboxLoading,
  loadInbox,
  markAllNotificationsRead,
  markNotificationRead,
  unread,
} from '../lib/inbox.ts';
import { ago } from '../lib/time.ts';

const router = useRouter();
const route = useRoute();
const open = ref(false);
const isMobile = useMediaQuery('(max-width: 640px)');
const rootEl = ref<HTMLElement | null>(null);

function delivery(n: NotificationItem) {
  if (n.push === 'pending') return '等待推送（免打扰 / 每日汇总）';
  if (n.deliveredVia.length) return `${n.deliveredVia.join('、')} 已送达`;
  return '';
}

function toggle() {
  open.value = !open.value;
  if (open.value) void loadInbox();
}

function close() {
  open.value = false;
}

async function openItem(n: NotificationItem) {
  await markNotificationRead(n);
  close();
  if (n.href) void router.push(n.href);
}

async function readAll() {
  inboxError.value = '';
  try {
    await markAllNotificationsRead();
  } catch (e) {
    inboxError.value = (e as Error).message;
  }
}

function onDocClick(e: MouseEvent) {
  if (!open.value || isMobile.value) return;
  const target = e.target as Node | null;
  if (rootEl.value && target && !rootEl.value.contains(target)) close();
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) close();
}

watch(
  () => route.fullPath,
  () => close(),
);

onMounted(() => {
  document.addEventListener('mousedown', onDocClick);
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick);
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div ref="rootEl" class="bell-wrap">
    <button
      type="button"
      class="bell-btn"
      :class="{ open }"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :aria-label="unread ? `站内通知（${unread} 条未读）` : '站内通知'"
      title="站内通知"
      @click="toggle"
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
        <path d="M10 20a2 2 0 0 0 4 0" />
      </svg>
      <span v-if="unread" class="bell-badge mono">{{ unread > 99 ? '99+' : unread }}</span>
    </button>

    <!-- Desktop Popover -->
    <Transition name="bell-pop">
      <section v-if="open && !isMobile" class="pop" role="dialog" aria-label="站内通知">
      <div class="pop-head">
        <h3>
          站内通知
          <span v-if="unread" class="unread-pill mono">{{ unread }} 未读</span>
        </h3>
        <button type="button" class="btn ghost small" :disabled="!unread" @click="readAll">全部已读</button>
      </div>
      <div class="pop-body">
        <p v-if="inboxError" class="pop-msg bad">{{ inboxError }}</p>
        <p v-else-if="inboxLoading && !inbox" class="pop-msg">加载中…</p>
        <p v-else-if="!inbox?.items.length" class="pop-msg">还没有通知。追的剧更新、预约的剧上线时会出现在这里。</p>
        <ul v-else class="note-list">
          <li v-for="n in inbox.items" :key="n.id">
            <button type="button" class="note-btn" :class="{ unread: !n.readAt }" @click="openItem(n)">
              <span class="note-dot" :class="[n.kind, { read: !!n.readAt }]" aria-hidden="true" />
              <span class="note-text">
                <span class="note-title">{{ n.title }}</span>
                <span v-if="n.body" class="note-sub">{{ n.body }}</span>
                <span class="note-time">{{ ago(n.createdAt) }}<template v-if="delivery(n)"> · {{ delivery(n) }}</template></span>
              </span>
            </button>
          </li>
        </ul>
      </div>
      <div class="pop-foot">
        <RouterLink to="/settings" class="foot-link" @click="close">推送渠道与免打扰设置 →</RouterLink>
      </div>
      </section>
    </Transition>

    <!-- Mobile Half-Screen Bottom Sheet -->
    <Teleport to="body">
      <div v-if="open && isMobile" class="sheet-backdrop" @click.self="close">
        <section class="sheet" role="dialog" aria-modal="true" aria-label="站内通知">
          <div class="grabber" aria-hidden="true" />
          <div class="pop-head">
            <h3>
              站内通知
              <span v-if="unread" class="unread-pill mono">{{ unread }} 未读</span>
            </h3>
            <div class="sheet-ops">
              <button type="button" class="btn ghost small" :disabled="!unread" @click="readAll">全部已读</button>
              <button type="button" class="btn ghost small" aria-label="关闭通知" @click="close">关闭</button>
            </div>
          </div>
          <div class="pop-body mobile">
            <p v-if="inboxError" class="pop-msg bad">{{ inboxError }}</p>
            <p v-else-if="inboxLoading && !inbox" class="pop-msg">加载中…</p>
            <p v-else-if="!inbox?.items.length" class="pop-msg">还没有通知。追的剧更新、预约的剧上线时会出现在这里。</p>
            <ul v-else class="note-list">
              <li v-for="n in inbox.items" :key="n.id">
                <button type="button" class="note-btn" :class="{ unread: !n.readAt }" @click="openItem(n)">
                  <span class="note-dot" :class="[n.kind, { read: !!n.readAt }]" aria-hidden="true" />
                  <span class="note-text">
                    <span class="note-title">{{ n.title }}</span>
                    <span v-if="n.body" class="note-sub">{{ n.body }}</span>
                    <span class="note-time">{{ ago(n.createdAt) }}<template v-if="delivery(n)"> · {{ delivery(n) }}</template></span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
          <div class="pop-foot">
            <RouterLink to="/settings" class="foot-link" @click="close">推送渠道与免打扰设置 →</RouterLink>
          </div>
        </section>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.bell-wrap { position: relative; display: inline-flex; align-items: center; }
.bell-btn {
  position: relative;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  transition:
    border-color var(--t-fast) var(--ease),
    color var(--t-fast) var(--ease),
    background-color var(--t-fast) var(--ease),
    transform var(--t-fast) var(--ease);
}
.bell-btn:hover {
  background: rgb(var(--ink-rgb) / 0.065);
  color: var(--text);
}
.bell-btn:active {
  transform: scale(0.96);
}
.bell-btn.open {
  border-color: var(--line);
  background: rgb(var(--ink-rgb) / 0.1);
  color: var(--text);
}
.bell-badge {
  position: absolute;
  top: 1px;
  right: 1px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-text);
  color: var(--accent-ink);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  box-shadow: 0 0 0 1.5px rgb(var(--bg-rgb) / 0.92);
  pointer-events: none;
}

.bell-pop-enter-active {
  transition: opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.bell-pop-leave-active {
  transition: opacity 110ms ease;
}
.bell-pop-enter-from {
  opacity: 0;
  transform: translateY(-6px);
}
.bell-pop-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .bell-pop-enter-active,
  .bell-pop-leave-active {
    transition: none;
  }
}

.pop {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  width: 356px;
  max-width: calc(100vw - 24px);
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  overflow: hidden;
  z-index: 60;
}
.pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--line-soft);
}
.pop-head h3 {
  margin: 0;
  font-size: 14.5px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.unread-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 700;
}
.pop-body { max-height: 360px; overflow-y: auto; }
.pop-body.mobile { max-height: 52vh; }
.pop-msg { margin: 0; padding: 20px 16px; font-size: 13px; color: var(--text-3); text-align: center; }
.pop-msg.bad { color: var(--bad-text); }

.note-list { list-style: none; margin: 0; padding: 0; }
.note-list li + li { border-top: 1px solid var(--line-soft); }
.note-btn {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 12px 14px;
  text-align: left;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease);
}
.note-btn:hover { background: rgb(var(--ink-rgb) / 0.045); }
.note-btn.unread { background: rgb(var(--accent-rgb) / 0.045); }
.note-btn.unread:hover { background: rgb(var(--accent-rgb) / 0.085); }
.note-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-top: 6px;
  flex: none;
  background: var(--accent);
}
.note-dot.online,
.note-dot.finished { background: var(--ok); }
.note-dot.line { background: var(--bad); }
.note-dot.read { background: var(--line); }

.note-text { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.note-title { font-size: 13.5px; color: var(--text-2); line-height: 1.4; }
.note-btn.unread .note-title { color: var(--text); font-weight: 600; }
.note-sub { font-size: 12.5px; color: var(--text-3); line-height: 1.45; }
.note-time { font-size: 11.5px; color: var(--text-3); }

.pop-foot {
  padding: 10px 14px;
  background: var(--surface-0);
  border-top: 1px solid var(--line-soft);
  display: flex;
  justify-content: flex-end;
}
.foot-link { font-size: 12.5px; color: var(--accent-text); }
.foot-link:hover { color: var(--accent-hover); }

.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: flex-end;
}
.sheet {
  width: 100%;
  border-radius: 20px 20px 0 0;
  background: var(--surface);
  border-top: 1px solid var(--line-strong);
  box-shadow: 0 -16px 40px rgb(0 0 0 / 0.65);
  padding-top: 8px;
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
.grabber {
  width: 38px;
  height: 4px;
  border-radius: 99px;
  background: var(--line-strong);
  margin: 0 auto 4px;
}
.sheet-ops { display: flex; align-items: center; gap: 6px; }
</style>
