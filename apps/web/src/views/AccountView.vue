<script setup lang="ts">
import type { Category, TwoFactorStatus } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ApiError, api } from '../api.ts';
import AccountSecuritySheet, { type SecuritySheetMode } from '../components/account/AccountSecuritySheet.vue';
import MyTabs from '../components/MyTabs.vue';
import SessionsCard from '../components/SessionsCard.vue';
import { useMediaQuery } from '../composables/useMediaQuery.ts';
import {
  avatarInitial,
  formatClockInZone,
  roleLabel,
  toggleHiddenCategory,
  utcOffsetLabel,
} from '../lib/accountSettings.ts';
import { browserTimeZone, me, setUser, user } from '../lib/session.ts';
import { storageGet, storageRemove } from '../lib/storage.ts';

const route = useRoute();
type Note = { ok: boolean; text: string } | null;
const notes = reactive<Record<'profile' | 'tz' | 'security', Note>>({ profile: null, tz: null, security: null });
const busy = reactive({ profile: false, tz: false });

const profile = reactive({ username: '', displayName: '' });
const cats = ref<Category[]>([]);
/** 隐藏的分类 slug */
const hidden = ref<string[]>([]);
const tz = ref('');

/** 移动端双段切换（≤ 640px，对应 mob-a-seg） */
type MobileTab = 'profile' | 'security';
const mobTab = ref<MobileTab>('profile');
const isMobile = useMediaQuery('(max-width: 640px)');

watch(
  user,
  (u) => {
    if (!u) return;
    profile.username = u.username;
    profile.displayName = u.displayName === u.username ? '' : u.displayName;
    tz.value = u.timezoneSet ? u.timezone : '';
    hidden.value = [...u.hiddenCategories];
  },
  { immediate: true },
);

async function run(key: 'profile' | 'tz', fn: () => Promise<string>) {
  busy[key] = true;
  notes[key] = null;
  try {
    notes[key] = { ok: true, text: await fn() };
  } catch (e) {
    notes[key] = { ok: false, text: e instanceof ApiError ? e.message : (e as Error).message };
  } finally {
    busy[key] = false;
  }
}

// ---------------------------------------------------------------- 身份与资料 / 片库偏好

const roleText = computed(() => (user.value ? roleLabel(user.value) : ''));
const initial = computed(() => (user.value ? avatarInitial(user.value.displayName, user.value.username) : '?'));

const profileDirty = computed(() => {
  const u = user.value;
  if (!u) return false;
  return (
    profile.username.trim().toLowerCase() !== u.username || (profile.displayName.trim() || u.username) !== u.displayName
  );
});

const libDirty = computed(
  () => [...hidden.value].sort().join() !== [...(user.value?.hiddenCategories ?? [])].sort().join(),
);
const prefDirty = computed(() => profileDirty.value || libDirty.value);

const allCatSlugs = computed(() => cats.value.map((c) => c.slug));
const visibleCatCount = computed(() => cats.value.filter((c) => !hidden.value.includes(c.slug)).length);
const hiddenNames = computed(() => cats.value.filter((c) => hidden.value.includes(c.slug)).map((c) => `「${c.name}」`));

function onToggleCat(slug: string) {
  hidden.value = toggleHiddenCategory(hidden.value, slug, allCatSlugs.value);
}

const saveProfileAndPrefs = () =>
  run('profile', async () => {
    const patch: { username?: string; displayName?: string; hiddenCategories?: string[] } = {};
    if (profileDirty.value) {
      patch.username = profile.username.trim().toLowerCase();
      patch.displayName = profile.displayName.trim();
    }
    if (libDirty.value) {
      patch.hiddenCategories = hidden.value;
    }
    setUser(await api.account.update(patch));
    if (patch.username && patch.hiddenCategories) return '资料与片库偏好已保存';
    if (patch.hiddenCategories) {
      return hidden.value.length ? '已保存，首页、搜索和全站日历不再显示隐藏的分类' : '已保存，所有分类都会显示';
    }
    return '资料已保存';
  });

// ---------------------------------------------------------------- 时区校准

const browserTz = browserTimeZone();
const zones = (() => {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const set = new Set([...list, 'UTC', browserTz]);
  if (user.value?.timezone) set.add(user.value.timezone);
  return [...set].sort();
})();
const zoneOptions = zones.map((z) => ({ value: z, label: `${z} · ${utcOffsetLabel(z)}` }));

const serverTz = computed(() => (user.value && !user.value.timezoneSet ? user.value.timezone : null));
const pickedTz = computed(() => tz.value || serverTz.value || user.value?.timezone || 'UTC');
const tzDirty = computed(() => !!user.value && tz.value !== (user.value.timezoneSet ? user.value.timezone : ''));
const tzMatchesBrowser = computed(() => browserTz === pickedTz.value);

const now = ref(new Date());
const clock = setInterval(() => (now.value = new Date()), 15_000);
const nowIn = computed(() => formatClockInZone(pickedTz.value, now.value));
const pickedOffset = computed(() => utcOffsetLabel(pickedTz.value, now.value));

const saveTz = (value: string | null) =>
  run('tz', async () => {
    setUser(await api.account.update({ timezone: value }));
    tz.value = value ?? '';
    return value ? `已改为 ${value}` : '已改为跟随服务器时区';
  });

// ---------------------------------------------------------------- 安全与 2FA / 登录设备

const openMode = computed(() => me.value?.authRequired === false);
const usingSitePassword = computed(() => !openMode.value && !!user.value?.owner && !user.value?.hasPassword);
const tfa = ref<TwoFactorStatus | null>(null);
const sessionCount = ref<number | null>(null);
const recoveryHint = ref<number | null>(null);
const securitySheet = ref<SecuritySheetMode>(null);

async function loadTfa() {
  if (openMode.value) {
    tfa.value = null;
    return;
  }
  tfa.value = await api.account.twoFactor().catch(() => null);
}

watch(openMode, () => {
  void loadTfa();
});

function onPasswordSaved(message: string) {
  notes.security = { ok: true, text: message };
  void loadTfa();
}

function onTfaUpdated(status: TwoFactorStatus | null) {
  tfa.value = status;
  recoveryHint.value = null;
}

function onTfaNotice(message: string) {
  notes.security = { ok: true, text: message };
}

function openHashTarget() {
  if (route.hash === '#two-factor' && !openMode.value) {
    if (isMobile.value) mobTab.value = 'security';
    securitySheet.value = 'tfa';
  }
}

watch(
  () => route.hash,
  () => openHashTarget(),
);

onMounted(async () => {
  const left = storageGet('vodhub:recoveryLeft', 'session');
  if (left != null) {
    recoveryHint.value = Number(left);
    storageRemove('vodhub:recoveryLeft', 'session');
  }
  cats.value = await api.categories().catch(() => []);
  await loadTfa();
  openHashTarget();
});

onBeforeUnmount(() => {
  clearInterval(clock);
});
</script>

<template>
  <div class="container page">
    <!-- 与追剧 / 推送设置一致的页头 -->
    <div class="head">
      <div class="title">
        <h1 class="title-serif">账号</h1>
        <span v-if="user" class="summary">
          <b>{{ roleText }}</b> · 时区 <span class="mono">{{ user.timezone }}</span> ·
          <template v-if="openMode">免密码模式</template>
          <template v-else-if="tfa?.enabled">两步验证已开启</template>
          <template v-else>两步验证未开启</template>
        </span>
      </div>
      <MyTabs />
    </div>

    <p v-if="!user" class="empty">加载中…</p>

    <template v-else>
      <!-- 顶部身份与安全状态带（替代老式 232px 左侧栏） -->
      <section class="id-ribbon" aria-label="账号身份与安全状态">
        <span class="avatar title-serif" aria-hidden="true">{{ initial }}</span>
        <div class="id-who">
          <div class="id-who-row">
            <b>{{ user.displayName }}</b>
            <span class="state-pill" :class="user.role === 'admin' ? 'accent' : 'muted'">{{ roleText }}</span>
          </div>
          <span class="handle mono">@{{ user.username }}</span>
        </div>

        <div class="ribbon-chips">
          <span class="r-chip"><i class="dot" />{{ pickedOffset }} · <span class="mono">{{ nowIn }}</span></span>
          <span v-if="cats.length" class="r-chip" :class="{ warn: hidden.length > 0 }">
            <i class="dot" />片库 {{ visibleCatCount }}/{{ cats.length }} 类显示
          </span>
          <span v-if="openMode" class="r-chip warn"><i class="dot" />免密码模式</span>
          <span v-else class="r-chip" :class="tfa?.enabled ? 'ok' : ''">
            <i class="dot" />{{ tfa?.enabled ? `两步验证 · 余 ${tfa.recoveryLeft} 恢复码` : '两步验证未开启' }}
          </span>
          <span v-if="!openMode && sessionCount != null" class="r-chip"><i class="dot" />登录设备 {{ sessionCount }} 台</span>
        </div>

        <button type="button" class="btn small primary ribbon-cta" @click="securitySheet = 'password'">
          {{ openMode ? '设置密码' : '修改密码' }}
        </button>
      </section>

      <!-- 移动端双段切换（≤ 640px，对应 mob-a-seg） -->
      <div v-if="isMobile" class="mob-seg" role="tablist" aria-label="账号设置分区">
        <button type="button" class="pill" :class="{ on: mobTab === 'profile' }" :aria-selected="mobTab === 'profile'" @click="mobTab = 'profile'">
          资料与偏好
        </button>
        <button type="button" class="pill" :class="{ on: mobTab === 'security' }" :aria-selected="mobTab === 'security'" @click="mobTab = 'security'">
          安全与设备<span v-if="!openMode && sessionCount != null" class="mono">{{ sessionCount }}</span>
        </button>
      </div>

      <!-- 区段 1：个人资料与观影偏好（1.25fr : 1fr 等高双卡） -->
      <section v-show="!isMobile || mobTab === 'profile'" class="sec" aria-labelledby="h-pref-sec">
        <div v-if="!isMobile" class="sec-head">
          <h2 id="h-pref-sec">个人资料与观影偏好</h2>
          <span class="sec-sub">用户名用于登录；隐藏的片库分类仅影响你自己，已追剧集不受影响</span>
        </div>

        <div class="deck-top">
          <!-- 左卡：基本资料 + 片库显示分类 -->
          <form class="panel" aria-labelledby="h-profile" @submit.prevent="saveProfileAndPrefs">
            <div class="panel-body">
              <div class="card-h">
                <h2 id="h-profile">基本资料</h2>
              </div>
              <div class="fields-2">
                <label class="field">
                  用户名（登录用）
                  <input v-model="profile.username" class="input mono" type="text" autocapitalize="none" spellcheck="false" autocomplete="username" required />
                </label>
                <label class="field">
                  显示名（最多 20 字）
                  <input v-model="profile.displayName" class="input" type="text" maxlength="20" :placeholder="profile.username" />
                </label>
              </div>

              <div class="divider" />

              <div class="card-h">
                <h2>片库显示分类</h2>
                <span class="faint xs">点击胶囊隐藏或显示（至少留 1 类）</span>
              </div>
              <p v-if="!cats.length" class="faint small">加载分类中…</p>
              <div v-else class="cat-chips" role="group" aria-label="片库显示的分类">
                <button
                  v-for="c in cats"
                  :key="c.slug"
                  type="button"
                  class="cat-chip"
                  :class="{ off: hidden.includes(c.slug) }"
                  :aria-pressed="!hidden.includes(c.slug)"
                  :disabled="!hidden.includes(c.slug) && visibleCatCount <= 1"
                  @click="onToggleCat(c.slug)"
                >
                  <span aria-hidden="true">{{ hidden.includes(c.slug) ? '×' : '✓' }}</span>
                  {{ c.name }}
                </button>
              </div>
            </div>

            <div class="panel-foot">
              <span v-if="notes.profile && !prefDirty" class="foot-msg" :class="notes.profile.ok ? 'ok' : 'bad'" role="status">{{ notes.profile.text }}</span>
              <span v-else-if="prefDirty" class="foot-msg warn">
                {{ profileDirty && libDirty ? '资料与片库偏好' : libDirty ? (hiddenNames.length ? `隐藏${hiddenNames.join('')}` : '显示全部分类') : '个人资料' }}有改动，还没保存
              </span>
              <span v-else-if="hiddenNames.length" class="foot-msg">已隐藏{{ hiddenNames.join('') }}，其余分类正常展示。</span>
              <span v-else class="foot-msg">改了用户名下次需用新名字登录；显示名留空时自动显示用户名。</span>
              <button class="btn small" :class="{ primary: prefDirty }" type="submit" :disabled="busy.profile || !prefDirty">
                {{ busy.profile ? '保存中…' : '保存资料与偏好' }}
              </button>
            </div>
          </form>

          <!-- 右卡：时区实时校准 -->
          <section class="panel" aria-labelledby="h-tz">
            <div class="panel-body">
              <div class="card-h">
                <h2 id="h-tz">时区校准</h2>
                <span class="state-pill" :class="tzMatchesBrowser ? 'ok' : 'warn'">{{ tzMatchesBrowser ? '与本机一致' : '与本机不同' }}</span>
              </div>
              <p class="card-sub">免打扰时段、每日汇总时间、更新日历的「今天」与观看统计均按此时区计算。</p>

              <div class="clock-card" aria-live="polite">
                <div class="clock-meta">
                  <span>当前时区时间</span>
                  <span class="mono">{{ pickedTz }} · {{ pickedOffset }}</span>
                </div>
                <b class="clock-time mono">{{ nowIn }}</b>
              </div>

              <label class="field">
                选择时区
                <select v-model="tz" class="input">
                  <option value="">跟随服务器{{ serverTz ? `（${serverTz}）` : '' }}</option>
                  <option v-for="z in zoneOptions" :key="z.value" :value="z.value">{{ z.label }}</option>
                </select>
              </label>
            </div>

            <div class="panel-foot">
              <span v-if="notes.tz && !tzDirty" class="foot-msg" :class="notes.tz.ok ? 'ok' : 'bad'" role="status">{{ notes.tz.text }}</span>
              <span v-else-if="tzDirty" class="foot-msg warn">改成 {{ pickedTz }}，还没保存</span>
              <span v-else-if="browserTz === user.timezone" class="foot-msg">这台设备的时区和当前设置一致。</span>
              <span v-else class="foot-msg">这台设备在 <span class="mono">{{ browserTz }}</span>，和当前设置不同。</span>
              <div class="foot-ops">
                <button v-if="!tzMatchesBrowser" class="btn small ghost" type="button" :disabled="busy.tz" @click="saveTz(browserTz)">
                  改用本机时区
                </button>
                <button class="btn small" :class="{ primary: tzDirty }" type="button" :disabled="busy.tz || !tzDirty" @click="saveTz(tz || null)">
                  {{ busy.tz ? '保存中…' : '保存' }}
                </button>
              </div>
            </div>
          </section>
        </div>
      </section>

      <!-- 区段 2：账号安全与登录设备（1fr : 1.25fr 等高双卡） -->
      <section v-show="!isMobile || mobTab === 'security'" class="sec" aria-labelledby="h-sec-sec">
        <div v-if="!isMobile" class="sec-head">
          <h2 id="h-sec-sec">账号安全与登录设备</h2>
          <span class="sec-sub">修改密码与两步验证在独立安全弹窗内完成，退出设备支持内联二次确认</span>
        </div>

        <div class="deck-bot">
          <!-- 左卡：登录密码与两步验证摘要 -->
          <section class="panel" aria-labelledby="h-protect">
            <div class="panel-body">
              <div class="card-h">
                <h2 id="h-protect">登录与验证保护</h2>
              </div>

              <p v-if="recoveryHint != null" class="warn-box xs" role="alert">
                你刚用恢复码登录，还剩 {{ recoveryHint }} 个。{{ recoveryHint <= 3 ? '快用完了，建议马上重新生成一组。' : '' }}
              </p>

              <div class="sec-row">
                <span class="ico-box accent" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                    <rect x="5" y="11" width="14" height="10" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                </span>
                <div class="sec-info">
                  <div class="sec-info-top">
                    <b>登录密码</b>
                    <span v-if="openMode" class="state-pill warn">未设置</span>
                    <span v-else-if="usingSitePassword" class="state-pill warn">使用 SITE_PASSWORD</span>
                    <span v-else class="state-pill ok">已设置</span>
                  </div>
                  <small v-if="openMode">当前为免密码模式，设置密码后访问站点需要登录</small>
                  <small v-else-if="usingSitePassword">设置自己的密码后，SITE_PASSWORD 将不再能登录站长账号</small>
                  <small v-else>修改密码后，除这台设备外的其他会话会立即退出</small>
                </div>
                <button type="button" class="btn small" :class="{ primary: openMode }" @click="securitySheet = 'password'">
                  {{ openMode ? '设置密码' : '修改密码' }}
                </button>
              </div>

              <div v-if="!openMode" class="sec-row" :class="{ 'ok-rim': tfa?.enabled }">
                <span class="ico-box" :class="{ ok: tfa?.enabled }" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
                    <path v-if="tfa?.enabled" d="m9 12 2 2 4-4" />
                  </svg>
                </span>
                <div class="sec-info">
                  <div class="sec-info-top">
                    <b>两步验证（TOTP）</b>
                    <span class="state-pill" :class="tfa?.enabled ? 'ok' : 'muted'">{{ tfa?.enabled ? '已开启' : '未开启' }}</span>
                  </div>
                  <small v-if="tfa?.enabled">还剩 <b class="emph">{{ tfa.recoveryLeft }}</b> 个备用恢复码 · 支持验证器 App</small>
                  <small v-else>登录时需额外输入验证器 App 的 6 位动态数字，防盗登</small>
                </div>
                <button type="button" class="btn small" :class="{ primary: !tfa?.enabled }" @click="securitySheet = 'tfa'">
                  {{ tfa?.enabled ? '管理 2FA' : '开启两步验证' }}
                </button>
              </div>

              <p v-if="notes.security" class="small" :class="notes.security.ok ? 'ok' : 'bad'" role="status">{{ notes.security.text }}</p>
            </div>

            <div class="panel-foot">
              <span>
                <template v-if="openMode">设置密码后可开启两步验证与多设备会话管理。</template>
                <template v-else>忘了密码？验证过的 <RouterLink to="/settings" class="link">推送邮箱</RouterLink> 可在登录页找回。</template>
              </span>
            </div>
          </section>

          <!-- 右卡：登录设备列表（免密码模式展示引导说明） -->
          <SessionsCard v-if="!openMode" @count="sessionCount = $event" />
          <section v-else class="panel open-guide" aria-label="免密码模式说明">
            <div class="panel-body">
              <div class="card-h">
                <h2>免密码模式运行中</h2>
                <span class="state-pill warn">仅限本机开发</span>
              </div>
              <p class="card-sub">
                目前任何能访问此地址的人都会直接作为站长进入。给站长设置密码后，将自动启用：
              </p>
              <ul class="guide-list">
                <li>登录鉴权与会话隔离，支持随时踢出陌生或丢失的设备</li>
                <li>TOTP 两步验证与 10 组一次性应急恢复码</li>
                <li>后台「用户管理」与手动添加成员，可安全分享给家人或朋友</li>
              </ul>
            </div>
            <div class="panel-foot">
              <span>随时可在左侧或这里一键启用登录保护。</span>
              <button type="button" class="btn small primary" @click="securitySheet = 'password'">立即设置密码</button>
            </div>
          </section>
        </div>
      </section>

      <!-- 统一安全弹窗（桌面居中 / 移动半屏抽屉） -->
      <AccountSecuritySheet
        :mode="securitySheet"
        :username="user.username"
        :open-mode="openMode"
        :using-site-password="usingSitePassword"
        :tfa-status="tfa"
        @close="securitySheet = null"
        @password-saved="onPasswordSaved"
        @tfa-updated="onTfaUpdated"
        @tfa-notice="onTfaNotice"
      />
    </template>
  </div>
</template>

<style scoped>
/* 与 FollowingView / SettingsView 100% 同构页头 */
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 22px; }
h1 { margin: 0; font-size: 30px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent-text); font-weight: 600; }
.small { margin: 0; font-size: 13px; }
.xs { font-size: 12px; }
.ok { color: var(--ok-text); }
.warn { color: var(--warn); }
.bad { color: var(--bad-text); }
.emph { color: var(--text); }

/* 顶部身份与安全状态带（与追剧 / 推送设置 .ticker 同构） */
.id-ribbon {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  margin-bottom: 20px;
  border-radius: var(--r-md);
  background: linear-gradient(90deg, rgb(var(--accent-rgb) / 0.085), var(--surface) 40%);
  border: 1px solid var(--accent-border);
  box-shadow: var(--rim);
}
.avatar {
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-size: 19px;
  display: grid;
  place-items: center;
}
.id-who {
  display: grid;
  gap: 2px;
  padding-right: 14px;
  border-right: 1px solid var(--line);
  flex: none;
  min-width: 0;
}
.id-who-row { display: flex; align-items: center; gap: 7px; }
.id-who-row b { font-size: 15.5px; white-space: nowrap; }
.handle { font-size: 12px; color: var(--text-3); }

.ribbon-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding-right: 18px;
  overflow-x: auto;
  scrollbar-width: none;
  mask-image: linear-gradient(90deg, #000 0, #000 calc(100% - 20px), transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0, #000 calc(100% - 20px), transparent 100%);
}
.r-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 29px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}
.r-chip.ok { background: var(--ok-soft); border-color: rgb(71 201 134 / 0.3); color: var(--ok-text); }
.r-chip.warn { background: var(--warn-soft); border-color: rgb(234 185 73 / 0.3); color: var(--warn); }
.dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex: none; }
.ribbon-cta { flex: none; }

/* 移动端双段胶囊 */
.mob-seg { display: flex; gap: 6px; margin-bottom: 14px; }
.pill {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
}
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.pill .mono { font-size: 11.5px; opacity: 0.85; }

/* 区段与双栏等高网格 */
.sec { margin-bottom: 26px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 13px; }
.sec-head h2 { margin: 0; font-size: 17px; font-weight: 600; }
.sec-sub { font-size: 12.5px; color: var(--text-3); }

.deck-top { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(340px, 1fr); gap: 14px; align-items: stretch; }
.deck-bot { display: grid; grid-template-columns: minmax(340px, 1fr) minmax(0, 1.25fr); gap: 14px; align-items: stretch; }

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
.panel-body { padding: 18px 20px; display: grid; gap: 14px; flex: 1; align-content: start; }
.panel-foot {
  padding: 12px 20px;
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--text-3);
}
.foot-msg { flex: 1 1 200px; min-width: 0; }
.foot-ops { display: flex; align-items: center; gap: 6px; flex: none; }

.card-h { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.card-h h2 { margin: 0; font-size: 16px; font-weight: 600; }
.card-sub { margin: -4px 0 0; font-size: 12.5px; color: var(--text-3); line-height: 1.5; }
.divider { height: 1px; background: var(--line-soft); margin: 2px 0; }
.fields-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }

/* 状态胶囊 */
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
.state-pill.accent { background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); }
.state-pill.warn { background: var(--warn-soft); border: 1px solid rgb(234 185 73 / 0.3); color: var(--warn); }
.state-pill.muted { background: var(--surface-2); border: 1px solid var(--line); color: var(--text-3); }

/* 片库分类胶囊 */
.cat-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.cat-chip {
  height: 35px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.cat-chip:hover:not(:disabled) { border-color: var(--accent-text); }
.cat-chip.off {
  border-color: var(--line-soft);
  background: var(--surface-0);
  color: var(--text-3);
  font-weight: 400;
  text-decoration: line-through;
}
.cat-chip:disabled { opacity: 0.6; cursor: not-allowed; }

/* 时区实时钟表卡 */
.clock-card {
  padding: 13px 15px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.clock-meta { display: grid; gap: 2px; font-size: 12px; color: var(--text-3); }
.clock-time { font-size: 24px; font-weight: 700; color: var(--accent-text); letter-spacing: 0.02em; }

/* 安全摘要行 */
.sec-row {
  padding: 13px 14px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.sec-row.ok-rim {
  border-color: rgb(71 201 134 / 0.3);
  background: linear-gradient(135deg, rgb(71 201 134 / 0.07), var(--surface-0) 56%);
}
.ico-box {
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
.ico-box.accent { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); }
.ico-box.ok { background: var(--ok-soft); border-color: rgb(71 201 134 / 0.3); color: var(--ok-text); }
.sec-info { flex: 1 1 200px; min-width: 0; display: grid; gap: 3px; }
.sec-info-top { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.sec-info-top b { font-size: 14px; font-weight: 600; }
.sec-info small { font-size: 12px; color: var(--text-3); line-height: 1.45; }

/* 免密码模式引导卡 */
.guide-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 7px;
  font-size: 13px;
  color: var(--text-2);
}

@media (max-width: 1020px) {
  .deck-top,
  .deck-bot { grid-template-columns: minmax(0, 1fr); }
  .id-ribbon { flex-wrap: wrap; }
  .id-who { border-right: 0; padding-right: 0; }
}
@media (max-width: 640px) {
  h1 { font-size: 24px; }
  .head { margin-bottom: 14px; gap: 10px; }
  .id-ribbon { padding: 10px 12px; margin-bottom: 12px; gap: 10px; }
  .avatar { width: 38px; height: 38px; font-size: 17px; }
  .ribbon-cta { margin-left: auto; }
  .ribbon-chips { order: 3; flex-basis: 100%; }
  .panel-body { padding: 15px 14px; }
  .panel-foot { padding: 11px 14px; }
  .fields-2 { grid-template-columns: minmax(0, 1fr); }
}
</style>
