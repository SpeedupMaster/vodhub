<script setup lang="ts">
import type { SmtpSecurity, SystemInfo } from '@vodhub/shared';
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../../api.ts';
import { formatBytes } from '../../lib/adminHelpers.ts';
import AdminSheet from './AdminSheet.vue';

export type SystemPanelKind = null | 'backup' | 'tmdb' | 'smtp' | 'images';

const props = defineProps<{
  kind: SystemPanelKind;
  info: SystemInfo | null;
}>();

const emit = defineEmits<{
  close: [];
  changed: [];
  flash: [msg: string];
}>();

const busy = ref<string | null>(null);
const formError = ref('');
const confirmKey = ref<string | null>(null);

// ---------- TMDB ----------
const tmdbForm = reactive({ key: '', apiBase: 'https://api.themoviedb.org/3', language: 'zh-CN' });
// ---------- SMTP ----------
const smtpForm = reactive({ host: '', port: 465, security: 'tls' as SmtpSecurity, user: '', pass: '', from: '' });
const testTo = ref('');

watch(
  () => [props.kind, props.info != null] as const,
  ([k]) => {
    formError.value = '';
    confirmKey.value = null;
    const info = props.info;
    if (!k || !info) return;
    if (k === 'tmdb') {
      Object.assign(tmdbForm, { key: '', apiBase: info.tmdb.apiBase, language: info.tmdb.language });
    } else if (k === 'smtp') {
      Object.assign(smtpForm, {
        host: info.smtp.host,
        port: info.smtp.port,
        security: info.smtp.security,
        user: info.smtp.user,
        pass: '',
        from: info.smtp.from,
      });
    }
  },
  { immediate: true },
);

const title = computed(() => {
  switch (props.kind) {
    case 'backup':
      return '数据库备份';
    case 'tmdb':
      return 'TMDB 元数据配置';
    case 'smtp':
      return '邮件服务（SMTP）配置';
    case 'images':
      return '海报缓存管理';
    default:
      return '';
  }
});

const subtitle = computed(() => {
  if (!props.info) return '';
  switch (props.kind) {
    case 'backup':
      return `${props.info.db === 'pglite' ? '内嵌 PGlite (.tar.gz)' : 'Postgres (pg_dump)'} · 每日 ${String(props.info.backups.hour).padStart(2, '0')}:00 自动备份，保留 ${props.info.backups.keep} 份`;
    case 'tmdb':
      return '配置后自动补全评分、简介、剧集播出日历与备用海报';
    case 'smtp':
      return '配置后成员可在推送设置中绑定邮箱接收追剧更新提醒';
    case 'images':
      return props.info.images.enabled
        ? '服务端拉取并缓存海报，失效时自动回退 TMDB'
        : 'IMAGE_PROXY=false：浏览器直连资源站';
    default:
      return '';
  }
});

const time = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function backupNow() {
  busy.value = 'backup';
  try {
    const f = await api.admin.backup();
    emit('flash', `已备份 ${f.name}（${formatBytes(f.size)}）`);
    emit('changed');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function deleteBackup(name: string) {
  busy.value = `del:${name}`;
  try {
    await api.admin.deleteBackup(name);
    confirmKey.value = null;
    emit('flash', `已删除备份 ${name}`);
    emit('changed');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function saveTmdb() {
  formError.value = '';
  busy.value = 'tmdb';
  try {
    await api.admin.saveTmdb({
      ...(tmdbForm.key.trim() ? { key: tmdbForm.key.trim() } : {}),
      apiBase: tmdbForm.apiBase.trim(),
      language: tmdbForm.language.trim(),
    });
    tmdbForm.key = '';
    emit('flash', 'TMDB 设置已保存');
    emit('changed');
    emit('close');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

async function clearTmdbKey() {
  busy.value = 'tmdb-clear';
  try {
    await api.admin.saveTmdb({ key: null });
    confirmKey.value = null;
    emit('flash', '已移除 TMDB 密钥');
    emit('changed');
    emit('close');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

function onSecurityChange() {
  const def: Record<SmtpSecurity, number> = { tls: 465, starttls: 587, none: 25 };
  if ([465, 587, 25].includes(Number(smtpForm.port))) smtpForm.port = def[smtpForm.security];
}

async function saveSmtp() {
  formError.value = '';
  busy.value = 'smtp';
  try {
    await api.admin.saveSmtp({
      host: smtpForm.host.trim(),
      port: Number(smtpForm.port),
      security: smtpForm.security,
      user: smtpForm.user.trim(),
      from: smtpForm.from.trim(),
      ...(smtpForm.pass ? { pass: smtpForm.pass } : {}),
    });
    smtpForm.pass = '';
    emit('flash', 'SMTP 设置已保存，可发送测试邮件确认');
    emit('changed');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

async function clearSmtp() {
  busy.value = 'smtp-clear';
  try {
    await api.admin.clearSmtp();
    confirmKey.value = null;
    emit('flash', '已移除 SMTP 设置');
    emit('changed');
    emit('close');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

async function sendTestMail() {
  if (!testTo.value.trim()) return;
  formError.value = '';
  busy.value = 'smtp-test';
  try {
    await api.admin.testSmtp(testTo.value.trim());
    emit('flash', `测试邮件已发送到 ${testTo.value.trim()}`);
    emit('changed');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

async function clearImages() {
  busy.value = 'img';
  try {
    const r = await api.admin.clearImageCache();
    confirmKey.value = null;
    emit('flash', `已清空 ${r.removed} 个海报缓存文件`);
    emit('changed');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <AdminSheet :open="kind !== null && !!info" :title="title" :subtitle="subtitle" :width="540" @close="emit('close')">
    <template v-if="info && kind === 'backup'">
      <p v-if="info.backups.note" class="warn-box small">{{ info.backups.note }}</p>
      <p class="faint mono small path">目录：{{ info.backups.dir }}</p>
      <ul class="file-list">
        <li v-for="f in info.backups.files" :key="f.name" class="file-item">
          <div class="file-main">
            <div class="file-grow">
              <span class="mono f-nm">{{ f.name }}</span>
              <span class="faint small">{{ time(f.createdAt) }} · {{ formatBytes(f.size) }}</span>
            </div>
            <div class="row">
              <a class="btn small ghost" :href="`/api/admin/backups/${encodeURIComponent(f.name)}`" download>下载</a>
              <button type="button" class="btn small ghost danger" @click="confirmKey = confirmKey === f.name ? null : f.name">删除</button>
            </div>
          </div>
          <div v-if="confirmKey === f.name" class="inline-confirm" role="alert">
            <span class="ic-text">确定删除备份 {{ f.name }}？删除后无法恢复。</span>
            <div class="ic-acts">
              <button type="button" class="btn small ghost" @click="confirmKey = null">取消</button>
              <button type="button" class="btn small danger" :disabled="busy === `del:${f.name}`" @click="deleteBackup(f.name)">确认删除</button>
            </div>
          </div>
        </li>
        <li v-if="!info.backups.files.length" class="faint small">还没有本地备份，点左下角立即创建一份。</li>
      </ul>
    </template>

    <template v-else-if="info && kind === 'tmdb'">
      <div v-if="info.tmdb.configured" class="stat-line">
        <span>已匹配 <b class="mono">{{ info.tmdb.counts.matched }}</b></span>
        <span>未找到 <b class="mono">{{ info.tmdb.counts.none }}</b></span>
        <span>待匹配 <b class="mono">{{ info.tmdb.counts.pending }}</b></span>
      </div>
      <p v-if="info.tmdb.lastError" class="error-box small">{{ info.tmdb.lastError }}</p>
      <form id="sys-tmdb-form" class="s-form" @submit.prevent="saveTmdb">
        <label class="field">
          {{ info.tmdb.configured ? '更换密钥（留空不变）' : 'API Key（v3）或读取令牌（v4）' }}
          <input v-model="tmdbForm.key" class="input mono" type="password" autocomplete="off" :required="!info.tmdb.configured" maxlength="400" />
        </label>
        <div class="two">
          <label class="field">API 地址<input v-model="tmdbForm.apiBase" class="input mono" required /></label>
          <label class="field">语言<input v-model="tmdbForm.language" class="input mono" required pattern="[a-z]{2}(-[A-Z]{2})?" /></label>
        </div>
        <p class="faint small">服务器直连受限时，API 地址可填写反向代理。免费密钥在 <a class="link" href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer">themoviedb.org</a> 申请。</p>
        <p v-if="formError" class="error-box" role="alert">{{ formError }}</p>
      </form>
      <div v-if="confirmKey === 'tmdb-clear'" class="inline-confirm" role="alert">
        <span class="ic-text">确定移除 TMDB 密钥？已有评分与简介会保留，但不再自动补全。</span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="confirmKey = null">取消</button>
          <button type="button" class="btn small danger" :disabled="busy === 'tmdb-clear'" @click="clearTmdbKey">确认移除</button>
        </div>
      </div>
    </template>

    <template v-else-if="info && kind === 'smtp'">
      <p v-if="info.smtp.lastError" class="error-box small">上次发信失败：{{ info.smtp.lastError }}</p>
      <form id="sys-smtp-form" class="s-form" @submit.prevent="saveSmtp">
        <div class="two">
          <label class="field">服务器<input v-model="smtpForm.host" class="input mono" required placeholder="smtp.example.com" autocomplete="off" spellcheck="false" /></label>
          <label class="field">端口<input v-model.number="smtpForm.port" class="input mono" type="number" min="1" max="65535" required /></label>
        </div>
        <label class="field">
          加密方式
          <select v-model="smtpForm.security" class="input" @change="onSecurityChange">
            <option value="tls">SSL/TLS（通常 465）</option>
            <option value="starttls">STARTTLS（通常 587）</option>
            <option value="none">不加密（仅内网中继）</option>
          </select>
        </label>
        <div class="half">
          <label class="field">用户名<input v-model="smtpForm.user" class="input mono" autocomplete="off" spellcheck="false" placeholder="完整邮箱地址" /></label>
          <label class="field">{{ info.smtp.hasPassword ? '密码 / 授权码（留空不变）' : '密码 / 授权码' }}<input v-model="smtpForm.pass" class="input mono" type="password" autocomplete="new-password" maxlength="500" /></label>
        </div>
        <label class="field">发件人<input v-model="smtpForm.from" class="input mono" required placeholder="VodHub <bot@example.com>" spellcheck="false" /></label>
        <p v-if="formError" class="error-box" role="alert">{{ formError }}</p>
      </form>
      <form v-if="info.smtp.configured" class="test-row" @submit.prevent="sendTestMail">
        <label class="sr-only" for="sys-smtp-to">测试收件邮箱</label>
        <input id="sys-smtp-to" v-model="testTo" class="input sm" type="email" required placeholder="输入测试收件邮箱" autocomplete="email" />
        <button type="submit" class="btn small" :disabled="busy === 'smtp-test' || !testTo.trim()">
          {{ busy === 'smtp-test' ? '发送中…' : '发测试邮件' }}
        </button>
      </form>
      <div v-if="confirmKey === 'smtp-clear'" class="inline-confirm" role="alert">
        <span class="ic-text">确定移除 SMTP 设置？用户的邮件提醒与邮箱找回密码将停止工作。</span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="confirmKey = null">取消</button>
          <button type="button" class="btn small danger" :disabled="busy === 'smtp-clear'" @click="clearSmtp">确认移除</button>
        </div>
      </div>
    </template>

    <template v-else-if="info && kind === 'images'">
      <template v-if="info.images.enabled">
        <div class="stat-line">
          <span>已缓存 <b class="mono">{{ info.images.files.toLocaleString() }}</b> 个文件</span>
          <span>占用 <b class="mono">{{ formatBytes(info.images.bytes) }}</b> / {{ info.images.maxMb >= 1024 ? `${info.images.maxMb / 1024} GB` : `${info.images.maxMb} MB` }}</span>
        </div>
        <div class="meter">
          <i :style="{ width: `${Math.min(100, (info.images.bytes / Math.max(1, info.images.maxMb * 1024 * 1024)) * 100)}%` }"></i>
        </div>
        <p class="faint small">{{ info.images.webp ? '已启用 sharp：自动缩放并转为 WebP。' : '未安装 sharp：按原图缓存。' }}</p>
        <p class="faint mono small path">目录：{{ info.images.dir }}</p>
        <div v-if="confirmKey === 'img-clear'" class="inline-confirm warn" role="alert">
          <span class="ic-text">确定清空全部 {{ info.images.files.toLocaleString() }} 个海报缓存文件？后续访问将重新拉取。</span>
          <div class="ic-acts">
            <button type="button" class="btn small ghost" @click="confirmKey = null">取消</button>
            <button type="button" class="btn small danger" :disabled="busy === 'img'" @click="clearImages">确认清空</button>
          </div>
        </div>
      </template>
      <p v-else class="faint small">当前服务器配置了 IMAGE_PROXY=false，浏览器直接从资源站加载海报。</p>
    </template>

    <template v-if="info" #footer>
      <template v-if="kind === 'backup'">
        <button type="button" class="btn small primary" :disabled="!info.backups.available || busy === 'backup'" @click="backupNow">
          {{ busy === 'backup' ? '备份中…' : '立即备份' }}
        </button>
        <button type="button" class="btn small ghost" @click="emit('close')">关闭</button>
      </template>
      <template v-else-if="kind === 'tmdb'">
        <button v-if="info.tmdb.configured" type="button" class="btn small ghost danger" @click="confirmKey = 'tmdb-clear'">移除密钥</button>
        <span v-else></span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="emit('close')">取消</button>
          <button type="submit" form="sys-tmdb-form" class="btn small primary" :disabled="busy === 'tmdb'">{{ busy === 'tmdb' ? '验证中…' : '保存' }}</button>
        </div>
      </template>
      <template v-else-if="kind === 'smtp'">
        <button v-if="info.smtp.configured" type="button" class="btn small ghost danger" @click="confirmKey = 'smtp-clear'">移除设置</button>
        <span v-else></span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="emit('close')">取消</button>
          <button type="submit" form="sys-smtp-form" class="btn small primary" :disabled="busy === 'smtp'">{{ busy === 'smtp' ? '保存中…' : '保存' }}</button>
        </div>
      </template>
      <template v-else-if="kind === 'images'">
        <button v-if="info.images.enabled" type="button" class="btn small ghost danger" :disabled="!info.images.files || busy === 'img'" @click="confirmKey = 'img-clear'">
          清空缓存
        </button>
        <span v-else></span>
        <button type="button" class="btn small ghost" @click="emit('close')">关闭</button>
      </template>
    </template>
  </AdminSheet>
</template>

<style scoped>
.small { font-size: 13px; margin: 0; }
.path { word-break: break-all; }
.s-form { display: grid; gap: 12px; }
.two { display: grid; grid-template-columns: 1fr 120px; gap: 12px; }
.half { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 520px) {
  .half, .two { grid-template-columns: 1fr; }
}
.stat-line { display: flex; flex-wrap: wrap; gap: 8px 20px; font-size: 13.5px; color: var(--text-2); }
.stat-line b { color: var(--text); }
.meter { height: 7px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
.meter i { display: block; height: 100%; background: var(--accent); border-radius: 999px; }

.file-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.file-item {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.file-main { display: flex; align-items: center; gap: 10px; }
.file-grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.f-nm { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.test-row {
  display: flex;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--line-soft);
}
.test-row .input { flex: 1; min-width: 0; }
</style>
