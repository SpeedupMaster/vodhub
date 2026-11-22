<script setup lang="ts">
import type { SessionItem } from '@vodhub/shared';
import { onMounted, ref } from 'vue';
import { api, ApiError } from '../api.ts';
import { ago } from '../lib/time.ts';

/** 登录设备列表（M10）：可以单独退出某一台，也可以退出其他所有设备 */
const list = ref<SessionItem[] | null>(null);
const busy = ref<string | null>(null);
const note = ref<{ ok: boolean; text: string } | null>(null);

async function load() {
  list.value = await api.account.sessions().catch(() => []);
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

const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <section class="card sec" aria-labelledby="h-dev">
    <h2 id="h-dev">登录设备</h2>
    <p class="faint small">每次登录记一台设备。不认识的、或者丢了的设备可以单独退出；修改密码会让其他设备全部退出。</p>
    <p v-if="!list" class="faint small">加载中…</p>
    <ul v-else class="devices">
      <li v-for="s in list" :key="s.id" class="dev" :class="{ cur: s.current }">
        <div class="info">
          <strong>{{ s.device }}</strong>
          <span v-if="s.current" class="tag">这台设备</span>
          <span class="faint small">
            {{ s.current ? '正在使用' : `最近活动 ${ago(s.lastSeenAt)}` }} · <span class="mono">{{ s.ip || '未知 IP' }}</span>
          </span>
          <span class="faint small" :title="when(s.createdAt)">登录于 {{ when(s.createdAt) }}</span>
        </div>
        <button class="btn ghost small" type="button" :disabled="busy !== null" :aria-label="`退出 ${s.device}${s.current ? `（这台设备）` : ``}`" @click="revoke(s)">退出</button>
      </li>
      <li v-if="list.length === 0" class="faint small">没有登录记录。</li>
    </ul>
    <div class="ops">
      <button class="btn" type="button" :disabled="busy !== null || (list?.length ?? 0) < 2" @click="logoutOthers">退出其他所有设备</button>
      <span v-if="note" class="small" :class="note.ok ? 'ok' : 'bad'" role="status">{{ note.text }}</span>
    </div>
  </section>
</template>

<style scoped>
.sec { padding: 20px 22px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; }
.sec p { margin: 0; }
.sec .input { width: 100%; min-width: 0; }
.sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
h2 { margin: 0; font-family: var(--serif); font-size: 20px; }
.ops { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ops .btn { max-width: 100%; white-space: normal; }
.small { font-size: 13px; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
.devices { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.dev { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; }
.dev.cur { border-color: var(--accent); }
.info { display: grid; gap: 2px; min-width: 0; }
.info strong { font-weight: 600; }
.tag { justify-self: start; font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--accent); color: var(--accent); }
</style>
