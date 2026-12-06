<script setup lang="ts">
import type { TwoFactorSetup, TwoFactorStatus } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ApiError, api } from '../../api.ts';
import { evalPasswordStrength } from '../../lib/accountSettings.ts';
import { loadMe } from '../../lib/session.ts';

export type SecuritySheetMode = 'password' | 'tfa' | null;

const props = defineProps<{
  mode: SecuritySheetMode;
  username: string;
  openMode: boolean;
  usingSitePassword: boolean;
  tfaStatus: TwoFactorStatus | null;
}>();

const emit = defineEmits<{
  close: [];
  passwordSaved: [message: string];
  tfaUpdated: [status: TwoFactorStatus | null];
  tfaNotice: [message: string];
}>();

// ---------------------------------------------------------------- 修改 / 设置密码
const pw = reactive({ current: '', next: '', next2: '' });
const pwBusy = ref(false);
const pwNote = ref<{ ok: boolean; text: string } | null>(null);

const needCurrent = computed(() => !props.openMode);
const pwMismatch = computed(() => !!pw.next2 && pw.next !== pw.next2);
const strength = computed(() => evalPasswordStrength(pw.next));
const canSubmitPw = computed(
  () => !pwBusy.value && pw.next.length >= 8 && pw.next === pw.next2 && (!needCurrent.value || !!pw.current),
);

async function submitPassword() {
  if (!canSubmitPw.value) return;
  pwBusy.value = true;
  pwNote.value = null;
  try {
    const wasOpen = props.openMode;
    await api.account.password(pw.current, pw.next);
    Object.assign(pw, { current: '', next: '', next2: '' });
    await loadMe(true);
    const msg = wasOpen
      ? '密码已设置：以后访问需要登录，现在可以在后台「用户」里添加其他成员了'
      : '密码已修改，其他设备已退出登录';
    emit('passwordSaved', msg);
    emit('close');
  } catch (e) {
    pwNote.value = { ok: false, text: e instanceof ApiError ? e.message : (e as Error).message };
  } finally {
    pwBusy.value = false;
  }
}

// ---------------------------------------------------------------- 两步验证（TOTP）
type TfaStep = 'overview' | 'password' | 'scan' | 'codes' | 'disable' | 'regen';
const tfaStep = ref<TfaStep>('overview');
const tfaPassword = ref('');
const tfaCode = ref('');
const tfaSetup = ref<TwoFactorSetup | null>(null);
const tfaQr = ref('');
const recoveryCodes = ref<string[]>([]);
const tfaBusy = ref(false);
const tfaNote = ref<{ ok: boolean; text: string } | null>(null);

function resetAll() {
  Object.assign(pw, { current: '', next: '', next2: '' });
  pwNote.value = null;
  tfaPassword.value = '';
  tfaCode.value = '';
  tfaSetup.value = null;
  tfaQr.value = '';
  recoveryCodes.value = [];
  tfaNote.value = null;
  tfaStep.value = props.tfaStatus?.enabled ? 'overview' : 'password';
}

watch(
  () => props.mode,
  (m) => {
    if (m) resetAll();
  },
);

async function runTfa(fn: () => Promise<void>) {
  tfaBusy.value = true;
  tfaNote.value = null;
  try {
    await fn();
  } catch (e) {
    tfaNote.value = { ok: false, text: e instanceof ApiError ? e.message : (e as Error).message };
  } finally {
    tfaBusy.value = false;
  }
}

async function refreshTfa() {
  const fresh = await api.account.twoFactor().catch(() => null);
  emit('tfaUpdated', fresh);
}

const beginTfa = () =>
  runTfa(async () => {
    tfaSetup.value = await api.account.twoFactorSetup(tfaPassword.value);
    tfaPassword.value = '';
    const { renderSVG } = await import('uqr');
    tfaQr.value = renderSVG(tfaSetup.value.uri, { ecc: 'M', border: 2 });
    tfaStep.value = 'scan';
  });

const confirmTfaCode = () =>
  runTfa(async () => {
    recoveryCodes.value = (await api.account.twoFactorEnable(tfaCode.value)).codes;
    tfaCode.value = '';
    tfaSetup.value = null;
    tfaQr.value = '';
    tfaStep.value = 'codes';
    await Promise.all([refreshTfa(), loadMe(true)]);
  });

const disableTfa = () =>
  runTfa(async () => {
    await api.account.twoFactorDisable(tfaPassword.value, tfaCode.value);
    tfaPassword.value = '';
    tfaCode.value = '';
    await Promise.all([refreshTfa(), loadMe(true)]);
    emit('tfaNotice', '已关闭两步验证');
    emit('close');
  });

const regenerateCodes = () =>
  runTfa(async () => {
    recoveryCodes.value = (await api.account.recoveryCodes(tfaCode.value)).codes;
    tfaCode.value = '';
    tfaStep.value = 'codes';
    await refreshTfa();
  });

const groupedSecret = computed(() => tfaSetup.value?.secret.replace(/(.{4})/g, '$1 ').trim() ?? '');
const codesText = computed(
  () => `VodHub 恢复码（${props.username}）\n每个只能用一次。\n\n${recoveryCodes.value.join('\n')}\n`,
);
const codesHref = computed(() => `data:text/plain;charset=utf-8,${encodeURIComponent(codesText.value)}`);
const codeSixValid = computed(() => /^\d{6}$/.test(tfaCode.value.replace(/\s/g, '')));

async function copyCodes() {
  try {
    await navigator.clipboard.writeText(codesText.value);
    tfaNote.value = { ok: true, text: '已复制全部恢复码' };
  } catch {
    tfaNote.value = { ok: false, text: '复制失败，请手动选中复制' };
  }
}

const sheetTitle = computed(() => {
  if (props.mode === 'password') return props.openMode ? '设置登录密码' : '修改登录密码';
  if (props.mode !== 'tfa') return '';
  if (tfaStep.value === 'codes') return '保存备用恢复码';
  if (tfaStep.value === 'disable') return '关闭两步验证';
  if (tfaStep.value === 'regen') return '重新生成恢复码';
  return props.tfaStatus?.enabled ? '管理两步验证' : '开启两步验证';
});

const sheetSubtitle = computed(() => {
  if (props.mode === 'password') {
    if (props.openMode) return '设置后访问站点需要登录，并可在后台「用户」手动添加其他成员。';
    if (props.usingSitePassword) return '设置自己的密码后，环境变量 SITE_PASSWORD 将不能再用于登录站长账号。';
    return '修改后，除这台设备外的其他登录会话都会立即退出。';
  }
  if (props.mode === 'tfa') {
    if (tfaStep.value === 'codes') return '这些恢复码只显示这一次，请妥善保存到密码管理器或本地文件。';
    return '登录时除密码外需输入验证器 App 里的 6 位动态数字，防止密码泄露后被盗登。';
  }
  return '';
});

function requestClose() {
  // 一次性恢复码界面防止误点遮罩关闭导致丢失
  if (props.mode === 'tfa' && tfaStep.value === 'codes') return;
  emit('close');
}

function finishCodes() {
  recoveryCodes.value = [];
  tfaStep.value = 'overview';
  emit('close');
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.mode) requestClose();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="mode" class="as-backdrop" @click.self="requestClose">
      <section class="as-card" role="dialog" aria-modal="true" :aria-label="sheetTitle">
        <div class="grabber" aria-hidden="true" />

        <div class="as-head">
          <div class="as-head-text">
            <h2 class="title-serif">{{ sheetTitle }}</h2>
            <p class="as-sub">{{ sheetSubtitle }}</p>
          </div>
          <button
            v-if="!(mode === 'tfa' && tfaStep === 'codes')"
            type="button"
            class="btn ghost small"
            aria-label="关闭安全弹窗"
            @click="emit('close')"
          >
            ✕
          </button>
        </div>

        <!-- 密码表单 -->
        <form v-if="mode === 'password'" class="as-form" @submit.prevent="submitPassword">
          <input type="text" class="sr-only" :value="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />

          <label v-if="needCurrent" class="field">
            {{ usingSitePassword ? '当前密码（SITE_PASSWORD）' : '当前密码' }}
            <input v-model="pw.current" class="input" type="password" autocomplete="current-password" required autofocus />
          </label>

          <label class="field">
            新密码
            <input
              v-model="pw.next"
              class="input"
              type="password"
              autocomplete="new-password"
              minlength="8"
              required
              aria-describedby="as-pw-strength"
            />
            <span class="meter" :class="`s${strength.n}`" aria-hidden="true"><i /><i /><i /><i /></span>
            <span id="as-pw-strength" class="hint">{{ strength.text }}</span>
          </label>

          <label class="field">
            再输一次新密码
            <input
              v-model="pw.next2"
              class="input"
              :class="{ invalid: pwMismatch }"
              type="password"
              autocomplete="new-password"
              required
              :aria-invalid="pwMismatch"
            />
            <span v-if="pwMismatch" class="hint bad">两次输入的新密码不一样</span>
          </label>

          <p v-if="pwNote" class="as-note" :class="pwNote.ok ? 'ok' : 'bad'" role="status">{{ pwNote.text }}</p>

          <div class="as-ops">
            <button type="button" class="btn ghost" :disabled="pwBusy" @click="emit('close')">取消</button>
            <button type="submit" class="btn primary" :disabled="!canSubmitPw">
              {{ pwBusy ? '提交中…' : openMode ? '设置密码' : '确认修改密码' }}
            </button>
          </div>
        </form>

        <!-- 两步验证：已开启概览 -->
        <div v-else-if="mode === 'tfa' && tfaStep === 'overview' && tfaStatus?.enabled" class="as-form">
          <div class="as-info-bar">
            <div>
              <b>两步验证已开启</b>
              <p class="as-info-sub">还剩 <strong class="mono">{{ tfaStatus.recoveryLeft }}</strong> 个一次性备用恢复码</p>
            </div>
            <span class="state-pill ok">保护中</span>
          </div>
          <div class="as-ops-split">
            <button type="button" class="btn" @click="(tfaNote = null, tfaCode = '', tfaStep = 'regen')">重新生成恢复码</button>
            <button type="button" class="btn danger" @click="(tfaNote = null, tfaPassword = '', tfaCode = '', tfaStep = 'disable')">关闭两步验证</button>
          </div>
        </div>

        <!-- 两步验证 1：先验证当前密码 -->
        <form v-else-if="mode === 'tfa' && tfaStep === 'password'" class="as-form" @submit.prevent="beginTfa">
          <input type="text" class="sr-only" :value="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
          <label class="field">
            先输入当前密码以生成绑定二维码
            <input v-model="tfaPassword" class="input" type="password" autocomplete="current-password" required autofocus />
          </label>
          <p v-if="tfaNote" class="as-note" :class="tfaNote.ok ? 'ok' : 'bad'" role="status">{{ tfaNote.text }}</p>
          <div class="as-ops">
            <button type="button" class="btn ghost" :disabled="tfaBusy" @click="emit('close')">取消</button>
            <button type="submit" class="btn primary" :disabled="tfaBusy || !tfaPassword">{{ tfaBusy ? '生成中…' : '下一步' }}</button>
          </div>
        </form>

        <!-- 两步验证 2：扫码 + 输入 6 位数字 -->
        <form v-else-if="mode === 'tfa' && tfaStep === 'scan' && tfaSetup" class="as-form" @submit.prevent="confirmTfaCode">
          <div class="qr-card">
            <!-- eslint-disable-next-line vue/no-v-html -- uqr 生成的 SVG，只含路径 -->
            <div class="qr" role="img" :aria-label="`两步验证二维码，密钥 ${groupedSecret}`" v-html="tfaQr" />
            <div class="qr-meta">
              <b>用验证器 App 扫描二维码</b>
              <p>支持 Google / Microsoft Authenticator、1Password 等标准 TOTP 验证器。</p>
              <details class="secret-fold">
                <summary>扫不了？手动输入密钥</summary>
                <p class="mono secret">{{ groupedSecret }}</p>
                <p class="faint xs">账户名填 {{ username }}，类型选「基于时间」。</p>
              </details>
            </div>
          </div>

          <label class="field">
            输入验证器 App 显示的 6 位数字
            <input
              v-model="tfaCode"
              class="input mono code-in"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="7"
              placeholder="000000"
              required
            />
          </label>

          <p v-if="tfaNote" class="as-note" :class="tfaNote.ok ? 'ok' : 'bad'" role="status">{{ tfaNote.text }}</p>

          <div class="as-ops">
            <button type="button" class="btn ghost" :disabled="tfaBusy" @click="emit('close')">取消</button>
            <button type="submit" class="btn primary" :disabled="tfaBusy || !codeSixValid">{{ tfaBusy ? '验证中…' : '确认开启' }}</button>
          </div>
        </form>

        <!-- 两步验证 3：展示 10 个恢复码 -->
        <div v-else-if="mode === 'tfa' && tfaStep === 'codes'" class="as-form">
          <p class="warn-box xs">
            手机丢失时，每个恢复码可代替验证码登录一次。<strong>这些恢复码只显示这一次</strong>，请保存后再关闭窗口。
          </p>
          <ol class="codes-grid mono">
            <li v-for="c in recoveryCodes" :key="c">{{ c }}</li>
          </ol>
          <p v-if="tfaNote" class="as-note" :class="tfaNote.ok ? 'ok' : 'bad'" role="status">{{ tfaNote.text }}</p>
          <div class="as-ops-wrap">
            <button type="button" class="btn" @click="copyCodes">复制全部</button>
            <a class="btn" :href="codesHref" :download="`vodhub-recovery-${username}.txt`">下载 .txt</a>
            <button type="button" class="btn primary grow-end" @click="finishCodes">我已保存</button>
          </div>
        </div>

        <!-- 重新生成恢复码 -->
        <form v-else-if="mode === 'tfa' && tfaStep === 'regen'" class="as-form" @submit.prevent="regenerateCodes">
          <p class="as-sub" style="margin: 0">生成新的 10 个恢复码后，旧的恢复码会立即作废。</p>
          <label class="field">
            验证器里的 6 位数字
            <input
              v-model="tfaCode"
              class="input mono code-in"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="7"
              placeholder="000000"
              required
              autofocus
            />
          </label>
          <p v-if="tfaNote" class="as-note" :class="tfaNote.ok ? 'ok' : 'bad'" role="status">{{ tfaNote.text }}</p>
          <div class="as-ops">
            <button type="button" class="btn ghost" :disabled="tfaBusy" @click="tfaStep = 'overview'">返回</button>
            <button type="submit" class="btn primary" :disabled="tfaBusy || !codeSixValid">{{ tfaBusy ? '生成中…' : '生成新恢复码' }}</button>
          </div>
        </form>

        <!-- 关闭两步验证 -->
        <form v-else-if="mode === 'tfa' && tfaStep === 'disable'" class="as-form" @submit.prevent="disableTfa">
          <p class="as-sub" style="margin: 0">关闭后登录只需要密码。请输入当前密码及验证码（或恢复码）确认。</p>
          <input type="text" class="sr-only" :value="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
          <label class="field">
            当前密码
            <input v-model="tfaPassword" class="input" type="password" autocomplete="current-password" required autofocus />
          </label>
          <label class="field">
            6 位验证码或恢复码
            <input v-model="tfaCode" class="input mono" autocomplete="one-time-code" maxlength="12" required />
          </label>
          <p v-if="tfaNote" class="as-note" :class="tfaNote.ok ? 'ok' : 'bad'" role="status">{{ tfaNote.text }}</p>
          <div class="as-ops">
            <button type="button" class="btn ghost" :disabled="tfaBusy" @click="tfaStep = 'overview'">返回</button>
            <button type="submit" class="btn danger" :disabled="tfaBusy || !tfaPassword || !tfaCode.trim()">
              {{ tfaBusy ? '处理中…' : '确认关闭两步验证' }}
            </button>
          </div>
        </form>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.as-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.as-card {
  width: 100%;
  max-width: 520px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  padding: 20px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 15px;
  max-height: 85vh;
  overflow-y: auto;
}
.grabber {
  display: none;
  width: 38px;
  height: 4px;
  border-radius: 99px;
  background: var(--line-strong);
  margin: 0 auto 2px;
}
.as-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.as-head-text { min-width: 0; }
.as-head h2 { margin: 0; font-size: 19px; line-height: 1.3; }
.as-sub { margin: 4px 0 0; font-size: 13px; color: var(--text-3); line-height: 1.5; }

.as-form { display: grid; gap: 13px; }
.input.invalid { border-color: var(--bad); }
.hint { font-size: 12px; color: var(--text-3); }
.hint.bad { color: var(--bad-text); }
.xs { font-size: 12.5px; }
.as-note { margin: 0; font-size: 13px; }
.ok { color: var(--ok-text); }
.bad { color: var(--bad-text); }

.meter { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.meter i { height: 4px; border-radius: 99px; background: var(--surface-3); transition: background-color var(--t-fast) var(--ease); }
.meter.s1 i:nth-child(-n + 1) { background: var(--bad); }
.meter.s2 i:nth-child(-n + 2) { background: var(--warn); }
.meter.s3 i:nth-child(-n + 3) { background: var(--accent); }
.meter.s4 i { background: var(--ok); }

.as-info-bar {
  padding: 13px 14px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid rgb(71 201 134 / 0.28);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.as-info-sub { margin: 3px 0 0; font-size: 12.5px; color: var(--text-3); }
.as-info-sub strong { color: var(--text); }
.state-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
}
.state-pill.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.3); color: var(--ok-text); }

.qr-card {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  padding: 13px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.qr {
  width: 152px;
  flex: none;
  aspect-ratio: 1;
  padding: 7px;
  border-radius: 10px;
  background: #fff;
  color: #000;
}
.qr :deep(svg) { width: 100%; height: 100%; display: block; }
.qr-meta { flex: 1; min-width: 0; display: grid; gap: 6px; font-size: 12.5px; color: var(--text-3); }
.qr-meta b { font-size: 14px; color: var(--text); }
.qr-meta p { margin: 0; line-height: 1.5; }
.secret-fold summary { cursor: pointer; color: var(--text-2); }
.secret { margin: 6px 0 3px; word-break: break-all; font-size: 13.5px; color: var(--accent-text); letter-spacing: 0.04em; }

.code-in { font-size: 17px; letter-spacing: 0.22em; }

.codes-grid {
  margin: 0;
  padding: 12px 14px 12px 32px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 28px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px dashed var(--line-strong);
  font-size: 14px;
}

.as-ops { display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px; }
.as-ops-split { display: flex; gap: 10px; flex-wrap: wrap; }
.as-ops-split .btn { flex: 1 1 160px; }
.as-ops-wrap { display: flex; gap: 8px; flex-wrap: wrap; }
.grow-end { margin-left: auto; }

@media (max-width: 640px) {
  .as-backdrop { display: flex; align-items: flex-end; padding: 0; }
  .as-card {
    max-width: none;
    border-radius: 20px 20px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
    padding: 10px 16px calc(20px + env(safe-area-inset-bottom, 0px));
    max-height: 88vh;
  }
  .grabber { display: block; }
  .qr-card { flex-direction: column; align-items: center; text-align: center; }
  .as-ops { flex-direction: column-reverse; }
  .as-ops .btn { width: 100%; }
}
</style>
