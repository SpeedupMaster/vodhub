<script setup lang="ts">
import type { SessionItem } from '@vodhub/shared';
import { onMounted, ref } from 'vue';
import { api, ApiError } from '../api.ts';
import { ago } from '../lib/time.ts';

/** 登录设备列表（M10）：可以单独退出某一台，也可以退出其他所有设备 */
const emit = defineEmits<{ count: [number] }>();
const list = ref<SessionItem[] | null>(null);
const busy = ref<string | null>(null);
const note = ref<{ ok: boolean; text: string } | null>(null);

async function load() {
  list.value = await api.account.sessions().catch(() => []);
  emit('count', list.value.length);
}
onMounted(load);

async function act(id: string, fn: () => Promise<string | null>) {
  busy.value = id;
  note.value = null;
  try {
    const text = await fn();
    if (text) note.value = { ok: true, text };
    await load();
  } catch (e) {
    note.value = { ok: false, text: e instanceof ApiError ? e.message : (e as Error).message };
  } finally {
    busy.value = null;
  }
}

const revoke = (s: SessionItem) =>
  act(s.id, async () => {
    if (s.current) {
      if (!confirm('退出这台设备？退出后需要重新登录。')) return null;
      await api.account.revokeSession(s.id);
      location.assign('/login');
      return null;
    }
    await api.account.revokeSession(s.id);
    return `已让 ${s.device} 退出登录`;
  });

const logoutOthers = () =>
  act('others', async () => {
    if (!confirm('让其他所有设备退出登录？这台设备保持登录。')) return null;
    await api.account.logoutOthers();
    return '其他设备已退出登录';
  });

const PHONE = 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2';
const PC = 'M3 4h18v12H3zM8 21h8M12 16v5';
const isPhone = (d: string) => /android|ios|iphone|ipad|手机|mobile/i.test(d);
const day = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <section class="set-panel" aria-labelledby="h-dev">
    <div class="set-body">
      <div class="top">
        <span class="set-head grow">
          <h2 id="h-dev">登录设备</h2>
          <span>每次登录记一台设备。不认识或丢了的设备可以单独退出；修改密码会让其他设备全部退出</span>
        </span>
        <button class="btn small ghost danger" type="button" :disabled="busy !== null || (list?.length ?? 0) < 2" @click="logoutOthers">退出其他所有设备</button>
      </div>
      <p v-if="!list" class="faint small">加载中…</p>
      <ul v-else class="devices">
        <li v-for="s in list" :key="s.id" class="dev">
          <span class="dev-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path :d="isPhone(s.device) ? PHONE : PC" /></svg>
          </span>
          <span class="info">
            <span class="name-row">
              <span class="name">{{ s.device }}</span>
              <span v-if="s.current" class="tag">这台设备</span>
            </span>
            <span class="meta">
              {{ s.current ? '正在使用' : `最近活动 ${ago(s.lastSeenAt)}` }} · <span class="mono">{{ s.ip || '未知 IP' }}</span> ·
              <span :title="when(s.createdAt)">登录于 {{ day(s.createdAt) }}</span>
            </span>
          </span>
          <button class="btn small ghost" type="button" :disabled="busy !== null" :aria-label="`退出 ${s.device}${s.current ? `（这台设备）` : ``}`" @click="revoke(s)">退出</button>
        </li>
        <li v-if="list.length === 0" class="faint small">没有登录记录。</li>
      </ul>
      <p v-if="note" class="small" :class="note.ok ? 'ok' : 'bad'" role="status">{{ note.text }}</p>
    </div>
  </section>
</template>

<style scoped>
.set-body p { margin: 0; }
.top { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; }
.grow { flex: 1 1 320px; }
.danger { color: var(--bad-text); }
.small { font-size: 13px; }
.ok { color: var(--ok-text); }
.bad { color: var(--bad-text); }
.devices { list-style: none; margin: 0; padding: 0; display: grid; }
.dev { display: flex; align-items: center; gap: 14px; padding: 13px 0; }
.dev + .dev { border-top: 1px solid var(--line-soft); }
.dev-icon { flex: 0 0 40px; height: 40px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); color: var(--text-2); display: grid; place-items: center; }
.info { flex: 1; min-width: 0; display: grid; gap: 2px; }
.name-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
.tag { flex: none; padding: 0 8px; border-radius: 999px; background: var(--ok-soft); color: var(--ok-text); font-size: 11.5px; font-weight: 600; line-height: 20px; }
.meta { font-size: 12px; color: var(--text-3); }
</style>
