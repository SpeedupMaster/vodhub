<script setup lang="ts">
import type { SystemInfo } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../../api.ts';
import SystemConfigSheet, { type SystemPanelKind } from '../../components/admin/SystemConfigSheet.vue';
import { formatBytes } from '../../lib/adminHelpers.ts';
import { refreshAdminStatus } from '../../lib/adminStatus.ts';
import { ago } from '../../lib/time.ts';

const info = ref<SystemInfo | null>(null);
const error = ref('');
const toast = ref('');
const busyBackup = ref(false);
const activePanel = ref<SystemPanelKind>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 4000);
}

async function refresh() {
  try {
    info.value = await api.admin.system();
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function onChanged() {
  await Promise.all([refresh(), refreshAdminStatus()]);
}

async function quickBackup() {
  busyBackup.value = true;
  try {
    const f = await api.admin.backup();
    flash(`已备份 ${f.name}（${formatBytes(f.size)}）`);
    await onChanged();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busyBackup.value = false;
  }
}

onMounted(refresh);
onBeforeUnmount(() => clearTimeout(toastTimer));

const lastBackup = computed(() => info.value?.backups.files[0] ?? null);
const imgPct = computed(() => {
  const img = info.value?.images;
  if (!img || !img.maxMb) return 0;
  return Math.min(100, Math.round((img.bytes / (img.maxMb * 1024 * 1024)) * 100));
});
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!info && !error" class="empty">加载中…</p>

    <!-- 2×2 等高服务状态卡（已彻底移除异地备份与重复的后台任务区块） -->
    <div v-if="info" class="sys-grid">
      <!-- 数据库备份 -->
      <article class="sys-card" :class="{ on: info.backups.available && info.backups.files.length > 0 }">
        <div class="sys-top">
          <span class="sys-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <ellipse cx="12" cy="5" rx="8" ry="3" />
              <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
              <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
            </svg>
          </span>
          <span class="badge" :class="!info.backups.available ? 'bad' : info.backups.files.length ? 'ok' : 'warn'">
            {{ !info.backups.available ? '不可用' : `${info.backups.files.length} 份备份` }}
          </span>
        </div>
        <h2>数据库备份</h2>
        <p class="sys-desc">
          {{ info.db === 'pglite' ? '内嵌 PGlite' : 'Postgres' }} 每日
          <span class="mono">{{ String(info.backups.hour).padStart(2, '0') }}:00</span> 自动备份，保留最近
          <span class="mono">{{ info.backups.keep }}</span> 份。
        </p>
        <div class="sys-foot">
          <span class="faint mono">
            {{ lastBackup ? `最近 ${ago(lastBackup.createdAt)} · ${formatBytes(lastBackup.size)}` : '还没有本地备份' }}
          </span>
          <div class="c-acts">
            <button type="button" class="btn small" :disabled="!info.backups.available || busyBackup" @click="quickBackup">
              {{ busyBackup ? '备份中…' : '立即备份' }}
            </button>
            <button type="button" class="btn small ghost" @click="activePanel = 'backup'">管理</button>
          </div>
        </div>
      </article>

      <!-- TMDB 元数据 -->
      <article class="sys-card" :class="{ on: info.tmdb.configured && !info.tmdb.lastError }">
        <div class="sys-top">
          <span class="sys-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" />
            </svg>
          </span>
          <span class="badge" :class="info.tmdb.lastError ? 'bad' : info.tmdb.configured ? 'ok' : 'line'">
            {{ info.tmdb.lastError ? '出错' : info.tmdb.configured ? '已配置' : '未配置' }}
          </span>
        </div>
        <h2>TMDB 元数据</h2>
        <p class="sys-desc">
          {{
            info.tmdb.lastError
              ? info.tmdb.lastError
              : '每 30 分钟自动补全影片评分、简介、剧集播出日历与备用海报。'
          }}
        </p>
        <div class="sys-foot">
          <span class="faint">
            <template v-if="info.tmdb.configured">
              已匹配 <b class="mono" style="color: var(--text)">{{ info.tmdb.counts.matched.toLocaleString() }}</b> · 待匹配 <span class="mono">{{ info.tmdb.counts.pending }}</span>
            </template>
            <template v-else>评分与更新日历暂未启用</template>
          </span>
          <button type="button" class="btn small" :class="info.tmdb.configured ? 'ghost' : ''" @click="activePanel = 'tmdb'">
            {{ info.tmdb.configured ? '配置' : '去配置' }}
          </button>
        </div>
      </article>

      <!-- 邮件服务（SMTP） -->
      <article class="sys-card" :class="{ on: info.smtp.configured && !info.smtp.lastError }">
        <div class="sys-top">
          <span class="sys-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="m3 7 9 6 9-6" />
            </svg>
          </span>
          <span class="badge" :class="info.smtp.lastError ? 'bad' : info.smtp.configured ? 'ok' : 'line'">
            {{ info.smtp.lastError ? '出错' : info.smtp.configured ? '已配置' : '未配置' }}
          </span>
        </div>
        <h2>邮件服务（SMTP）</h2>
        <p class="sys-desc">
          {{
            info.smtp.lastError
              ? `上次发信失败：${info.smtp.lastError}`
              : '配置后成员可在推送设置中绑定邮箱接收追剧更新与找回密码验证码。'
          }}
        </p>
        <div class="sys-foot">
          <span class="faint mono">{{ info.smtp.configured ? info.smtp.host : '未启用邮件推送' }}</span>
          <button type="button" class="btn small" :class="info.smtp.configured ? 'ghost' : ''" @click="activePanel = 'smtp'">
            {{ info.smtp.configured ? '配置' : '去配置' }}
          </button>
        </div>
      </article>

      <!-- 海报缓存 -->
      <article class="sys-card" :class="{ on: info.images.enabled }">
        <div class="sys-top">
          <span class="sys-ico" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="9" cy="10" r="1.5" />
              <path d="m21 16-5-5-4 4-3-3-6 6" />
            </svg>
          </span>
          <span class="badge" :class="!info.images.enabled ? 'line' : imgPct >= 90 ? 'warn' : 'ok'">
            {{ info.images.enabled ? (info.images.webp ? '代理中 · WebP' : '代理中') : '已关闭' }}
          </span>
        </div>
        <h2>海报缓存</h2>
        <p class="sys-desc">
          {{ info.images.enabled ? '服务端拉取并缓存影片海报，解决资源站防盗链与失效问题。' : '当前配置为浏览器直连资源站海报地址。' }}
        </p>
        <div v-if="info.images.enabled" class="bar">
          <i :class="imgPct >= 90 ? 'warn' : 'ok'" :style="{ width: `${imgPct}%` }"></i>
        </div>
        <div class="sys-foot">
          <span class="faint mono">
            {{ info.images.enabled ? `${formatBytes(info.images.bytes)} · 已用 ${imgPct}%` : 'IMAGE_PROXY=false' }}
          </span>
          <button type="button" class="btn small ghost" @click="activePanel = 'images'">管理</button>
        </div>
      </article>
    </div>

    <SystemConfigSheet :kind="activePanel" :info="info" @close="activePanel = null" @changed="onChanged" @flash="flash" />
  </div>
</template>

<style scoped>
.sys-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
@media (max-width: 760px) {
  .sys-grid { grid-template-columns: 1fr; }
}
.sys-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 22px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease);
}
.sys-card:hover { border-color: var(--line-strong); }
.sys-card.on { border-color: rgb(var(--accent-rgb) / 0.24); }
.sys-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sys-ico {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--surface-2);
  color: var(--accent-text);
  display: grid;
  place-items: center;
}
.sys-card h2 { margin: 0; font-size: 16.5px; font-weight: 600; }
.sys-desc { margin: 0; font-size: 13px; color: var(--text-3); line-height: 1.55; }
.sys-foot {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
</style>
