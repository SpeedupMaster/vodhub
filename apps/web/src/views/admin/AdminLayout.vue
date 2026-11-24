<script setup lang="ts">
/**
 * 后台外框：左侧分组导航（每项带状态角标）、顶栏面包屑、Ctrl K 快速跳转。
 * 后台不显示前台顶栏；窄屏时侧边栏折成顶部一条，导航横向滚动。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import '../../admin.css';
import { adminStatus, collectTask, navBadges, refreshAdminStatus, until } from '../../lib/adminStatus.ts';
import { user } from '../../lib/session.ts';

const route = useRoute();
const router = useRouter();

const ICON = {
  dash: 'M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 7h6V4h-6z',
  film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
  src: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6zM9 12l2 2 4-4',
  users: 'M15 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 20v-1a4 4 0 0 0-3-3.9M15.5 4.1a3.5 3.5 0 0 1 0 6.8',
  sys: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
};

interface NavItem {
  to: string;
  name: string;
  label: string;
  icon: string;
  badge?: string;
}
const groups: { label: string; items: NavItem[] }[] = [
  { label: '概览', items: [{ to: '/admin', name: 'admin-dashboard', label: '仪表盘', icon: ICON.dash }] },
  {
    label: '内容',
    items: [
      { to: '/admin/videos', name: 'admin-videos', label: '影片与合并', icon: ICON.film, badge: 'videos' },
      { to: '/admin/sources', name: 'admin-sources', label: '采集源', icon: ICON.src, badge: 'sources' },
    ],
  },
  { label: '播放', items: [{ to: '/admin/ad-rules', name: 'admin-ad-rules', label: '去广告', icon: ICON.shield }] },
  {
    label: '站点',
    items: [
      { to: '/admin/users', name: 'admin-users', label: '用户与邀请码', icon: ICON.users },
      { to: '/admin/system', name: 'admin-system', label: '系统与备份', icon: ICON.sys, badge: 'system' },
    ],
  },
];

const pageTitle = computed(() => (route.meta.title as string | undefined) ?? '后台');
const openBreakers = computed(() => adminStatus.value?.kpis.sourcesOpen ?? 0);
const scheduler = computed(() => {
  const d = adminStatus.value;
  if (!d) return null;
  const t = collectTask.value;
  if (!d.schedulerOn) return { tone: 'off', text: '定时任务未启动', sub: 'RUN_SCHEDULER=false，可手动运行' };
  if (t?.running) return { tone: 'run', text: '正在增量采集', sub: '完成后自动刷新' };
  return { tone: 'ok', text: '定时任务运行中', sub: t ? `下次增量采集 · ${until(t.nextRunAt)}` : '' };
});

// 状态轮询：1 分钟一次；切换页面时也刷新一次，处理完的事项角标马上消失
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void refreshAdminStatus();
  timer = setInterval(() => void refreshAdminStatus(), 60_000);
  addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  removeEventListener('keydown', onKey);
});
watch(
  () => route.name,
  () => {
    void refreshAdminStatus();
    palette.value = false;
  },
);

// ---------- Ctrl K 快速跳转 ----------
const palette = ref(false);
const pq = ref('');
const pIndex = ref(0);
const pInput = ref<HTMLInputElement | null>(null);
const pButton = ref<HTMLButtonElement | null>(null);

interface Cmd {
  label: string;
  hint: string;
  go: () => void;
}
const STATIC_CMDS: { label: string; hint: string; to: string; keys: string }[] = [
  { label: '仪表盘', hint: '页面', to: '/admin', keys: 'dashboard yibiaopan ybp' },
  { label: '影片与合并', hint: '页面', to: '/admin/videos', keys: 'videos yingpian yp' },
  { label: '待确认合并', hint: '影片与合并', to: '/admin/videos?tab=merge', keys: 'merge hebing hb' },
  { label: '采集源', hint: '页面', to: '/admin/sources', keys: 'sources caijiyuan cjy' },
  { label: '去广告调试器', hint: '去广告', to: '/admin/ad-rules', keys: 'ads quguanggao qgg debug tiaoshi' },
  { label: '指纹库', hint: '去广告', to: '/admin/ad-rules', keys: 'fingerprint zhiwenku zwk' },
  { label: '用户与邀请码', hint: '页面', to: '/admin/users', keys: 'users yonghu yh invite yaoqingma yqm' },
  { label: '系统与备份', hint: '页面', to: '/admin/system', keys: 'system xitong xt' },
  { label: '数据库备份', hint: '系统与备份', to: '/admin/system', keys: 'backup beifen bf' },
  { label: '异地备份', hint: '系统与备份', to: '/admin/system', keys: 'offsite s3 webdav yidi yd' },
  { label: 'TMDB 元数据', hint: '系统与备份', to: '/admin/system', keys: 'tmdb' },
  { label: '邮件服务（SMTP）', hint: '系统与备份', to: '/admin/system', keys: 'smtp email youjian yj' },
  { label: '后台任务', hint: '系统与备份', to: '/admin/system', keys: 'tasks renwu rw' },
  { label: '返回前台', hint: '站点', to: '/', keys: 'home qiantai qt' },
];

const cmds = computed<Cmd[]>(() => {
  const q = pq.value.trim().toLowerCase();
  const go = (to: string) => () => void router.push(to);
  const list: Cmd[] = STATIC_CMDS.filter((c) => !q || c.label.toLowerCase().includes(q) || c.keys.includes(q)).map((c) => ({ label: c.label, hint: c.hint, go: go(c.to) }));
  for (const u of adminStatus.value?.uptime ?? []) {
    if (q && u.name.toLowerCase().includes(q)) list.push({ label: u.name, hint: '采集源', go: go(`/admin/sources?id=${u.sourceId}`) });
  }
  if (q) list.push({ label: `在影片里搜索「${pq.value.trim()}」`, hint: '影片与合并', go: go(`/admin/videos?q=${encodeURIComponent(pq.value.trim())}`) });
  return list.slice(0, 12);
});
watch(pq, () => (pIndex.value = 0));

async function openPalette() {
  pq.value = '';
  pIndex.value = 0;
  palette.value = true;
  await nextTick();
  pInput.value?.focus();
}
function closePalette() {
  palette.value = false;
  pButton.value?.focus();
}
function runCmd(c: Cmd | undefined) {
  if (!c) return;
  palette.value = false;
  c.go();
}
function onPaletteKey(e: KeyboardEvent) {
  const n = cmds.value.length;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    pIndex.value = n ? (pIndex.value + 1) % n : 0;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    pIndex.value = n ? (pIndex.value - 1 + n) % n : 0;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    runCmd(cmds.value[pIndex.value]);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closePalette();
  }
}
function onKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (palette.value) closePalette();
    else void openPalette();
  }
}
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
</script>

<template>
  <div class="admin shell">
    <aside class="side">
      <div class="brand-row">
        <RouterLink to="/" class="brand" title="返回前台">
          <span class="logo" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
          <span class="name">VodHub</span>
          <span class="tag">后台</span>
        </RouterLink>
      </div>
      <button ref="pButton" type="button" class="search" aria-haspopup="dialog" @click="openPalette">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" /></svg>
        <span class="ph">搜索影片、源、设置</span>
        <kbd>{{ isMac ? '⌘' : 'Ctrl' }} K</kbd>
      </button>
      <nav class="nav" aria-label="后台">
        <div v-for="g in groups" :key="g.label" class="group">
          <span class="glabel">{{ g.label }}</span>
          <RouterLink
            v-for="n in g.items"
            :key="n.to"
            :to="n.to"
            class="item"
            :class="{ on: route.name === n.name }"
            :aria-current="route.name === n.name ? 'page' : undefined"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="n.icon" /></svg>
            <span class="label">{{ n.label }}</span>
            <span v-if="n.badge && navBadges[n.badge]" class="nbadge" :class="navBadges[n.badge]!.tone">
              {{ navBadges[n.badge]!.count }}<span class="sr-only">{{ n.badge === 'videos' ? ' 条待确认' : ' 项待处理' }}</span>
            </span>
          </RouterLink>
        </div>
      </nav>
      <div class="foot">
        <div v-if="scheduler" class="sched" role="status">
          <span class="st"><i class="dot" :class="scheduler.tone"></i>{{ scheduler.text }}</span>
          <span v-if="scheduler.sub" class="faint">{{ scheduler.sub }}</span>
        </div>
        <div v-if="user" class="me">
          <span class="avatar" aria-hidden="true">{{ user.displayName.slice(0, 1).toUpperCase() }}</span>
          <span class="who">{{ user.displayName }}</span>
          <RouterLink to="/" class="back">前台</RouterLink>
        </div>
      </div>
    </aside>

    <div class="content">
      <header class="admin-top">
        <span class="crumb"><span class="faint">后台</span><span class="sep" aria-hidden="true">/</span><span>{{ pageTitle }}</span></span>
        <span class="spacer"></span>
        <RouterLink v-if="openBreakers" to="/admin/sources" class="alert-pill"><i class="dot bad"></i>{{ openBreakers }} 个源熔断中</RouterLink>
        <RouterLink to="/" class="front">返回前台 →</RouterLink>
      </header>
      <main class="body">
        <RouterView v-slot="{ Component }">
          <Transition name="page-fade" mode="out-in">
            <component :is="Component" />
          </Transition>
        </RouterView>
      </main>
    </div>

    <div v-if="palette" class="pal-back" @click.self="closePalette">
      <div class="pal" role="dialog" aria-modal="true" aria-label="快速跳转">
        <label class="pal-in">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" /></svg>
          <span class="sr-only">搜索页面、采集源或影片</span>
          <input
            ref="pInput"
            v-model="pq"
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
            :aria-activedescendant="cmds.length ? `pal-${pIndex}` : undefined"
            placeholder="页面、设置、采集源名，或输入片名搜索影片"
            @keydown="onPaletteKey"
          />
          <kbd>Esc</kbd>
        </label>
        <ul id="pal-list" class="pal-list" role="listbox">
          <li
            v-for="(c, i) in cmds"
            :id="`pal-${i}`"
            :key="c.label + c.hint"
            role="option"
            :aria-selected="i === pIndex"
            :class="{ on: i === pIndex }"
            @mousemove="pIndex = i"
            @click="runCmd(c)"
          >
            <span>{{ c.label }}</span><span class="faint">{{ c.hint }}</span>
          </li>
          <li v-if="!cmds.length" class="none faint">没有匹配的项</li>
        </ul>
        <p class="pal-foot faint"><kbd>↑</kbd> <kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 打开</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell { display: grid; grid-template-columns: 238px minmax(0, 1fr); min-height: 100vh; }
.side { position: sticky; top: 0; height: 100vh; overflow-y: auto; scrollbar-width: thin; box-sizing: border-box; background: var(--side); border-right: 1px solid var(--line-soft); padding: 16px 12px; display: flex; flex-direction: column; gap: 14px; }
.brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px; color: var(--text); }
.brand:hover { color: var(--text); }
.logo { width: 26px; height: 26px; border-radius: 7px; background: var(--accent); color: var(--accent-ink); display: grid; place-items: center; box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.25), 0 2px 8px rgb(242 166 59 / 0.24); }
.name { font-family: var(--serif); font-weight: 700; font-size: 17px; letter-spacing: -0.015em; }
.tag { font-size: 11px; color: var(--text-2); border: 1px solid var(--line); border-radius: 5px; padding: 0 6px; background: var(--surface); }
.search { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 10px; border-radius: var(--r-sm); border: 1px solid var(--line); background: var(--bg); color: var(--text-3); font: inherit; font-size: 13px; cursor: pointer; text-align: left; transition: border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
.search:hover { border-color: var(--line-strong); color: var(--text-2); background: var(--surface); }
.search .ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav { display: grid; gap: 14px; }
.group { display: grid; gap: 2px; }
.glabel { padding: 0 10px 4px; font-size: 11px; letter-spacing: 0.06em; color: var(--text-3); }
.item { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 10px; border-radius: var(--r-sm); color: var(--text-2); transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.item:hover { background: var(--surface); color: var(--text); }
.item.on { background: var(--surface-2); color: var(--text); font-weight: 600; box-shadow: inset 3px 0 0 var(--accent), var(--rim); }
.item.on svg { color: var(--accent); }
.item .label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nbadge { font-family: var(--mono); font-size: 11px; font-weight: 700; min-width: 20px; text-align: center; padding: 0 6px; border-radius: 999px; }
.nbadge.warn { background: var(--tint-warn); color: var(--warn); }
.nbadge.bad { background: var(--tint-bad); color: var(--bad-text); }
.foot { margin-top: auto; display: grid; gap: 10px; }
.sched { display: grid; gap: 2px; padding: 11px 12px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line-soft); font-size: 12px; }
.sched .st { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 13px; font-weight: 500; }
.me { display: flex; align-items: center; gap: 10px; padding: 0 6px; font-size: 13px; }
.avatar { width: 28px; height: 28px; flex: none; border-radius: 50%; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent); display: grid; place-items: center; font-weight: 700; font-size: 12.5px; }
.who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.back { color: var(--text-3); font-size: 12px; display: inline-flex; align-items: center; min-height: 32px; }
.back:hover { color: var(--accent); }

.content { min-width: 0; display: flex; flex-direction: column; }
.admin-top { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 12px; min-height: 54px; padding: 0 30px; background: rgb(12 11 10 / 0.84); backdrop-filter: blur(14px); border-bottom: 1px solid var(--line-soft); }
.crumb { display: flex; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; font-size: 13.5px; }
.sep { color: var(--text-3); opacity: 0.45; }
.spacer { flex: 1; }
.alert-pill { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 11px; border-radius: 999px; background: var(--tint-bad); color: var(--bad-text); font-size: 12px; font-weight: 500; white-space: nowrap; }
.alert-pill:hover { color: var(--bad-text); filter: brightness(1.12); }
.front { color: var(--text-2); font-size: 13px; white-space: nowrap; }
.front:hover { color: var(--accent); }
.body { min-width: 0; }

/* 窄屏：侧边栏变成顶部一条，导航横向滚动 */
@media (max-width: 900px) {
  .shell { grid-template-columns: minmax(0, 1fr); }
  .side { position: static; height: auto; overflow: visible; border-right: 0; border-bottom: 1px solid var(--line-soft); padding: 10px 14px; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; }
  .search .ph, .search kbd { display: none; }
  .search { justify-self: end; width: 44px; height: 44px; justify-content: center; padding: 0; }
  .nav { grid-column: 1 / -1; display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin: 0 -14px; padding: 0 14px; }
  .group { display: contents; }
  .glabel { display: none; }
  .item { flex: none; min-height: 36px; border: 1px solid var(--line-soft); border-radius: 999px; padding: 0 13px; }
  .item svg { display: none; }
  .item.on { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); box-shadow: none; }
  .foot { display: none; }
  .admin-top { position: static; padding: 0 14px; }
  .front { display: none; }
}

/* ---------- 快速跳转 ---------- */
.pal-back { position: fixed; inset: 0; z-index: 70; background: rgb(0 0 0 / 0.62); backdrop-filter: blur(6px); display: flex; justify-content: center; align-items: flex-start; padding: 12vh 16px 16px; }
.pal { width: min(560px, 100%); background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); overflow: hidden; }
.pal-in { display: flex; align-items: center; gap: 10px; padding: 0 16px; border-bottom: 1px solid var(--line-soft); color: var(--text-3); }
.pal-in input { flex: 1; min-width: 0; min-height: 52px; border: 0; outline: none; background: none; color: var(--text); font: inherit; font-size: 15px; }
.pal-list { list-style: none; margin: 0; padding: 6px; max-height: min(420px, 60vh); overflow-y: auto; }
.pal-list li { display: flex; justify-content: space-between; align-items: center; gap: 12px; min-height: 40px; padding: 0 12px; border-radius: var(--r-sm); cursor: pointer; transition: background-color var(--t-fast) var(--ease); }
.pal-list li.on { background: var(--surface-2); color: var(--accent); }
.pal-list li .faint { font-size: 12px; }
.pal-list li.none { cursor: default; justify-content: center; }
.pal-foot { margin: 0; padding: 9px 16px; border-top: 1px solid var(--line-soft); font-size: 12px; }
</style>
