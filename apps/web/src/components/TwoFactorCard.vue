<script setup lang="ts">
import type { TwoFactorSetup, TwoFactorStatus } from '@vodhub/shared';
import { computed, onMounted, ref } from 'vue';
import { api, ApiError } from '../api.ts';
import { loadMe } from '../lib/session.ts';

/**
 * 两步验证（M10）：关闭 → 输入密码 → 扫码 / 输入密钥 → 输入 6 位数字确认 → 显示恢复码 → 开启。
 */
const props = defineProps<{ username: string }>();

const status = ref<TwoFactorStatus | null>(null);
type Step = 'idle' | 'password' | 'scan' | 'codes' | 'disable' | 'regen';
const step = ref<Step>('idle');
const password = ref('');
const code = ref('');
const setup = ref<TwoFactorSetup | null>(null);
const qr = ref('');
const codes = ref<string[]>([]);
const busy = ref(false);
const note = ref<{ ok: boolean; text: string } | null>(null);
/** 刚用恢复码登录时，登录页留下的剩余数量 */
const recoveryHint = ref<number | null>(null);

async function load() {
  status.value = await api.account.twoFactor().catch(() => null);
}
onMounted(() => {
  void load();
  const left = sessionStorage.getItem('vodhub:recoveryLeft');
  if (left != null) {
    recoveryHint.value = Number(left);
    sessionStorage.removeItem('vodhub:recoveryLeft');
  }
});

function reset(to: Step = 'idle') {
  step.value = to;
  password.value = '';
  code.value = '';
  note.value = null;
}

async function run(fn: () => Promise<void>) {
  busy.value = true;
  note.value = null;
  try {
    await fn();
  } catch (e) {
    note.value = { ok: false, text: e instanceof ApiError ? e.message : (e as Error).message };
  } finally {
    busy.value = false;
  }
}

const begin = () =>
  run(async () => {
    setup.value = await api.account.twoFactorSetup(password.value);
    password.value = '';
    const { renderSVG } = await import('uqr');
    qr.value = renderSVG(setup.value.uri, { ecc: 'M', border: 2 });
    step.value = 'scan';
  });

const confirmCode = () =>
  run(async () => {
    codes.value = (await api.account.twoFactorEnable(code.value)).codes;
    code.value = '';
    setup.value = null;
    qr.value = '';
    step.value = 'codes';
    await Promise.all([load(), loadMe(true)]);
  });

const disable = () =>
  run(async () => {
    await api.account.twoFactorDisable(password.value, code.value);
    reset();
    note.value = { ok: true, text: '已关闭两步验证' };
    await Promise.all([load(), loadMe(true)]);
  });

const regenerate = () =>
  run(async () => {
    codes.value = (await api.account.recoveryCodes(code.value)).codes;
    code.value = '';
    step.value = 'codes';
    recoveryHint.value = null;
    await load();
  });

/** 密钥每 4 个字符一组，方便手动输入 */
const grouped = computed(() => setup.value?.secret.replace(/(.{4})/g, '$1 ').trim() ?? '');
const codesText = computed(() => `VodHub 恢复码（${props.username}）\n每个只能用一次。\n\n${codes.value.join('\n')}\n`);
const codesHref = computed(() => `data:text/plain;charset=utf-8,${encodeURIComponent(codesText.value)}`);
async function copyCodes() {
  try {
    await navigator.clipboard.writeText(codesText.value);
    note.value = { ok: true, text: '已复制' };
  } catch {
    note.value = { ok: false, text: '复制失败，请手动选中复制' };
  }
}
</script>

<template>
  <section id="two-factor" class="card sec" aria-labelledby="h-2fa">
    <div class="sec-head">
      <h2 id="h-2fa">两步验证</h2>
      <span v-if="status" class="badge" :class="{ on: status.enabled }">{{ status.enabled ? '已开启' : '未开启' }}</span>
    </div>

    <p v-if="recoveryHint != null" class="warn-box small" role="alert">
      你刚用恢复码登录，还剩 {{ recoveryHint }} 个。{{ recoveryHint <= 3 ? '快用完了，建议重新生成一组。' : '' }}
    </p>

    <!-- 首页 -->
    <template v-if="step === 'idle' && status">
      <p class="faint small">
        <template v-if="!status.enabled">登录时除了密码，还要输入手机验证器 App（Google Authenticator、Microsoft Authenticator、1Password 等）里的 6 位数字。密码泄露了别人也登不上。</template>
        <template v-else>登录时需要输入验证器的 6 位数字。还剩 {{ status.recoveryLeft }} 个恢复码。</template>
      </p>
      <div class="ops">
        <button v-if="!status.enabled" class="btn primary" type="button" @click="reset('password')">开启两步验证</button>
        <template v-else>
          <button class="btn" type="button" @click="reset('regen')">重新生成恢复码</button>
          <button class="btn ghost" type="button" @click="reset('disable')">关闭</button>
        </template>
      </div>
    </template>

    <!-- 1. 验证密码 -->
    <form v-else-if="step === 'password'" class="form" @submit.prevent="begin">
      <input type="text" class="sr-only" :value="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
      <label class="field">
        先输入当前密码
        <input v-model="password" class="input" type="password" autocomplete="current-password" required autofocus />
      </label>
      <div class="ops">
        <button class="btn primary" type="submit" :disabled="busy || !password">下一步</button>
        <button class="btn ghost" type="button" :disabled="busy" @click="reset()">取消</button>
      </div>
    </form>

    <!-- 2. 扫码并确认 -->
    <form v-else-if="step === 'scan' && setup" class="form" @submit.prevent="confirmCode">
      <p class="small">用验证器 App 扫描二维码：</p>
      <!-- eslint-disable-next-line vue/no-v-html -- uqr 生成的 SVG，只含路径 -->
      <div class="qr" role="img" :aria-label="`两步验证二维码，密钥 ${grouped}`" v-html="qr" />
      <details class="small">
        <summary>扫不了？手动输入密钥</summary>
        <p class="mono secret">{{ grouped }}</p>
        <p class="faint">账户名填 {{ username }}，类型选“基于时间”。</p>
      </details>
      <label class="field">
        然后输入 App 里显示的 6 位数字
        <input v-model="code" class="input code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" required />
      </label>
      <div class="ops">
        <button class="btn primary" type="submit" :disabled="busy || !/^\d{6}$/.test(code.replace(/\s/g, ''))">确认开启</button>
        <button class="btn ghost" type="button" :disabled="busy" @click="reset()">取消</button>
      </div>
    </form>

    <!-- 3. 恢复码 -->
    <template v-else-if="step === 'codes'">
      <p class="warn-box small">
        把这 10 个恢复码保存好（密码管理器、打印出来都行）。手机丢了的时候，每个恢复码可以代替验证码登录一次。<strong>这些恢复码只显示这一次。</strong>
      </p>
      <ol class="codes mono">
        <li v-for="c in codes" :key="c">{{ c }}</li>
      </ol>
      <div class="ops">
        <button class="btn" type="button" @click="copyCodes">复制</button>
        <a class="btn" :href="codesHref" :download="`vodhub-recovery-${username}.txt`">下载 .txt</a>
        <button class="btn primary" type="button" @click="(codes = []), reset()">我已保存</button>
      </div>
    </template>

    <!-- 关闭 -->
    <form v-else-if="step === 'disable'" class="form" @submit.prevent="disable">
      <p class="faint small">关闭后登录只需要密码。</p>
      <input type="text" class="sr-only" :value="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
      <label class="field">
        当前密码
        <input v-model="password" class="input" type="password" autocomplete="current-password" required autofocus />
      </label>
      <label class="field">
        验证码或恢复码
        <input v-model="code" class="input" autocomplete="one-time-code" maxlength="12" required />
      </label>
      <div class="ops">
        <button class="btn danger" type="submit" :disabled="busy || !password || !code.trim()">关闭两步验证</button>
        <button class="btn ghost" type="button" :disabled="busy" @click="reset()">取消</button>
      </div>
    </form>

    <!-- 重新生成恢复码 -->
    <form v-else-if="step === 'regen'" class="form" @submit.prevent="regenerate">
      <p class="faint small">生成新的 10 个恢复码，旧的全部作废。</p>
      <label class="field">
        验证器里的 6 位数字
        <input v-model="code" class="input code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" required autofocus />
      </label>
      <div class="ops">
        <button class="btn primary" type="submit" :disabled="busy || !/^\d{6}$/.test(code.replace(/\s/g, ''))">生成</button>
        <button class="btn ghost" type="button" :disabled="busy" @click="reset()">取消</button>
      </div>
    </form>

    <p v-if="note" class="small" :class="note.ok ? 'ok' : 'bad'" role="status">{{ note.text }}</p>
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
.form { display: grid; gap: 14px; }
.badge.on { color: var(--ok); }
.qr { width: 200px; max-width: 100%; aspect-ratio: 1; padding: 8px; border-radius: 10px; background: #fff; color: #000; }
.qr :deep(svg) { width: 100%; height: 100%; display: block; }
.secret { margin: 8px 0 4px; word-break: break-all; font-size: 15px; letter-spacing: 0.05em; }
.code { font-family: var(--mono); font-size: 18px; letter-spacing: 0.2em; }
.codes { margin: 0; padding: 12px 8px 12px 34px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 44px; border: 1px dashed var(--line); border-radius: 10px; font-size: 15px; }
details summary { cursor: pointer; color: var(--text-2); }
</style>
