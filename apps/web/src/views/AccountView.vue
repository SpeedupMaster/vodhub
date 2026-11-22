<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { Category } from '@vodhub/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, ApiError } from '../api.ts';
import { browserTimeZone, loadMe, me, setUser, user } from '../lib/session.ts';

type Note = { ok: boolean; text: string } | null;
const notes = reactive<Record<'profile' | 'tz' | 'pw' | 'others' | 'lib', Note>>({ profile: null, tz: null, pw: null, others: null, lib: null });
const busy = reactive({ profile: false, tz: false, pw: false, others: false, lib: false });

const profile = reactive({ username: '', displayName: '' });
const cats = ref<Category[]>([]);
/** 隐藏的分类 slug */
const hidden = ref<string[]>([]);
const tz = ref('');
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

// ---------- 片库偏好 ----------
onMounted(async () => {
  cats.value = await api.categories().catch(() => []);
});
const libDirty = computed(() => [...hidden.value].sort().join() !== [...(user.value?.hiddenCategories ?? [])].sort().join());
function toggleCat(slug: string, show: boolean) {
  hidden.value = show ? hidden.value.filter((s) => s !== slug) : [...hidden.value, slug];
}
const saveLib = () =>
  run('lib', async () => {
    setUser(await api.account.update({ hiddenCategories: hidden.value }));
    return hidden.value.length ? '已保存，首页、搜索和全站日历不再显示隐藏的分类' : '已保存，所有分类都会显示';
  });

const browserTz = browserTimeZone();
const zones = (() => {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const set = new Set([...list, 'UTC', browserTz]);
  if (user.value?.timezone) set.add(user.value.timezone);
  return [...set].sort();
})();
/** 时区当前的 UTC 偏移，如 UTC+08:00 */
function offsetLabel(zone: string) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    return part?.value.replace('GMT', 'UTC') || 'UTC';
  } catch {
    return '';
  }
}
const serverTz = computed(() => (user.value && !user.value.timezoneSet ? user.value.timezone : null));

async function run(key: keyof typeof notes, fn: () => Promise<string>) {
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

const saveProfile = () =>
  run('profile', async () => {
    setUser(await api.account.update({ username: profile.username.trim().toLowerCase(), displayName: profile.displayName.trim() }));
    return '已保存';
  });

const saveTz = (value: string | null) =>
  run('tz', async () => {
    setUser(await api.account.update({ timezone: value }));
    tz.value = value ?? '';
    return value ? `已改为 ${value}` : '已改为跟随服务器时区';
  });

const pw = reactive({ current: '', next: '', next2: '' });
const openMode = computed(() => me.value?.authRequired === false);
/** 站长还没设自己的密码，正在用 SITE_PASSWORD 登录 */
const usingSitePassword = computed(() => !openMode.value && user.value?.owner && !user.value.hasPassword);
const needCurrent = computed(() => !openMode.value);
const pwMismatch = computed(() => !!pw.next2 && pw.next !== pw.next2);

const savePassword = () =>
  run('pw', async () => {
    if (pw.next !== pw.next2) throw new Error('两次输入的新密码不一样');
    const wasOpen = openMode.value;
    await api.account.password(pw.current, pw.next);
    Object.assign(pw, { current: '', next: '', next2: '' });
    await loadMe(true);
    return wasOpen ? '密码已设置：以后访问需要登录，现在可以在后台“用户”里邀请其他人了' : '密码已修改，其他设备已退出登录';
  });

const logoutOthers = () =>
  run('others', async () => {
    if (!confirm('让其他所有设备退出登录？这台设备保持登录。')) throw new Error('已取消');
    await api.account.logoutOthers();
    return '其他设备已退出登录';
  });
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">账号</h1>
      <MyTabs />
    </div>

    <p v-if="!user" class="empty">加载中…</p>
    <div v-else class="grid">
      <form class="card sec" aria-labelledby="h-profile" @submit.prevent="saveProfile">
        <div class="sec-head">
          <h2 id="h-profile">资料</h2>
          <span class="badge" :class="{ admin: user.role === 'admin' }">{{ user.owner ? '站长' : user.role === 'admin' ? '管理员' : '成员' }}</span>
        </div>
        <label class="field">
          用户名（登录用）
          <input v-model="profile.username" class="input" type="text" autocapitalize="none" spellcheck="false" autocomplete="username" required />
        </label>
        <label class="field">
          显示名
          <input v-model="profile.displayName" class="input" type="text" maxlength="20" :placeholder="profile.username" />
        </label>
        <div class="ops">
          <button class="btn" type="submit" :disabled="busy.profile">保存</button>
          <span v-if="notes.profile" class="small" :class="notes.profile.ok ? 'ok' : 'bad'" role="status">{{ notes.profile.text }}</span>
        </div>
      </form>

      <section class="card sec" aria-labelledby="h-tz">
        <h2 id="h-tz">时区</h2>
        <p class="faint small">
          免打扰时段、每日汇总的推送时间和更新日历按这个时区计算。现在是
          <b class="mono">{{ user.timezone }}</b>{{ user.timezoneSet ? '' : '（跟随服务器）' }}。
        </p>
        <label class="field">
          选择时区
          <select v-model="tz" class="input">
            <option value="">跟随服务器{{ serverTz ? `（${serverTz}）` : '' }}</option>
            <option v-for="z in zones" :key="z" :value="z">{{ z }} · {{ offsetLabel(z) }}</option>
          </select>
        </label>
        <div class="ops">
          <button class="btn" type="button" :disabled="busy.tz || tz === (user.timezoneSet ? user.timezone : '')" @click="saveTz(tz || null)">保存</button>
          <button v-if="browserTz !== user.timezone || !user.timezoneSet" class="btn ghost" type="button" :disabled="busy.tz" @click="saveTz(browserTz)">
            使用这台设备的时区（{{ browserTz }}）
          </button>
          <span v-if="notes.tz" class="small" :class="notes.tz.ok ? 'ok' : 'bad'" role="status">{{ notes.tz.text }}</span>
        </div>
      </section>

      <section class="card sec" aria-labelledby="h-lib">
        <h2 id="h-lib">片库偏好</h2>
        <p class="faint small">不感兴趣的分类可以隐藏：首页、顶栏、搜索结果和全站更新日历不再显示，追的剧不受影响。只影响你自己的账号。</p>
        <fieldset class="cats">
          <legend class="sr-only">显示的分类</legend>
          <label v-for="c in cats" :key="c.slug" class="cat">
            <input
              type="checkbox"
              :checked="!hidden.includes(c.slug)"
              :disabled="!hidden.includes(c.slug) && hidden.length >= cats.length - 1"
              @change="toggleCat(c.slug, ($event.target as HTMLInputElement).checked)"
            />
            <span>{{ c.name }}</span>
          </label>
        </fieldset>
        <div class="ops">
          <button class="btn" type="button" :disabled="busy.lib || !libDirty" @click="saveLib">保存</button>
          <span v-if="notes.lib" class="small" :class="notes.lib.ok ? 'ok' : 'bad'" role="status">{{ notes.lib.text }}</span>
        </div>
      </section>

      <form class="card sec" aria-labelledby="h-pw" @submit.prevent="savePassword">
        <h2 id="h-pw">{{ openMode ? '设置密码' : '修改密码' }}</h2>
        <p v-if="openMode" class="faint small">现在是免密码模式，任何能打开网站的人都是站长。设置密码后访问需要登录，也可以邀请其他人注册。</p>
        <p v-else-if="usingSitePassword" class="faint small">你现在用环境变量 SITE_PASSWORD 登录。设置自己的密码后，SITE_PASSWORD 就不能再登录站长账号了。</p>
        <input type="text" class="sr-only" :value="user.username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
        <label v-if="needCurrent" class="field">
          {{ usingSitePassword ? '当前密码（SITE_PASSWORD）' : '当前密码' }}
          <input v-model="pw.current" class="input" type="password" autocomplete="current-password" required />
        </label>
        <label class="field">
          新密码
          <input v-model="pw.next" class="input" type="password" autocomplete="new-password" minlength="8" required />
          <span class="faint small">至少 8 位</span>
        </label>
        <label class="field">
          再输一次新密码
          <input v-model="pw.next2" class="input" type="password" autocomplete="new-password" required :aria-invalid="pwMismatch" />
          <span v-if="pwMismatch" class="bad small">两次输入的新密码不一样</span>
        </label>
        <div class="ops">
          <button class="btn primary" type="submit" :disabled="busy.pw || pw.next.length < 8 || pw.next !== pw.next2">
            {{ openMode ? '设置密码' : '修改密码' }}
          </button>
          <span v-if="notes.pw" class="small" :class="notes.pw.ok ? 'ok' : 'bad'" role="status">{{ notes.pw.text }}</span>
        </div>
      </form>

      <section v-if="!openMode" class="card sec" aria-labelledby="h-dev">
        <h2 id="h-dev">登录设备</h2>
        <p class="faint small">在别人的设备上登录过、或者手机丢了，可以让其他设备全部退出登录。修改密码也会让其他设备退出。</p>
        <div class="ops">
          <button class="btn" type="button" :disabled="busy.others" @click="logoutOthers">退出其他所有设备</button>
          <span v-if="notes.others && notes.others.text !== '已取消'" class="small" :class="notes.others.ok ? 'ok' : 'bad'" role="status">{{ notes.others.text }}</span>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 16px; align-items: start; }
.sec { padding: 20px 22px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; }
.sec .input { width: 100%; min-width: 0; }
.ops .btn { max-width: 100%; white-space: normal; }
.sec p { margin: 0; }
.sec-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
h2 { margin: 0; font-family: var(--serif); font-size: 20px; }
.badge { font-size: 12px; padding: 2px 10px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); }
.badge.admin { color: var(--accent); }
.cats { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; border: 0; }
.cat { display: inline-flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; cursor: pointer; }
.cat:has(input:checked) { border-color: var(--accent); color: var(--accent); }
.cat input { accent-color: var(--accent); }
.ops { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.small { font-size: 13px; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
@media (max-width: 600px) {
  .grid { grid-template-columns: 1fr; }
}
</style>
