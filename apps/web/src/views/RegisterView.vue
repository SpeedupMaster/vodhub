<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, ApiError } from '../api.ts';
import { loadMe } from '../lib/session.ts';

const form = reactive({
  username: '',
  displayName: '',
  password: '',
  password2: '',
});

const ready = ref(false);
const authRequired = ref(true);
const registrationOpen = ref(false);
const loadError = ref('');
const error = ref('');
const busy = ref(false);

const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
const usernameOk = computed(() => !form.username || USERNAME_RE.test(form.username.trim().toLowerCase()));
const mismatch = computed(() => !!form.password2 && form.password !== form.password2);
const canSubmit = computed(
  () => registrationOpen.value && USERNAME_RE.test(form.username.trim().toLowerCase()) && form.password.length >= 8 && form.password === form.password2,
);

async function loadStatus() {
  ready.value = false;
  loadError.value = '';
  try {
    const info = await loadMe(true);
    authRequired.value = info.authRequired;
    registrationOpen.value = info.registrationOpen;
  } catch (e) {
    loadError.value = e instanceof ApiError ? e.message : '无法获取站点状态，请检查网络后重试';
  } finally {
    ready.value = true;
  }
}

onMounted(loadStatus);

async function submit() {
  if (!canSubmit.value) return;
  busy.value = true;
  error.value = '';
  try {
    const clean = form.username.trim().toLowerCase();
    await api.register({
      username: clean,
      password: form.password,
      displayName: form.displayName.trim() || undefined,
    });
    localStorage.setItem('vodhub:lastUser', clean);
    location.assign('/');
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '注册失败，请检查网络';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login">
    <form class="panel card" @submit.prevent="submit">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
        <span class="brand-name title-serif">VodHub</span>
      </div>

      <p v-if="!ready" class="faint small">加载站点状态中…</p>

      <template v-else-if="loadError">
        <div class="intro">
          <h1 class="title-serif">无法加载站点状态</h1>
          <p class="muted small">{{ loadError }}</p>
        </div>
        <button type="button" class="btn primary submit" @click="loadStatus">重试</button>
        <div class="auth-foot">
          <RouterLink to="/login" class="link small">返回登录</RouterLink>
        </div>
      </template>

      <template v-else-if="!authRequired">
        <div class="intro">
          <h1 class="title-serif">无需注册</h1>
          <p class="muted small">当前站点处于免密码模式，直接进入放映室即可观影。</p>
        </div>
        <RouterLink to="/" class="btn primary submit">进入放映室</RouterLink>
      </template>

      <template v-else-if="!registrationOpen">
        <div class="intro">
          <h1 class="title-serif">暂未开放注册</h1>
          <p class="muted small">站点当前已关闭新用户注册。如需加入，请联系站长在后台临时开启注册开关。</p>
        </div>
        <RouterLink to="/login" class="btn submit">返回登录</RouterLink>
      </template>

      <template v-else>
        <div class="intro">
          <h1 class="title-serif">创建观影账号</h1>
          <p class="muted small">注册后可独立保存你的追剧、收藏、观看记录与推送设置。</p>
        </div>

        <label class="field">
          用户名
          <input
            v-model="form.username"
            class="input"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
            :aria-invalid="!usernameOk"
            aria-describedby="u-hint"
          />
          <span id="u-hint" class="faint small" :class="{ bad: !usernameOk }">2–32 位小写字母、数字或 _ . -，登录时使用</span>
        </label>
        <label class="field">
          显示名（可选）
          <input v-model="form.displayName" class="input" type="text" maxlength="20" autocomplete="nickname" />
        </label>
        <label class="field">
          密码
          <input v-model="form.password" class="input" type="password" autocomplete="new-password" minlength="8" required aria-describedby="p-hint" />
          <span id="p-hint" class="faint small">至少 8 位</span>
        </label>
        <label class="field">
          再输一次密码
          <input v-model="form.password2" class="input" type="password" autocomplete="new-password" required :aria-invalid="mismatch" />
          <span v-if="mismatch" class="bad small">两次输入的密码不一样</span>
        </label>

        <p v-if="error" class="error-box" role="alert">{{ error }}</p>
        <button class="btn primary submit" type="submit" :disabled="busy || !canSubmit">{{ busy ? '注册中…' : '注册并登录' }}</button>
        <div class="auth-foot">
          <span class="faint small">已经有账号？<RouterLink to="/login" class="link">返回登录</RouterLink></span>
        </div>
      </template>
    </form>
  </div>
</template>

<style scoped>
.login {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 28px 20px;
  background: radial-gradient(ellipse 64% 48% at 50% 0%, rgb(242 166 59 / 0.11), transparent 72%), var(--bg);
}
.panel {
  width: min(420px, 100%);
  padding: 34px 32px 28px;
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-lg), var(--rim);
  display: grid;
  gap: 18px;
}
.brand { display: inline-flex; align-items: center; gap: 10px; }
.mark {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--accent);
  color: var(--accent-ink);
  display: grid;
  place-items: center;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.25), 0 4px 12px rgb(242 166 59 / 0.28);
}
.brand-name { font-size: 19px; color: var(--text); }
.intro { display: grid; gap: 4px; }
h1 { margin: 0; font-size: 26px; line-height: 1.25; color: var(--text); }
p { margin: 0; }
.small { font-size: 13px; }
.bad { color: var(--bad-text); }
.submit { min-height: 44px; border-radius: var(--radius); font-size: 15px; }
.auth-foot { padding-top: 14px; border-top: 1px solid var(--line-soft); }
</style>
