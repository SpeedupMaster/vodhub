<script setup lang="ts">
import type { AdminTask, OffsiteInfo, OffsiteKind, SmtpInfo, SmtpSecurity, SystemInfo } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';
import { ago } from '../../lib/time.ts';

const info = ref<SystemInfo | null>(null);
const error = ref('');
const toast = ref('');
const busy = ref<string | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;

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

onMounted(async () => {
  await refresh();
  if (info.value) {
    Object.assign(tmdbForm, { apiBase: info.value.tmdb.apiBase, language: info.value.tmdb.language });
    fillSmtp(info.value.smtp);
    fillOffsite(info.value.offsite);
  }
  pollTimer = setInterval(() => {
    if (info.value?.tasks.some((t) => t.running) || info.value?.offsite.uploading || info.value?.offsite.rekeying) void refresh();
  }, 3000);
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onResize);
  onResize();
  spy();
});
onBeforeUnmount(() => {
  clearTimeout(toastTimer);
  clearInterval(pollTimer);
  removeEventListener('scroll', onScroll);
  removeEventListener('resize', onResize);
  cancelAnimationFrame(raf);
});

async function act(key: string, fn: () => Promise<string>) {
  busy.value = key;
  try {
    flash(await fn());
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

const size = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------- 备份 ----------
const backupNow = () =>
  act('backup', async () => {
    const f = await api.admin.backup();
    return `已备份 ${f.name}（${size(f.size)}）`;
  });
async function removeBackup(name: string) {
  if (!confirm(`删除备份 ${name}？删除后无法恢复。`)) return;
  await act(`del:${name}`, async () => {
    await api.admin.deleteBackup(name);
    return '备份已删除';
  });
}

// ---------- 异地备份 ----------
const osForm = reactive({
  kind: 'none' as OffsiteKind,
  keep: 14,
  endpoint: '',
  region: 'us-east-1',
  bucket: '',
  prefix: 'vodhub/',
  accessKey: '',
  secretKey: '',
  pathStyle: false,
  url: '',
  user: '',
  password: '',
  encrypt: false,
  passphrase: '',
  passphrase2: '',
});
const osError = ref('');
function fillOffsite(o: OffsiteInfo) {
  Object.assign(osForm, {
    kind: o.kind,
    keep: o.keep,
    ...o.s3,
    url: o.webdav.url,
    user: o.webdav.user,
    secretKey: '',
    password: '',
    encrypt: o.encrypt,
    passphrase: '',
    passphrase2: '',
  });
}
async function saveOffsite() {
  osError.value = '';
  const f = osForm;
  if (f.passphrase !== f.passphrase2) {
    osError.value = '两次输入的加密口令不一样';
    return;
  }
  if (
    f.passphrase &&
    info.value?.offsite.hasPassphrase &&
    !confirm('换了口令后，之前上传的加密备份仍然只能用旧口令解密；保存后可以点“用新口令重新加密”把它们都换成新口令。确定更换？')
  )
    return;
  busy.value = 'offsite';
  try {
    const o = await api.admin.saveOffsite({
      kind: f.kind,
      keep: Number(f.keep),
      s3: {
        endpoint: f.endpoint,
        region: f.region,
        bucket: f.bucket,
        prefix: f.prefix,
        accessKey: f.accessKey,
        pathStyle: f.pathStyle,
        ...(f.secretKey ? { secretKey: f.secretKey } : {}),
      },
      webdav: { url: f.url, user: f.user, ...(f.password ? { password: f.password } : {}) },
      encrypt: f.encrypt,
      ...(f.passphrase ? { passphrase: f.passphrase } : {}),
    });
    fillOffsite(o);
    flash(o.kind === 'none' ? '已关闭异地备份' : '已保存，可以点“测试连接”确认');
    await refresh();
  } catch (e) {
    osError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}
const testOffsite = () =>
  act('offsite-test', async () => {
    const r = await api.admin.testOffsite();
    return `连接正常：可以上传、列出和删除文件，远端现有 ${r.files} 份备份`;
  });
const uploadOffsite = () =>
  act('offsite-up', async () => {
    await api.admin.uploadOffsite();
    return '开始上传最新的本地备份，完成后这里会更新';
  });
const rekeyOffsite = () =>
  act('offsite-rekey', async () => {
    await api.admin.rekeyOffsite();
    return '开始重新加密远端的备份：逐个下载、换成当前口令再传回去，完成后这里会更新';
  });

// ---------- TMDB ----------
const tmdbForm = reactive({ key: '', apiBase: 'https://api.themoviedb.org/3', language: 'zh-CN' });
const tmdbError = ref('');
async function saveTmdb() {
  tmdbError.value = '';
  busy.value = 'tmdb';
  try {
    await api.admin.saveTmdb({ ...(tmdbForm.key.trim() ? { key: tmdbForm.key.trim() } : {}), apiBase: tmdbForm.apiBase.trim(), language: tmdbForm.language.trim() });
    tmdbForm.key = '';
    flash('TMDB 设置已保存');
    await refresh();
  } catch (e) {
    tmdbError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}
async function clearTmdbKey() {
  if (!confirm('移除 TMDB 密钥？已经补全的评分、简介会保留，但不再更新。')) return;
  await act('tmdb-clear', async () => {
    await api.admin.saveTmdb({ key: null });
    return '已移除 TMDB 密钥';
  });
}

// ---------- 邮件（SMTP） ----------
const smtpForm = reactive({ host: '', port: 465, security: 'tls' as SmtpSecurity, user: '', pass: '', from: '' });
const smtpError = ref('');
const testTo = ref('');
function fillSmtp(s: SmtpInfo) {
  Object.assign(smtpForm, { host: s.host, port: s.port, security: s.security, user: s.user, pass: '', from: s.from });
}
/** 常用端口对应的加密方式 */
function onSecurity() {
  const def: Record<SmtpSecurity, number> = { tls: 465, starttls: 587, none: 25 };
  if ([465, 587, 25].includes(Number(smtpForm.port))) smtpForm.port = def[smtpForm.security];
}
async function saveSmtp() {
  smtpError.value = '';
  busy.value = 'smtp';
  try {
    const r = await api.admin.saveSmtp({
      host: smtpForm.host.trim(),
      port: Number(smtpForm.port),
      security: smtpForm.security,
      user: smtpForm.user.trim(),
      from: smtpForm.from.trim(),
      ...(smtpForm.pass ? { pass: smtpForm.pass } : {}),
    });
    fillSmtp(r);
    flash('SMTP 设置已保存，可以发一封测试邮件试试');
    await refresh();
  } catch (e) {
    smtpError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}
async function clearSmtp() {
  if (!confirm('移除 SMTP 设置？用户的邮件提醒会停止发送。')) return;
  await act('smtp-clear', async () => {
    fillSmtp(await api.admin.clearSmtp());
    return '已移除 SMTP 设置';
  });
}
const testSmtp = () =>
  act('smtp-test', async () => {
    await api.admin.testSmtp(testTo.value.trim());
    return `测试邮件已发送到 ${testTo.value.trim()}`;
  });

// ---------- 图片缓存 ----------
async function clearImages() {
  if (!confirm('清空海报缓存？之后的访问会重新从资源站拉取。')) return;
  await act('img', async () => `已删除 ${(await api.admin.clearImageCache()).removed} 个缓存文件`);
}

// ---------- 分组导航 ----------
type Tone = 'ok' | 'bad' | 'off';
interface NavItem { id: string; label: string; status: string; tone: Tone }
const nav = (id: string, label: string, status: string, tone: Tone): NavItem => ({ id, label, status, tone });

/** 左侧导航：每组一眼能看到状态，出错的标红 */
const sections = computed<NavItem[]>(() => {
  const i = info.value;
  if (!i) return [];
  const failed = i.tasks.filter((t) => t.lastError).length;
  const running = i.tasks.filter((t) => t.running).length;
  const svc = (configured: boolean, err: string | null | undefined): [string, Tone] =>
    err ? ['出错', 'bad'] : configured ? ['已配置', 'ok'] : ['未配置', 'off'];
  return [
    i.backups.available
      ? nav('sec-backup', '数据库备份', `${i.backups.files.length} 份`, i.backups.files.length ? 'ok' : 'off')
      : nav('sec-backup', '数据库备份', '不可用', 'bad'),
    i.offsite.kind === 'none'
      ? nav('sec-offsite', '异地备份', '未启用', 'off')
      : nav('sec-offsite', '异地备份', i.offsite.lastError ? '上传失败' : i.offsite.kind === 's3' ? 'S3' : 'WebDAV', i.offsite.lastError ? 'bad' : 'ok'),
    nav('sec-tmdb', 'TMDB 元数据', ...svc(i.tmdb.configured, i.tmdb.lastError)),
    nav('sec-smtp', '邮件服务', ...svc(i.smtp.configured, i.smtp.lastError)),
    nav('sec-images', '海报缓存', i.images.enabled ? '代理中' : '已关闭', i.images.enabled ? 'ok' : 'off'),
    failed
      ? nav('sec-tasks', '后台任务', `${failed} 个失败`, 'bad')
      : nav('sec-tasks', '后台任务', running ? `${running} 个运行中` : `${i.tasks.length} 个`, running ? 'ok' : 'off'),
  ];
});

/** 吸顶站点顶栏的下沿；窄屏顶栏会折成好几行，不能写死 60px */
function headerBottom() {
  const h = document.querySelector('header.header');
  return h && getComputedStyle(h).position === 'sticky' ? h.getBoundingClientRect().bottom : 0;
}

/** 导航吸顶的位置跟着顶栏高度走（中等宽度时顶栏会折成两行） */
const navTop = ref(76);
const onResize = () => {
  navTop.value = Math.round(headerBottom()) + 16;
};

/** 滚动时高亮当前分组：最后一个顶部越过顶栏下沿的分组 */
const active = ref('sec-backup');
let raf = 0;
let lockUntil = 0;
function spy() {
  const list = sections.value;
  if (!list.length || Date.now() < lockUntil) return;
  // 滚到底时后面几组到不了顶部，直接算最后一组
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) {
    active.value = list[list.length - 1]!.id;
    return;
  }
  let cur = list[0]!.id;
  const line = headerBottom() + 60;
  for (const s of list) {
    const el = document.getElementById(s.id);
    if (el && el.getBoundingClientRect().top <= line) cur = s.id;
  }
  active.value = cur;
}
// 窄屏导航横向滚动时，把当前分组的标签滚到看得见的位置（只动导航自己，不动页面）
const navEl = ref<HTMLElement | null>(null);
watch(active, async () => {
  await nextTick();
  const n = navEl.value;
  const el = n?.querySelector<HTMLElement>('.on');
  if (!n || !el || n.scrollWidth <= n.clientWidth) return;
  n.scrollTo({ left: el.offsetLeft - (n.clientWidth - el.offsetWidth) / 2, behavior: 'smooth' });
});
const onScroll = () => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(spy);
};
function go(id: string) {
  active.value = id;
  lockUntil = Date.now() + 800; // 平滑滚动途中不要被滚动高亮改回去
  const el = document.getElementById(id);
  if (!el) return;
  scrollTo({
    top: el.getBoundingClientRect().top + scrollY - headerBottom() - 16,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
}

// ---------- 任务 ----------
const runTask = (t: AdminTask) =>
  act(`task:${t.name}`, async () => {
    const r = await api.admin.runTask(t.name, t.name !== 'collect');
    return r.lastError ?? r.lastResult ?? `已开始${t.label}`;
  });
const every = (t: AdminTask) => (t.intervalMin >= 1440 ? `每 ${t.intervalMin / 1440} 天` : t.intervalMin >= 60 ? `每 ${t.intervalMin / 60} 小时` : `每 ${t.intervalMin} 分钟`);
</script>

<template>
  <div class="container page">
    <AdminNav />
    <div class="head">
      <div>
        <h1 class="title-serif">系统与备份</h1>
        <p class="faint">数据库备份、TMDB 元数据、海报缓存和后台任务。任务失败时会给打开了“系统告警”的管理员发站内信和推送。</p>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>
    <p v-if="!info && !error" class="empty">加载中…</p>

    <div v-if="info" class="settings">
      <!-- 设置页式：左侧分组导航（吸顶、带状态），右侧单列 -->
      <nav ref="navEl" class="snav" :style="{ '--nav-top': `${navTop}px` }" aria-label="系统设置分组">
        <a
          v-for="n in sections"
          :key="n.id"
          :href="`#${n.id}`"
          class="snav-item"
          :class="{ on: active === n.id }"
          :aria-current="active === n.id ? 'true' : undefined"
          @click.prevent="go(n.id)"
        >
          <span class="snav-label">{{ n.label }}</span>
          <span class="snav-st" :class="n.tone">{{ n.status }}</span>
        </a>
      </nav>

      <div class="scol">
        <!-- 备份 -->
        <section id="sec-backup" class="card pad" aria-labelledby="bk-title">
          <div class="sh">
            <h2 id="bk-title">数据库备份</h2>
            <button type="button" class="btn small primary" :disabled="!info.backups.available || busy === 'backup'" @click="backupNow">
              {{ busy === 'backup' ? '备份中…' : '立即备份' }}
            </button>
          </div>
          <p class="faint small">
            {{ info.db === 'pglite' ? '内嵌 PGlite：导出整个数据目录（.tar.gz，解压后就是数据目录）' : 'Postgres：pg_dump 自定义格式（用 pg_restore 恢复）' }}。
            每天 <span class="mono">{{ String(info.backups.hour).padStart(2, '0') }}:00</span> 后自动备份一次，保留最近
            <span class="mono">{{ info.backups.keep }}</span> 份。
          </p>
          <p class="faint small mono path">{{ info.backups.dir }}</p>
          <p v-if="info.backups.note" class="warn-box small">{{ info.backups.note }}</p>
          <ul class="files">
            <li v-for="f in info.backups.files" :key="f.name">
              <div class="fmain">
                <span class="mono">{{ f.name }}</span>
                <span class="faint small">{{ time(f.createdAt) }} · {{ size(f.size) }}</span>
              </div>
              <a class="btn small ghost" :href="`/api/admin/backups/${encodeURIComponent(f.name)}`" download>下载</a>
              <button type="button" class="btn small ghost danger" :disabled="busy === `del:${f.name}`" :aria-label="`删除 ${f.name}`" @click="removeBackup(f.name)">删除</button>
            </li>
            <li v-if="!info.backups.files.length" class="faint small">还没有备份</li>
          </ul>
        </section>

        <!-- 异地备份 -->
        <section id="sec-offsite" class="card pad" aria-labelledby="os-title">
          <div class="sh">
            <h2 id="os-title">异地备份</h2>
            <span class="badge" :class="info.offsite.kind !== 'none' && !info.offsite.lastError ? 'ok' : ''">
              {{ info.offsite.kind === 's3' ? 'S3' : info.offsite.kind === 'webdav' ? 'WebDAV' : '未启用' }}
            </span>
          </div>
          <p class="faint small">
            每天的本地备份完成后，自动上传一份到 S3 兼容存储（AWS S3、Cloudflare R2、MinIO、Backblaze B2 等）或 WebDAV（Nextcloud、坚果云等），服务器硬盘坏了也能恢复。
          </p>
          <div v-if="info.offsite.kind !== 'none'" class="stats" role="status">
            <span v-if="info.offsite.uploading">上传中…</span>
            <span v-else-if="info.offsite.lastUploadAt">上次上传 <strong>{{ ago(info.offsite.lastUploadAt) }}</strong></span>
            <span v-else class="faint">还没有上传过</span>
            <span v-if="info.offsite.lastFile" class="mono">{{ info.offsite.lastFile }}</span>
            <span v-if="info.offsite.remoteCount !== null">远端 <strong class="mono">{{ info.offsite.remoteCount }}</strong> 份</span>
            <span v-if="info.offsite.encrypt">已加密</span>
          </div>
          <p v-if="info.offsite.lastError" class="error-box small">上次上传失败：{{ info.offsite.lastError }}</p>
          <div v-if="info.offsite.kind !== 'none' && info.offsite.encrypt && (info.offsite.staleCount || info.offsite.rekeying)" class="warn-box small rekey" role="status">
            <span v-if="info.offsite.rekeying">正在用当前口令重新加密远端的备份…</span>
            <span v-else>
              远端有 <strong class="mono">{{ info.offsite.staleCount }}</strong> 份备份不是用当前口令加密的（旧口令、没加密或还没确认过）。恢复时得分别记着各自的口令。
            </span>
            <button type="button" class="btn small" :disabled="busy === 'offsite-rekey' || info.offsite.rekeying || info.offsite.uploading" @click="rekeyOffsite">
              {{ info.offsite.rekeying ? '重新加密中…' : '用当前口令重新加密' }}
            </button>
          </div>
          <p v-if="info.offsite.lastRekey && !info.offsite.rekeying" class="small" :class="info.offsite.lastRekey.ok ? 'faint' : 'error-box'">
            上次重新加密（{{ ago(info.offsite.lastRekey.at) }}）：{{ info.offsite.lastRekey.message }}
          </p>
          <p v-if="!info.backups.available" class="warn-box small">本地备份不可用，异地备份也不会运行。</p>
          <form class="form" @submit.prevent="saveOffsite">
            <div class="two">
              <label class="field">
                存储类型
                <select v-model="osForm.kind" class="input">
                  <option value="none">不启用</option>
                  <option value="s3">S3 兼容存储</option>
                  <option value="webdav">WebDAV</option>
                </select>
              </label>
              <label class="field">
                远端保留
                <input v-model.number="osForm.keep" class="input mono" type="number" min="1" max="100" required :disabled="osForm.kind === 'none'" />
              </label>
            </div>
            <template v-if="osForm.kind === 's3'">
              <label class="field">
                服务地址（Endpoint）
                <input v-model="osForm.endpoint" class="input mono" required placeholder="https://s3.us-east-1.amazonaws.com" spellcheck="false" autocomplete="off" />
              </label>
              <div class="half">
                <label class="field">
                  存储桶
                  <input v-model="osForm.bucket" class="input mono" required spellcheck="false" autocomplete="off" />
                </label>
                <label class="field">
                  区域
                  <input v-model="osForm.region" class="input mono" placeholder="us-east-1（R2 填 auto）" spellcheck="false" autocomplete="off" />
                </label>
              </div>
              <label class="field">
                路径前缀
                <input v-model="osForm.prefix" class="input mono" placeholder="vodhub/" spellcheck="false" autocomplete="off" />
              </label>
              <div class="half">
                <label class="field">
                  Access Key
                  <input v-model="osForm.accessKey" class="input mono" required spellcheck="false" autocomplete="off" />
                </label>
                <label class="field">
                  {{ info.offsite.s3.hasSecret ? 'Secret Key（留空不变）' : 'Secret Key' }}
                  <input v-model="osForm.secretKey" class="input mono" type="password" autocomplete="new-password" :required="!info.offsite.s3.hasSecret" maxlength="500" />
                </label>
              </div>
              <label class="check">
                <input v-model="osForm.pathStyle" type="checkbox" />
                路径风格地址（MinIO 等自建服务通常要勾选）
              </label>
            </template>
            <template v-else-if="osForm.kind === 'webdav'">
              <label class="field">
                目录地址
                <input v-model="osForm.url" class="input mono" required placeholder="https://dav.example.com/remote.php/dav/files/me/vodhub/" spellcheck="false" autocomplete="off" />
              </label>
              <div class="half">
                <label class="field">
                  用户名
                  <input v-model="osForm.user" class="input mono" spellcheck="false" autocomplete="off" />
                </label>
                <label class="field">
                  {{ info.offsite.webdav.hasPassword ? '密码 / 应用密码（留空不变）' : '密码 / 应用密码' }}
                  <input v-model="osForm.password" class="input mono" type="password" autocomplete="new-password" maxlength="500" />
                </label>
              </div>
            </template>
            <fieldset v-if="osForm.kind !== 'none'" class="enc">
              <legend class="sr-only">加密</legend>
              <label class="check">
                <input v-model="osForm.encrypt" type="checkbox" />
                上传前加密（AES-256-GCM，文件名加 <span class="mono">.enc</span>）
              </label>
              <template v-if="osForm.encrypt">
                <div class="half">
                  <label class="field">
                    {{ info.offsite.hasPassphrase ? '加密口令（留空不变）' : '加密口令' }}
                    <input
                      v-model="osForm.passphrase"
                      class="input mono"
                      type="password"
                      autocomplete="new-password"
                      minlength="12"
                      maxlength="200"
                      :required="!info.offsite.hasPassphrase"
                    />
                  </label>
                  <label class="field">
                    再输一次
                    <input v-model="osForm.passphrase2" class="input mono" type="password" autocomplete="new-password" maxlength="200" :required="!!osForm.passphrase" />
                  </label>
                </div>
                <p class="warn-box small">
                  至少 12 个字符。请把口令另外记在密码管理器里：服务器整个丢了的时候，只有它能解开备份，VodHub 也找不回来。
                </p>
              </template>
            </fieldset>
            <p class="faint hint">密钥加密后保存在数据库里，用 COOKIE_SECRET 派生的密钥；换了 COOKIE_SECRET 需要重新填写。建议给 VodHub 单独开一个只能访问这个桶 / 目录的账号。</p>
            <p v-if="osError" class="error-box" role="alert">{{ osError }}</p>
            <div class="row end">
              <button v-if="info.offsite.kind !== 'none'" type="button" class="btn small ghost" :disabled="busy === 'offsite-test'" @click="testOffsite">
                {{ busy === 'offsite-test' ? '测试中…' : '测试连接' }}
              </button>
              <button
                v-if="info.offsite.kind !== 'none'"
                type="button"
                class="btn small ghost"
                :disabled="busy === 'offsite-up' || info.offsite.uploading || !info.backups.files.length"
                @click="uploadOffsite"
              >
                {{ info.offsite.uploading ? '上传中…' : '立即上传' }}
              </button>
              <button type="submit" class="btn small primary" :disabled="busy === 'offsite'">{{ busy === 'offsite' ? '保存中…' : '保存' }}</button>
            </div>
          </form>
          <details class="guide">
            <summary>从异地备份恢复</summary>
            <ol class="small">
              <li>从存储桶 / 网盘下载最新的 <span class="mono">vodhub-日期-时间</span> 文件到服务器。</li>
              <li>
                加密的（<span class="mono">.enc</span>）先解密：<span class="mono">node dist/decrypt-backup.js 文件.enc</span>，输入加密口令（Docker 里用
                <span class="mono">docker compose exec app node dist/decrypt-backup.js /data/backups/文件.enc</span>）。
              </li>
              <li>停掉 VodHub（<span class="mono">docker compose stop</span> 或结束进程）。</li>
              <li>
                PGlite（<span class="mono">.tar.gz</span>）：把原来的 <span class="mono">data/pglite</span> 改名留底，解压备份得到新的
                <span class="mono">pglite</span> 目录放回原处。
              </li>
              <li>Postgres（<span class="mono">.dump</span>）：<span class="mono">pg_restore --clean --if-exists -d &lt;库&gt; 文件</span>。</li>
              <li>用原来的 <span class="mono">COOKIE_SECRET</span> 启动，否则加密保存的推送渠道和密钥要重新填写。</li>
            </ol>
          </details>
        </section>

        <!-- TMDB -->
        <section id="sec-tmdb" class="card pad" aria-labelledby="tmdb-title">
          <div class="sh">
            <h2 id="tmdb-title">TMDB 元数据</h2>
            <span class="badge" :class="info.tmdb.configured ? 'ok' : ''">{{ info.tmdb.configured ? '已配置' : '未配置' }}</span>
          </div>
          <p class="faint small">
            配置后后台每 30 分钟自动匹配影片，补全评分、简介、演员、背景图和剧集播出日期（更新日历用）。没有密钥时这些功能不启用。
            在 <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer">themoviedb.org</a> 免费申请，API Key（v3）或读取令牌（v4）都可以。
          </p>
          <div v-if="info.tmdb.configured" class="stats">
            <span>已匹配 <strong class="mono">{{ info.tmdb.counts.matched }}</strong></span>
            <span>未找到 <strong class="mono">{{ info.tmdb.counts.none }}</strong></span>
            <span>待匹配 <strong class="mono">{{ info.tmdb.counts.pending }}</strong></span>
          </div>
          <p v-if="info.tmdb.lastError" class="error-box small">{{ info.tmdb.lastError }}</p>
          <form class="form" @submit.prevent="saveTmdb">
            <label class="field">
              {{ info.tmdb.configured ? '更换密钥（留空不变）' : 'API Key / 读取令牌' }}
              <input v-model="tmdbForm.key" class="input mono" type="password" autocomplete="off" :required="!info.tmdb.configured" maxlength="400" />
            </label>
            <div class="two">
              <label class="field">
                API 地址
                <input v-model="tmdbForm.apiBase" class="input mono" required />
              </label>
              <label class="field">
                语言
                <input v-model="tmdbForm.language" class="input mono" required pattern="[a-z]{2}(-[A-Z]{2})?" />
              </label>
            </div>
            <p class="faint hint">服务器访问不了 TMDB 时，API 地址可以填自己的反向代理。</p>
            <p v-if="tmdbError" class="error-box" role="alert">{{ tmdbError }}</p>
            <div class="row end">
              <button v-if="info.tmdb.configured" type="button" class="btn small ghost danger" :disabled="busy === 'tmdb-clear'" @click="clearTmdbKey">移除密钥</button>
              <button type="submit" class="btn small primary" :disabled="busy === 'tmdb'">{{ busy === 'tmdb' ? '验证中…' : '保存' }}</button>
            </div>
          </form>
        </section>

        <!-- 邮件 -->
        <section id="sec-smtp" class="card pad" aria-labelledby="smtp-title">
          <div class="sh">
            <h2 id="smtp-title">邮件服务（SMTP）</h2>
            <span class="badge" :class="info.smtp.configured ? 'ok' : ''">{{ info.smtp.configured ? '已配置' : '未配置' }}</span>
          </div>
          <p class="faint small">配置后，用户可以在“推送设置”里添加邮箱接收追剧提醒。QQ 邮箱、163、Gmail 等需要在邮箱设置里开启 SMTP 并使用授权码作为密码。</p>
          <p v-if="info.smtp.lastError" class="error-box small">上次发送失败：{{ info.smtp.lastError }}</p>
          <form class="form" @submit.prevent="saveSmtp">
            <div class="two">
              <label class="field">
                服务器
                <input v-model="smtpForm.host" class="input mono" required placeholder="smtp.example.com" autocomplete="off" spellcheck="false" />
              </label>
              <label class="field">
                端口
                <input v-model.number="smtpForm.port" class="input mono" type="number" min="1" max="65535" required />
              </label>
            </div>
            <label class="field">
              加密方式
              <select v-model="smtpForm.security" class="input" @change="onSecurity">
                <option value="tls">SSL/TLS（通常是 465 端口）</option>
                <option value="starttls">STARTTLS（通常是 587 端口）</option>
                <option value="none">不加密（只用于内网中继）</option>
              </select>
            </label>
            <div class="half">
              <label class="field">
                用户名
                <input v-model="smtpForm.user" class="input mono" autocomplete="off" spellcheck="false" placeholder="通常是完整邮箱地址" />
              </label>
              <label class="field">
                {{ info.smtp.hasPassword ? '密码 / 授权码（留空不变）' : '密码 / 授权码' }}
                <input v-model="smtpForm.pass" class="input mono" type="password" autocomplete="new-password" maxlength="500" />
              </label>
            </div>
            <label class="field">
              发件人
              <input v-model="smtpForm.from" class="input mono" required placeholder="VodHub &lt;bot@example.com&gt;" spellcheck="false" />
            </label>
            <p class="faint hint">多数邮箱要求发件人和登录用户名是同一个地址。</p>
            <p v-if="smtpError" class="error-box" role="alert">{{ smtpError }}</p>
            <div class="row end">
              <button v-if="info.smtp.configured" type="button" class="btn small ghost danger" :disabled="busy === 'smtp-clear'" @click="clearSmtp">移除</button>
              <button type="submit" class="btn small primary" :disabled="busy === 'smtp'">{{ busy === 'smtp' ? '保存中…' : '保存' }}</button>
            </div>
          </form>
          <form v-if="info.smtp.configured" class="test-row" @submit.prevent="testSmtp">
            <label class="sr-only" for="smtp-to">测试收件地址</label>
            <input id="smtp-to" v-model="testTo" class="input" type="email" required placeholder="收件地址" autocomplete="email" />
            <button type="submit" class="btn small" :disabled="busy === 'smtp-test' || !testTo.trim()">{{ busy === 'smtp-test' ? '发送中…' : '发送测试邮件' }}</button>
          </form>
        </section>

        <!-- 图片缓存 -->
        <section id="sec-images" class="card pad" aria-labelledby="img-title">
          <div class="sh">
            <h2 id="img-title">海报缓存</h2>
            <span class="badge" :class="info.images.enabled ? 'ok' : ''">{{ info.images.enabled ? '代理中' : '已关闭' }}</span>
          </div>
          <template v-if="info.images.enabled">
            <p class="faint small">
              海报和背景图由服务器拉取后缓存，解决防盗链和失效问题；原图失效时自动改用 TMDB 海报。
              {{ info.images.webp ? '已安装 sharp，按尺寸缩放并转成 WebP。' : '未安装 sharp，按原图缓存（安装后可缩放并转 WebP，体积更小）。' }}
            </p>
            <div class="stats">
              <span>文件 <strong class="mono">{{ info.images.files.toLocaleString() }}</strong></span>
              <span>占用 <strong class="mono">{{ size(info.images.bytes) }}</strong> / {{ info.images.maxMb >= 1024 ? `${info.images.maxMb / 1024} GB` : `${info.images.maxMb} MB` }}</span>
            </div>
            <div class="meter" role="img" :aria-label="`缓存占用 ${Math.round((info.images.bytes / (info.images.maxMb * 1024 * 1024)) * 100)}%`">
              <i :style="{ width: `${Math.min(100, (info.images.bytes / (info.images.maxMb * 1024 * 1024)) * 100)}%` }" />
            </div>
            <p class="faint small mono path">{{ info.images.dir }}</p>
            <div class="row end">
              <button type="button" class="btn small ghost" :disabled="busy === 'img' || !info.images.files" @click="clearImages">清空缓存</button>
            </div>
          </template>
          <p v-else class="faint small">IMAGE_PROXY=false：浏览器直接加载资源站的海报地址。</p>
        </section>

        <!-- 任务 -->
        <section id="sec-tasks" class="card pad" aria-labelledby="task-title">
          <div class="sh">
            <h2 id="task-title">后台任务</h2>
            <span class="faint small">{{ info.tasks.length }} 个定时任务</span>
          </div>
          <div class="tasks" role="table" aria-labelledby="task-title">
            <div class="trow thead" role="row">
              <span role="columnheader">任务</span>
              <span role="columnheader">频率 · 上次</span>
              <span role="columnheader">结果</span>
              <span role="columnheader"><span class="sr-only">操作</span></span>
            </div>
            <div v-for="t in info.tasks" :key="t.name" class="trow" role="row">
              <span class="tname" role="cell">
                <i class="dot" :class="t.running ? 'run' : t.lastError ? 'bad' : t.lastRunAt ? 'ok' : ''" aria-hidden="true"></i>
                <strong>{{ t.label }}</strong>
              </span>
              <span class="tmeta faint" role="cell">{{ every(t) }} · {{ t.running ? '运行中…' : t.lastRunAt ? ago(t.lastRunAt) : '从未运行' }}</span>
              <span class="tres" role="cell" :class="t.lastError ? 'bad' : 'muted'">{{ t.lastError ? `失败：${t.lastError}` : (t.lastResult ?? '—') }}</span>
              <span class="tact" role="cell">
                <button type="button" class="btn small ghost" :disabled="t.running || busy === `task:${t.name}`" :aria-label="`运行${t.label}`" @click="runTask(t)">
                  {{ t.running || busy === `task:${t.name}` ? '运行中…' : '运行' }}
                </button>
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.head h1 { margin: 0 0 6px; }
.head p { margin: 0; font-size: 14px; max-width: 720px; }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 60; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); }
/* 设置页式布局：左侧吸顶导航，右侧单列卡片 */
.settings { display: grid; grid-template-columns: 200px minmax(0, 860px); gap: 28px; align-items: start; }
.snav { position: sticky; top: var(--nav-top, 76px); display: grid; gap: 2px; }
.snav-item { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px; border-radius: 8px; color: var(--text-2); font-size: 14px; }
.snav-item:hover { background: var(--surface); color: var(--text); }
.snav-item.on { background: var(--surface-2); color: var(--text); box-shadow: inset 2px 0 0 var(--accent); }
.snav-st { font-size: 12px; color: var(--text-3); white-space: nowrap; }
.snav-st.ok { color: var(--ok); }
.snav-st.bad { color: var(--bad); }
.scol { display: grid; gap: 20px; min-width: 0; }
@media (max-width: 860px) {
  .settings { grid-template-columns: 1fr; gap: 12px; }
  /* 窄屏导航变成一条可横滑的标签；站点顶栏这时已经很高，不再吸顶 */
  .snav { position: static; display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; }
  .snav-item { flex: none; min-height: 34px; border: 1px solid var(--line); border-radius: 999px; }
  .snav-item.on { box-shadow: none; border-color: var(--accent); }
}
.pad { padding: 18px; display: grid; gap: 12px; }
.sh { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.sh h2 { margin: 0; font-size: 17px; }
.small { font-size: 13px; }
.pad p { margin: 0; }
.pad a { color: var(--accent); }
.path { word-break: break-all; }
.files { list-style: none; margin: 0; padding: 0; display: grid; }
.files li { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.files li:last-child { border-bottom: 0; }
.fmain { display: grid; gap: 2px; flex: 1; min-width: 0; }
.tasks { display: grid; font-size: 13px; }
.trow { display: grid; grid-template-columns: 150px 170px minmax(0, 1fr) auto; gap: 4px 14px; align-items: center; padding: 7px 0; border-top: 1px solid var(--line); }
.thead { padding: 0 0 6px; border-top: 0; font-size: 12px; color: var(--text-3); }
.tname { display: flex; align-items: center; gap: 8px; font-size: 14px; min-width: 0; }
.tres { overflow-wrap: anywhere; }
.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--text-3); }
.dot.ok { background: var(--ok); }
.dot.bad { background: var(--bad); }
.dot.run { background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.3; } }
@media (max-width: 640px) {
  .thead { display: none; }
  .trow { grid-template-columns: minmax(0, 1fr) auto; }
  .tname { grid-column: 1; grid-row: 1; }
  .tmeta, .tres { grid-column: 1; padding-left: 15px; font-size: 12px; }
  .tact { grid-column: 2; grid-row: 1 / span 3; }
}
.fmain .mono { overflow: hidden; text-overflow: ellipsis; }
.bad { color: var(--bad); }
.stats { display: flex; flex-wrap: wrap; gap: 6px 22px; font-size: 14px; }
.form { display: grid; gap: 12px; }
.field { display: grid; gap: 6px; font-size: 13px; color: var(--text-2); }
.two { display: grid; grid-template-columns: 1fr 120px; gap: 12px; }
.half { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.test-row { display: flex; gap: 8px; padding-top: 12px; border-top: 1px solid var(--line); }
.test-row .input { flex: 1; min-width: 0; min-height: 36px; }
@media (max-width: 520px) {
  .half { grid-template-columns: 1fr; }
}
.hint { font-size: 12px; }
.check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-2); }
.enc { border: 0; margin: 0; padding: 12px 0 0; border-top: 1px solid var(--line); display: grid; gap: 12px; }
.guide summary { cursor: pointer; font-size: 13px; color: var(--text-2); }
.guide ol { margin: 8px 0 0; padding-left: 20px; display: grid; gap: 4px; color: var(--text-2); }
.row.end { justify-content: flex-end; gap: 8px; }
.meter { height: 6px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
.meter i { display: block; height: 100%; background: var(--accent); }
.rekey {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: space-between;
}
</style>
