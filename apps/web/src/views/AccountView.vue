<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import SessionsCard from '../components/SessionsCard.vue';
import TwoFactorCard from '../components/TwoFactorCard.vue';
import type { Category, TwoFactorStatus } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, ApiError } from '../api.ts';
import { browserTimeZone, loadMe, me, setUser, user } from '../lib/session.ts';

type Note = { ok: boolean; text: string } | null;
const notes = reactive<Record<'profile' | 'tz' | 'pw' | 'lib', Note>>({ profile: null, tz: null, pw: null, lib: null });
const busy = reactive({ profile: false, tz: false, pw: false, lib: false });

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

// ---------- 资料 ----------
const profileDirty = computed(() => {
  const u = user.value;
  if (!u) return false;
  return profile.username.trim().toLowerCase() !== u.username || (profile.displayName.trim() || u.username) !== u.displayName;
});
const saveProfile = () =>
  run('profile', async () => {
    setUser(await api.account.update({ username: profile.username.trim().toLowerCase(), displayName: profile.displayName.trim() }));
    return '已保存';
  });
const initial = computed(() => (user.value?.displayName || user.value?.username || '?').slice(0, 1).toUpperCase());

// ---------- 时区 ----------
const browserTz = browserTimeZone();
const zones = (() => {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const set = new Set([...list, 'UTC', browserTz]);
  if (user.value?.timezone) set.add(user.value.timezone);
  return [...set].sort();
})();
/** 时区当前的 UTC 偏移，如 UTC+8 */
function offsetLabel(zone: string) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    const v = part?.value.replace('GMT', 'UTC') || 'UTC';
    return v === 'UTC' ? 'UTC+0' : v;
  } catch {
    return '';
  }
}
const serverTz = computed(() => (user.value && !user.value.timezoneSet ? user.value.timezone : null));
/** 选中的时区（跟随服务器时就是服务器时区） */
const pickedTz = computed(() => tz.value || serverTz.value || user.value?.timezone || 'UTC');
const tzDirty = computed(() => !!user.value && tz.value !== (user.value.timezoneSet ? user.value.timezone : ''));
const now = ref(new Date());
const clock = setInterval(() => (now.value = new Date()), 15_000);
const nowIn = computed(() => {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: pickedTz.value, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now.value);
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
  } catch {
    return '';
  }
});
const saveTz = (value: string | null) =>
  run('tz', async () => {
    setUser(await api.account.update({ timezone: value }));
    tz.value = value ?? '';
    return value ? `已改为 ${value}` : '已改为跟随服务器时区';
  });

// ---------- 片库偏好 ----------
onMounted(async () => {
  cats.value = await api.categories().catch(() => []);
});
const libDirty = computed(() => [...hidden.value].sort().join() !== [...(user.value?.hiddenCategories ?? [])].sort().join());
function toggleCat(slug: string, show: boolean) {
  hidden.value = show ? hidden.value.filter((s) => s !== slug) : [...hidden.value, slug];
}
const hiddenNames = computed(() => cats.value.filter((c) => hidden.value.includes(c.slug)).map((c) => `「${c.name}」`));
const saveLib = () =>
  run('lib', async () => {
    setUser(await api.account.update({ hiddenCategories: hidden.value }));
    return hidden.value.length ? '已保存，首页、搜索和全站日历不再显示隐藏的分类' : '已保存，所有分类都会显示';
  });

// ---------- 密码 ----------
const pw = reactive({ current: '', next: '', next2: '' });
const openMode = computed(() => me.value?.authRequired === false);
/** 站长还没设自己的密码，正在用 SITE_PASSWORD 登录 */
const usingSitePassword = computed(() => !openMode.value && user.value?.owner && !user.value.hasPassword);
const needCurrent = computed(() => !openMode.value);
const pwMismatch = computed(() => !!pw.next2 && pw.next !== pw.next2);
/** 粗略的强度：长度 + 字符种类，0–4 格 */
const strength = computed(() => {
  const p = pw.next;
  if (!p) return { n: 0, text: '至少 8 位' };
  if (p.length < 8) return { n: 1, text: `太短，还差 ${8 - p.length} 位` };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  const n = Math.min(4, 1 + (p.length >= 12 ? 1 : 0) + (kinds >= 2 ? 1 : 0) + (kinds >= 3 ? 1 : 0));
  return { n, text: ['', '偏弱', '一般', '还不错', '很强'][n]! };
});
const savePassword = () =>
  run('pw', async () => {
    if (pw.next !== pw.next2) throw new Error('两次输入的新密码不一样');
    const wasOpen = openMode.value;
    await api.account.password(pw.current, pw.next);
    Object.assign(pw, { current: '', next: '', next2: '' });
    await loadMe(true);
    return wasOpen ? '密码已设置：以后访问需要登录，现在可以在后台“用户”里邀请其他人了' : '密码已修改，其他设备已退出登录';
  });

// ---------- 左侧导航 ----------
const tfa = ref<TwoFactorStatus | null>(null);
const sessionCount = ref<number | null>(null);
const nav = computed(() => {
  const items = [
    { id: 'profile', label: '资料', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', note: '', cls: '' },
    { id: 'tz', label: '时区', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', note: offsetLabel(pickedTz.value), cls: '' },
    { id: 'library', label: '片库偏好', icon: 'M4 5h16M4 12h16M4 19h10', note: user.value?.hiddenCategories.length ? `隐藏 ${user.value.hiddenCategories.length} 类` : '', cls: 'warn' },
    { id: 'password', label: openMode.value ? '设置密码' : '密码', icon: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4', note: openMode.value ? '未设置' : '', cls: 'warn' },
  ];
  if (!openMode.value) {
    items.push(
      { id: 'two-factor', label: '两步验证', icon: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', note: tfa.value ? (tfa.value.enabled ? '已开启' : '未开启') : '', cls: tfa.value?.enabled ? 'ok' : '' },
      { id: 'sessions', label: '登录设备', icon: 'M3 4h18v12H3zM8 21h8M12 16v5', note: sessionCount.value != null ? `${sessionCount.value} 台` : '', cls: '' },
    );
  }
  return items;
});
const active = ref('profile');
/** 滚动高亮：顶部越过的最后一块；最后几块滚不到顶部，到底了就高亮最后一项 */
let frame = 0;
function spy() {
  frame = 0;
  const ids = nav.value.map((n) => n.id).filter((id) => document.getElementById(id));
  if (!ids.length) return;
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
    active.value = ids[ids.length - 1]!;
    return;
  }
  let cur = ids[0]!;
  for (const id of ids) if (document.getElementById(id)!.getBoundingClientRect().top <= 140) cur = id;
  active.value = cur;
}
const onScroll = () => {
  if (!frame) frame = requestAnimationFrame(spy);
};
onMounted(() => window.addEventListener('scroll', onScroll, { passive: true }));
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  clearInterval(clock);
  window.removeEventListener('scroll', onScroll);
});
function jump(id: string) {
  active.value = id;
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">账号</h1>
        <span v-if="user" class="summary">{{ user.owner ? '站长' : user.role === 'admin' ? '管理员' : '成员' }} · 时区 <span class="mono">{{ user.timezone }}</span></span>
      </div>
      <MyTabs />
    </div>

    <p v-if="!user" class="empty">加载中…</p>
    <div v-else class="layout">
      <nav class="side" aria-label="账号设置">
        <div class="who">
          <span class="avatar title-serif" aria-hidden="true">{{ initial }}</span>
          <span class="who-text">
            <b>{{ user.displayName }}</b>
            <span class="mono">@{{ user.username }}</span>
          </span>
        </div>
        <div class="links">
          <a v-for="n in nav" :key="n.id" :href="`#${n.id}`" class="link-row" :class="{ on: active === n.id }" :aria-current="active === n.id ? 'location' : undefined" @click.prevent="jump(n.id)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="n.icon" /></svg>
            <span class="grow">{{ n.label }}</span>
            <span v-if="n.note" class="nav-note" :class="n.cls">{{ n.note }}</span>
          </a>
        </div>
      </nav>

      <div class="panels">
        <form id="profile" class="set-panel" aria-labelledby="h-profile" @submit.prevent="saveProfile">
          <div class="set-body">
            <div class="set-head">
              <h2 id="h-profile">资料 <span class="role" :class="{ admin: user.role === 'admin' }">{{ user.owner ? '站长' : user.role === 'admin' ? '管理员' : '成员' }}</span></h2>
            </div>
            <div class="fields two">
              <label class="field">
                用户名（登录用）
                <input v-model="profile.username" class="input mono" type="text" autocapitalize="none" spellcheck="false" autocomplete="username" required />
              </label>
              <label class="field">
                显示名
                <input v-model="profile.displayName" class="input" type="text" maxlength="20" :placeholder="profile.username" />
              </label>
            </div>
          </div>
          <div class="set-foot">
            <span v-if="notes.profile" class="msg" :class="notes.profile.ok ? 'ok' : 'bad'" role="status">{{ notes.profile.text }}</span>
            <span v-else class="msg">改了用户名，下次登录要用新的名字。显示名最多 20 个字，不填就显示用户名。</span>
            <button class="btn small" :class="{ primary: profileDirty }" type="submit" :disabled="busy.profile || !profileDirty">保存</button>
          </div>
        </form>

        <section id="tz" class="set-panel" aria-labelledby="h-tz">
          <div class="set-body">
            <div class="set-head">
              <h2 id="h-tz">时区</h2>
              <span>免打扰时段、每日汇总的推送时间、更新日历和观看统计按这个时区计算</span>
            </div>
            <div class="tz-row">
              <label class="field grow">
                选择时区
                <select v-model="tz" class="input">
                  <option value="">跟随服务器{{ serverTz ? `（${serverTz}）` : '' }}</option>
                  <option v-for="z in zones" :key="z" :value="z">{{ z }} · {{ offsetLabel(z) }}</option>
                </select>
              </label>
              <div class="clock" aria-live="polite">
                <span>按这个时区，现在是</span>
                <b class="mono">{{ nowIn }}</b>
              </div>
            </div>
          </div>
          <div class="set-foot">
            <span v-if="notes.tz" class="msg" :class="notes.tz.ok ? 'ok' : 'bad'" role="status">{{ notes.tz.text }}</span>
            <span v-else-if="tzDirty" class="msg warn">改成 {{ pickedTz }}，还没保存</span>
            <span v-else-if="browserTz === user.timezone" class="msg">这台设备的时区和当前设置一致。</span>
            <span v-else class="msg">这台设备在 <span class="mono">{{ browserTz }}</span>，和当前设置不一样。</span>
            <button v-if="browserTz !== pickedTz" class="btn small ghost" type="button" :disabled="busy.tz" @click="saveTz(browserTz)">改用这台设备的时区</button>
            <button class="btn small" :class="{ primary: tzDirty }" type="button" :disabled="busy.tz || !tzDirty" @click="saveTz(tz || null)">保存</button>
          </div>
        </section>

        <section id="library" class="set-panel" aria-labelledby="h-lib">
          <div class="set-body">
            <div class="set-head">
              <h2 id="h-lib">片库偏好</h2>
              <span>关掉的分类不会出现在首页、顶栏、搜索结果和全站更新日历；追的剧不受影响，只影响你自己</span>
            </div>
            <p v-if="!cats.length" class="faint small">加载中…</p>
            <fieldset v-else class="cats">
              <legend class="sr-only">显示的分类</legend>
              <label v-for="c in cats" :key="c.slug" class="cat" :class="{ off: hidden.includes(c.slug) }">
                <input
                  type="checkbox"
                  :checked="!hidden.includes(c.slug)"
                  :disabled="!hidden.includes(c.slug) && hidden.length >= cats.length - 1"
                  @change="toggleCat(c.slug, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ c.name }}</span>
              </label>
            </fieldset>
          </div>
          <div class="set-foot">
            <span v-if="notes.lib && !libDirty" class="msg" :class="notes.lib.ok ? 'ok' : 'bad'" role="status">{{ notes.lib.text }}</span>
            <span v-else-if="libDirty" class="msg warn">{{ hiddenNames.length ? `隐藏${hiddenNames.join('')}` : '全部显示' }}，还没保存</span>
            <span v-else-if="hiddenNames.length" class="msg">已隐藏{{ hiddenNames.join('') }}</span>
            <span v-else class="msg">所有分类都会显示。至少要留一个分类。</span>
            <button class="btn small" :class="{ primary: libDirty }" type="button" :disabled="busy.lib || !libDirty" @click="saveLib">保存</button>
          </div>
        </section>

        <form id="password" class="set-panel" aria-labelledby="h-pw" @submit.prevent="savePassword">
          <div class="set-body">
            <div class="set-head">
              <h2 id="h-pw">{{ openMode ? '设置密码' : '修改密码' }}</h2>
              <span v-if="openMode">现在是免密码模式，任何能打开网站的人都是站长。设置密码后访问需要登录，也可以邀请其他人注册。</span>
              <span v-else-if="usingSitePassword">你现在用环境变量 SITE_PASSWORD 登录。设置自己的密码后，SITE_PASSWORD 就不能再登录站长账号了。</span>
              <span v-else>修改后，除了这台设备，其他登录的设备都会退出</span>
            </div>
            <input type="text" class="sr-only" :value="user.username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
            <div class="fields three">
              <label v-if="needCurrent" class="field">
                {{ usingSitePassword ? '当前密码（SITE_PASSWORD）' : '当前密码' }}
                <input v-model="pw.current" class="input" type="password" autocomplete="current-password" required />
              </label>
              <label class="field">
                新密码
                <input v-model="pw.next" class="input" type="password" autocomplete="new-password" minlength="8" required aria-describedby="pw-strength" />
                <span class="meter" :class="`s${strength.n}`" aria-hidden="true"><i /><i /><i /><i /></span>
                <span id="pw-strength" class="hint">{{ strength.text }}</span>
              </label>
              <label class="field">
                再输一次新密码
                <input v-model="pw.next2" class="input" :class="{ invalid: pwMismatch }" type="password" autocomplete="new-password" required :aria-invalid="pwMismatch" />
                <span v-if="pwMismatch" class="hint bad">两次输入的新密码不一样</span>
              </label>
            </div>
          </div>
          <div class="set-foot">
            <span v-if="notes.pw" class="msg" :class="notes.pw.ok ? 'ok' : 'bad'" role="status">{{ notes.pw.text }}</span>
            <span v-else class="msg">{{ openMode ? '设置后用这个密码登录。' : '忘了当前密码？验证过的邮箱可以在登录页找回。' }}</span>
            <button class="btn small primary" type="submit" :disabled="busy.pw || pw.next.length < 8 || pw.next !== pw.next2">
              {{ openMode ? '设置密码' : '修改密码' }}
            </button>
          </div>
        </form>

        <TwoFactorCard v-if="!openMode" id="two-factor" :username="user.username" @status="tfa = $event" />
        <SessionsCard v-if="!openMode" id="sessions" @count="sessionCount = $event" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
h1 { margin: 0; font-size: 32px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-2); }
.small { font-size: 13px; }
.grow { flex: 1; min-width: 0; }

.layout { display: grid; grid-template-columns: 232px minmax(0, 860px); gap: 40px; align-items: start; }
.side { position: sticky; top: 88px; display: grid; gap: 2px; }
.who { display: flex; align-items: center; gap: 12px; padding: 4px 12px 18px; min-width: 0; }
.avatar { flex: none; width: 48px; height: 48px; border-radius: 999px; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent); display: grid; place-items: center; font-size: 20px; font-weight: 700; }
.who-text { display: grid; line-height: 1.35; min-width: 0; }
.who-text b { font-size: 16px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.who-text .mono { font-size: 12px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.links { display: grid; gap: 3px; }
.link-row { min-height: 40px; padding: 0 12px; border-radius: var(--radius); display: flex; align-items: center; gap: 10px; color: var(--text-2); transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.link-row:hover { color: var(--text); background: var(--surface); }
.link-row.on { background: var(--surface-2); color: var(--text); font-weight: 600; box-shadow: inset 3px 0 0 var(--accent), var(--rim); }
.nav-note { font-size: 12px; font-weight: 400; color: var(--text-3); white-space: nowrap; }
.nav-note.warn { color: var(--warn); }
.nav-note.ok { color: var(--ok-text); }

.panels { display: grid; gap: 24px; min-width: 0; }
.role { padding: 0 9px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); font-size: 11.5px; font-weight: 600; line-height: 22px; }
.role.admin { background: var(--accent-soft); color: var(--accent); }
.fields { display: grid; gap: 16px; }
.fields.two { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
.fields.three { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); align-items: start; }
.field { font-size: 13.5px; color: var(--text-2); }
.input.invalid { border-color: var(--bad); }
.hint { font-size: 12px; color: var(--text-3); }
.hint.bad { color: var(--bad-text); }
.meter { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.meter i { height: 4px; border-radius: 99px; background: var(--surface-3); transition: background-color var(--t-fast) var(--ease); }
.meter.s1 i:nth-child(-n + 1) { background: var(--bad); }
.meter.s2 i:nth-child(-n + 2) { background: var(--warn); }
.meter.s3 i:nth-child(-n + 3) { background: var(--accent); }
.meter.s4 i { background: var(--ok); }

.tz-row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
.tz-row .field { flex: 1 1 320px; }
.clock { padding: 9px 15px; border-radius: var(--radius); background: var(--bg); border: 1px solid var(--line-soft); display: grid; line-height: 1.35; }
.clock span { font-size: 12px; color: var(--text-3); }
.clock b { font-size: 18px; font-weight: 600; color: var(--accent); }

.cats { margin: 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.cat { height: 40px; padding: 0 14px 0 11px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface-2); color: var(--text); display: inline-flex; align-items: center; gap: 8px; font-size: 14px; cursor: pointer; transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.cat:hover { border-color: var(--line-strong); }
.cat input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
.cat.off { background: transparent; border-color: var(--line-soft); color: var(--text-3); }
.cat.off span { text-decoration: line-through; }
.cat:has(input:disabled) { cursor: not-allowed; }

@media (max-width: 860px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .side { position: static; }
  .who { padding: 0 0 8px; }
  .links { display: flex; gap: 6px; overflow-x: auto; margin: 0 -14px; padding: 0 14px 4px; scrollbar-width: none; }
  .link-row { flex: none; border: 1px solid var(--line); border-radius: 999px; min-height: 36px; }
  .link-row.on { border-color: transparent; }
  .link-row svg { display: none; }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
}
</style>
