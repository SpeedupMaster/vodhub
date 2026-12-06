<script setup lang="ts">
import type { TwoFactorLoginResult } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { ApiError, api } from '../api.ts';

/** 登录第二步：输入验证器里的 6 位数字或一个恢复码（M10） */
const emit = defineEmits<{ done: [r: TwoFactorLoginResult]; cancel: [] }>();

const code = ref('');
const useRecovery = ref(false);
const busy = ref(false);
const error = ref('');
const ready = computed(() =>
  useRecovery.value
    ? code.value.replace(/[^a-z0-9]/gi, '').length === 10
    : /^\d{6}$/.test(code.value.replace(/\s/g, '')),
);

async function submit() {
  if (!ready.value) return;
  busy.value = true;
  error.value = '';
  try {
    emit('done', await api.login2fa(code.value.trim()));
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '验证失败，请检查网络';
    code.value = '';
  } finally {
    busy.value = false;
  }
}

function toggle() {
  useRecovery.value = !useRecovery.value;
  code.value = '';
  error.value = '';
}
</script>

<template>
  <form class="form" @submit.prevent="submit">
    <p class="muted">{{ useRecovery ? '输入一个恢复码（每个只能用一次）。' : '打开手机上的验证器 App，输入 VodHub 的 6 位数字。' }}</p>
    <label class="field">
      {{ useRecovery ? '恢复码' : '验证码' }}
      <input
        v-if="!useRecovery"
        v-model="code"
        class="input code"
        inputmode="numeric"
        autocomplete="one-time-code"
        maxlength="7"
        placeholder="000000"
        required
        autofocus
      />
      <input v-else v-model="code" class="input code" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="12" placeholder="xxxxx-xxxxx" required autofocus />
    </label>
    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <button class="btn primary" type="submit" :disabled="busy || !ready">{{ busy ? '验证中…' : '验证并登录' }}</button>
    <div class="ops">
      <button class="btn ghost small" type="button" :disabled="busy" @click="toggle">{{ useRecovery ? '用验证器的数字' : '手机不在身边？用恢复码' }}</button>
      <button class="btn ghost small" type="button" :disabled="busy" @click="emit('cancel')">返回</button>
    </div>
  </form>
</template>

<style scoped>
.form { display: grid; gap: 16px; }
.form p { margin: 0; }
.code { font-family: var(--mono); font-size: 20px; letter-spacing: 0.2em; text-align: center; }
.ops { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
</style>
