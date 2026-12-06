<script setup lang="ts">
import type { SessionItem } from '@vodhub/shared';
import { onMounted, ref } from 'vue';
import { ApiError, api } from '../api.ts';
import { isMobileDeviceName } from '../lib/accountSettings.ts';
import { ago } from '../lib/time.ts';

/** 登录设备列表：支持单独退出或一键退出其他设备，均使用内联二次确认（告别原生 confirm） */
const emit = defineEmits<{ count: [number] }>();
const list = ref<SessionItem[] | null>(null);
const busy = ref<string | null>(null);
const note = ref<{ ok: boolean; text: string } | null>(null);
const confirmSessionId = ref<string | null>(null);
const confirmOthers = ref(false);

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

const confirmRevoke = (s: SessionItem) => {
  confirmSessionId.value = null;
  return act(s.id, async () => {
    await api.account.revokeSession(s.id);
    if (s.current) {
      location.assign('/login');
      return null;
    }
    return `已让 ${s.device} 退出登录`;
  });
};

const confirmLogoutOthers = () => {
  confirmOthers.value = false;
  return act('others', async () => {
    await api.account.logoutOthers();
    return '其他设备已退出登录';
  });
};

const PHONE = 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2';
const PC = 'M3 4h18v12H3zM8 21h8M12 16v5';
const day = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
const when = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
</script>

<template>
  <section class="panel" aria-labelledby="h-dev">
    <div class="panel-body">
      <div class="card-h">
        <h2 id="h-dev">
          登录设备
          <span v-if="list" class="state-pill muted mono">{{ list.length }} 台</span>
        </h2>
        <button
          v-if="!confirmOthers"
          class="btn small ghost danger"
          type="button"
          :disabled="busy !== null || (list?.length ?? 0) < 2"
          @click="(confirmSessionId = null, confirmOthers = true)"
        >
          退出其他所有设备
        </button>
      </div>

      <div v-if="confirmOthers" class="confirm-strip" role="alert">
        <span>确认让其他所有设备退出登录？这台设备保持登录。</span>
        <div class="confirm-ops">
          <button type="button" class="btn small ghost" @click="confirmOthers = false">取消</button>
          <button type="button" class="btn small danger" :disabled="busy !== null" @click="confirmLogoutOthers">确认退出</button>
        </div>
      </div>

      <p v-if="!list" class="faint small">加载中…</p>
      <ul v-else-if="list.length" class="devices">
        <li v-for="s in list" :key="s.id" class="dev" :class="{ cur: s.current }">
          <div class="dev-main">
            <span class="dev-ico" :class="{ ok: s.current }" aria-hidden="true">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path :d="isMobileDeviceName(s.device) ? PHONE : PC" />
              </svg>
            </span>
            <div class="info">
              <div class="name-row">
                <b class="name">{{ s.device }}</b>
                <span v-if="s.current" class="state-pill ok">这台设备</span>
              </div>
              <span class="meta">
                {{ s.current ? '正在使用' : `最近活动 ${ago(s.lastSeenAt)}` }} · <span class="mono">{{ s.ip || '未知 IP' }}</span> ·
                <span :title="when(s.createdAt)">登录于 {{ day(s.createdAt) }}</span>
              </span>
            </div>
            <button
              class="btn small ghost"
              type="button"
              :disabled="busy !== null"
              :aria-label="`退出 ${s.device}${s.current ? '（这台设备）' : ''}`"
              @click="(confirmOthers = false, confirmSessionId = confirmSessionId === s.id ? null : s.id)"
            >
              退出
            </button>
          </div>

          <div v-if="confirmSessionId === s.id" class="confirm-strip" role="alert">
            <span>{{ s.current ? '确认退出这台设备？退出后需要重新登录。' : `确认让「${s.device}」退出登录？` }}</span>
            <div class="confirm-ops">
              <button type="button" class="btn small ghost" @click="confirmSessionId = null">取消</button>
              <button type="button" class="btn small danger" :disabled="busy !== null" @click="confirmRevoke(s)">确认退出</button>
            </div>
          </div>
        </li>
      </ul>
      <p v-else class="faint small">没有登录记录。</p>

      <p v-if="note" class="small" :class="note.ok ? 'ok' : 'bad'" role="status">{{ note.text }}</p>
    </div>

    <div class="panel-foot">
      <span>不认识或丢失的设备可随时单独踢出；修改密码也会让其他设备全部退出。</span>
    </div>
  </section>
</template>

<style scoped>
.panel {
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
}
.panel-body { padding: 18px 20px; display: grid; gap: 13px; flex: 1; align-content: start; }
.panel-foot {
  padding: 12px 20px;
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
  font-size: 12.5px;
  color: var(--text-3);
}
.card-h { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.card-h h2 { margin: 0; font-size: 16px; font-weight: 600; display: inline-flex; align-items: center; gap: 8px; }
.small { margin: 0; font-size: 13px; }
.ok { color: var(--ok-text); }
.bad { color: var(--bad-text); }

.state-pill {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.state-pill.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.3); color: var(--ok-text); }
.state-pill.muted { background: var(--surface-2); border: 1px solid var(--line); color: var(--text-3); }

.devices { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.dev {
  padding: 11px 13px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 8px;
}
.dev.cur { border-color: rgb(71 201 134 / 0.32); }
.dev-main { display: flex; align-items: center; gap: 12px; }
.dev-ico {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: var(--radius);
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  color: var(--text-2);
  display: grid;
  place-items: center;
}
.dev-ico.ok { background: var(--ok-soft); border-color: rgb(71 201 134 / 0.3); color: var(--ok-text); }
.info { flex: 1; min-width: 0; display: grid; gap: 2px; }
.name-row { display: flex; align-items: center; gap: 7px; min-width: 0; flex-wrap: wrap; }
.name { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meta { font-size: 12px; color: var(--text-3); }

.confirm-strip {
  padding: 9px 11px;
  border-radius: var(--r-xs);
  background: var(--bad-soft);
  border: 1px solid rgb(240 110 110 / 0.34);
  color: var(--bad-text);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.confirm-ops { display: flex; align-items: center; gap: 6px; }

@media (max-width: 640px) {
  .panel-body { padding: 15px 14px; }
  .panel-foot { padding: 11px 14px; }
}
</style>
