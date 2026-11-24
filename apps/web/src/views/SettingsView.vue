<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { NotificationItem, NotifyPrefs, PushChannelInfo, PushChannelKind, PushSetup } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { api } from '../api.ts';
import { ago } from '../lib/time.ts';
import { isAdmin } from '../lib/session.ts';
import { currentEndpoint, disableWebPush, enableWebPush, pushSupported } from '../lib/webpush.ts';

const setup = ref<PushSetup | null>(null);
const prefs = ref<NotifyPrefs | null>(null);
const recent = ref<NotificationItem[] | null>(null);
const error = ref('');
const saved = ref(false);
const saving = ref(false);
/** 每个渠道自己的提示（测试结果 / 错误） */
const notes = reactive<Record<string, { ok: boolean; text: string } | undefined>>({});
const busy = reactive<Record<string, boolean>>({});
const urls = reactive({ bark: '', webhook: '' });
/** 邮箱验证码输入框（按渠道 id） */
const codes = reactive<Record<number, string>>({});
const emailAddr = ref('');
const tgToken = ref('');
const tgBind = ref<{ code: string; link: string } | null>(null);
const thisEndpoint = ref<string | null>(null);
const canPush = pushSupported();

async function load() {
  try {
    setup.value = await api.push.setup();
    prefs.value = { ...setup.value.prefs };
    thisEndpoint.value = await currentEndpoint().catch(() => null);
  } catch (e) {
    error.value = (e as Error).message;
  }
  loadRecent();
}
async function loadRecent() {
  try {
    recent.value = (await api.notifications()).items.slice(0, 5);
  } catch {
    recent.value = [];
  }
}
onMounted(load);

async function refreshChannels() {
  try {
    const fresh = await api.push.setup();
    if (setup.value) setup.value = { ...fresh, prefs: setup.value.prefs };
    thisEndpoint.value = await currentEndpoint().catch(() => null);
  } catch {
    // 保持原样
  }
}

const byKind = (k: PushChannelKind) => setup.value?.channels.filter((c) => c.kind === k) ?? [];

async function act(key: string, fn: () => Promise<string | void>, reload = true) {
  busy[key] = true;
  notes[key] = undefined;
  try {
    const msg = await fn();
    if (msg) notes[key] = { ok: true, text: msg };
  } catch (e) {
    notes[key] = { ok: false, text: (e as Error).message };
  } finally {
    // 失败时也刷新：渠道的“上次失败”状态要更新；未保存的推送规则不受影响
    if (reload) await refreshChannels();
    busy[key] = false;
  }
}

const testInbox = () => act('inbox', async () => (await api.push.testInbox(), '已发送，去“我的追剧”的通知里看看'), false);

function testChannel(c: PushChannelInfo) {
  return act(`ch${c.id}`, async () => {
    const r = await api.push.testChannel(c.id);
    if (!r.ok) throw new Error(r.error ?? '发送失败');
    return '测试消息已发送';
  });
}

/** 站内信 + 所有启用的渠道各发一条 */
const usable = computed(() => setup.value?.channels.filter((c) => c.enabled && c.verified && (c.kind !== 'email' || setup.value?.email.configured)) ?? []);
const testAll = () =>
  act('all', async () => {
    await api.push.testInbox();
    const fails: string[] = [];
    for (const c of usable.value) {
      const r = await api.push.testChannel(c.id).catch((e: Error) => ({ ok: false, error: e.message }));
      if (!r.ok) fails.push(c.kind === 'webpush' ? c.name : CH_NAME[c.kind]);
    }
    if (fails.length) throw new Error(`${fails.join('、')} 发送失败，看下面各渠道的状态`);
    return usable.value.length ? `已发到站内信和 ${usable.value.length} 个渠道` : '已发到站内信（还没有其他渠道）';
  });

const toggleChannel = (c: PushChannelInfo) => act(`ch${c.id}`, async () => void (await api.push.updateChannel(c.id, { enabled: !c.enabled })));

function removeChannel(c: PushChannelInfo) {
  if (!confirm(`删除推送渠道“${c.kind === 'webpush' ? c.name : c.summary}”？`)) return;
  return act(`ch${c.id}`, async () => void (await api.push.deleteChannel(c.id)));
}

const addUrl = (kind: 'bark' | 'webhook') =>
  act(kind, async () => {
    await api.push.addChannel(kind, urls[kind]);
    urls[kind] = '';
    return '已添加，可以点“测试”试试';
  });

const addEmail = () =>
  act('email', async () => {
    const c = await api.push.addEmail(emailAddr.value);
    emailAddr.value = '';
    if (c.verified) return '这个邮箱已经验证过了';
    return c.lastError ? undefined : '验证码已发到这个邮箱，填进下面的输入框完成验证';
  });

const verifyEmail = (c: PushChannelInfo) =>
  act(`ch${c.id}`, async () => {
    await api.push.verifyEmail(c.id, (codes[c.id] ?? '').trim());
    codes[c.id] = '';
    return '验证成功：可以收到邮件提醒，也可以用它找回密码';
  });

const resendEmail = (c: PushChannelInfo) => act(`ch${c.id}`, async () => (await api.push.resendEmail(c.id), '已重新发送验证码'));

const enablePush = () =>
  act('webpush', async () => {
    await enableWebPush(setup.value!.webpush.publicKey);
    return '这台设备已开启浏览器推送';
  });

const disablePush = () =>
  act('webpush', async () => {
    await disableWebPush();
    return '这台设备已关闭浏览器推送';
  });

const saveToken = (token: string | null) =>
  act('telegram', async () => {
    const r = await api.push.setTelegramToken(token);
    tgToken.value = '';
    return r.configured ? `已连接 @${r.botUsername}` : '已移除 Bot';
  });

const startBind = () =>
  act(
    'telegram',
    async () => {
      tgBind.value = await api.push.telegramBind();
    },
    false,
  );

const finishBind = () =>
  act('telegram', async () => {
    await api.push.telegramFinish();
    tgBind.value = null;
    return '绑定成功，Telegram 里应该收到了一条确认消息';
  });

// ---------------------------------------------------------------- 推送规则（底部保存栏）

const ALL_RULES = [
  { key: 'finishedAlert', label: '完结提醒', hint: '追的剧完结时提醒：已完结，可以一口气看完了', admin: false },
  { key: 'onlineAlert', label: '预约上线提醒', hint: '预约的片名被收录时提醒，并自动加入追剧', admin: false },
  { key: 'lineAlert', label: '线路异常提醒', hint: '采集源熔断（连续失败被暂停）和恢复时提醒', admin: true },
  { key: 'systemAlert', label: '系统告警', hint: '采集、备份、TMDB 等后台任务失败和恢复时提醒', admin: true },
] as const;
const RULES = computed(() => ALL_RULES.filter((r) => !r.admin || isAdmin.value));

/** 改了哪些（用来写保存栏的提示） */
const changes = computed(() => {
  const a = prefs.value;
  const b = setup.value?.prefs;
  if (!a || !b) return [];
  const out: string[] = [];
  if (a.mode !== b.mode || (a.mode === 'digest' && a.digestTime !== b.digestTime)) out.push('推送方式');
  if (a.quietEnabled !== b.quietEnabled || (a.quietEnabled && (a.quietStart !== b.quietStart || a.quietEnd !== b.quietEnd))) out.push('免打扰时段');
  for (const r of ALL_RULES) if (a[r.key] !== b[r.key]) out.push(r.label);
  return out;
});
const dirty = computed(() => changes.value.length > 0);

async function save() {
  if (!prefs.value) return;
  saving.value = true;
  saved.value = false;
  error.value = '';
  try {
    prefs.value = await api.push.savePrefs(prefs.value);
    if (setup.value) setup.value.prefs = { ...prefs.value };
    saved.value = true;
    setTimeout(() => (saved.value = false), 2500);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

function reset() {
  if (setup.value) prefs.value = { ...setup.value.prefs };
  error.value = '';
}

onBeforeRouteLeave(() => !dirty.value || confirm('推送规则还没保存，离开会丢掉这些改动。'));
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) e.preventDefault();
};
onMounted(() => window.addEventListener('beforeunload', beforeUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));

// ---------------------------------------------------------------- 免打扰时间轴

const toMin = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const nowMin = ref(0);
function tick() {
  const tz = setup.value?.timezone;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz || undefined }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    nowMin.value = h * 60 + m;
  } catch {
    const d = new Date();
    nowMin.value = d.getHours() * 60 + d.getMinutes();
  }
}
tick();
const clock = setInterval(tick, 30_000);
onBeforeUnmount(() => clearInterval(clock));

const DAY = 1440;
/** 色块里放标签的位置：放在中间；“现在”的竖线挡住时挪到竖线两边较宽的那一侧，放不下就不放 */
function labelAt(seg: { from: number; to: number }, min: number): number | null {
  const mid = (seg.from + seg.to) / 2;
  const n = nowMin.value;
  if (Math.abs(n - mid) >= 90 || n <= seg.from || n >= seg.to) return seg.to - seg.from >= min ? mid : null;
  const left = { from: seg.from, to: n - 20 };
  const right = { from: n + 20, to: seg.to };
  const side = left.to - left.from >= right.to - right.from ? left : right;
  return side.to - side.from >= min * 0.6 ? (side.from + side.to) / 2 : null;
}
const quiet = computed(() => {
  const p = prefs.value;
  if (!p) return null;
  const s = toMin(p.quietStart);
  const e = toMin(p.quietEnd);
  const len = (e - s + DAY) % DAY || DAY;
  /** 时间轴上的免打扰色块（跨零点时是两段） */
  const bands = s < e ? [{ from: s, to: e }] : [{ from: 0, to: e }, { from: s, to: DAY }].filter((b) => b.to > b.from);
  const inQuiet = s < e ? nowMin.value >= s && nowMin.value < e : nowMin.value >= s || nowMin.value < e;
  // “正常推送”标签放在最长的一段空档中间
  const gaps = s < e ? [{ from: 0, to: s }, { from: e, to: DAY }] : [{ from: e, to: s }];
  const gap = gaps.sort((a, b) => b.to - b.from - (a.to - a.from))[0]!;
  const longest = bands.sort((a, b) => b.to - b.from - (a.to - a.from))[0]!;
  const h = Math.floor(len / 60);
  const m = len % 60;
  return {
    bands,
    crosses: e <= s,
    lenText: `共 ${h ? `${h} 小时` : ''}${m ? ` ${m} 分` : ''}`.replace('共  ', '共 '),
    inQuiet,
    quietLabel: labelAt(longest, 150),
    normalLabel: labelAt(gap, 180),
  };
});
const pctOf = (min: number) => `${(min / DAY) * 100}%`;
const nowText = computed(() => `${String(Math.floor(nowMin.value / 60)).padStart(2, '0')}:${String(nowMin.value % 60).padStart(2, '0')}`);

// ---------------------------------------------------------------- 渠道显示

const CH_NAME: Record<PushChannelKind, string> = { webpush: '浏览器推送', telegram: 'Telegram', bark: 'Bark', webhook: 'Webhook', email: '邮件' };
const OKC = 'ok';
function state(c: PushChannelInfo) {
  if (!c.verified) return { cls: 'warn', text: c.lastError ? `待验证 · ${c.lastError}` : '待验证：输入邮件里的 6 位验证码' };
  if (!c.enabled) return { cls: 'muted', text: '已停用' };
  if (c.lastError) return { cls: 'warn', text: `上次推送失败 · ${c.lastError}` };
  if (c.lastOkAt) return { cls: OKC, text: `正常 · ${ago(c.lastOkAt)}送达` };
  return { cls: 'muted', text: '已添加，还没推送过' };
}
function countState(kind: 'bark' | 'webhook' | 'email', unit: string) {
  const list = byKind(kind);
  if (!list.length) return { cls: 'muted', text: '未添加' };
  const on = list.filter((c) => c.enabled).length;
  return { cls: on ? OKC : 'muted', text: `${list.length} 个${unit}${on ? '' : ' · 已停用'}` };
}
const webpushState = computed(() => {
  const n = byKind('webpush').length;
  if (!n) return { cls: 'muted', text: canPush ? '未开启' : '当前浏览器不支持' };
  return { cls: byKind('webpush').some((c) => c.lastError) ? 'warn' : OKC, text: `${n} 台设备` };
});
const tgState = computed(() => {
  if (byKind('telegram').length) return { cls: OKC, text: '已绑定' };
  if (setup.value?.telegram.configured) return { cls: 'muted', text: '未绑定' };
  return { cls: 'muted', text: '站长未配置 Bot' };
});
const emailState = computed(() => (setup.value?.email.configured || byKind('email').length ? countState('email', '邮箱') : { cls: 'muted', text: '站长未配置邮件服务' }));
const inUse = computed(() => 1 + new Set(usable.value.map((c) => c.kind)).size);
const headLine = computed(() => {
  const p = setup.value?.prefs;
  if (!p) return '';
  return [`${inUse.value} 个渠道在用`, p.mode === 'digest' ? `每天 ${p.digestTime} 汇总` : '实时推送', p.quietEnabled ? `${p.quietStart}–${p.quietEnd} 免打扰` : ''].filter(Boolean).join(' · ');
});

// ---------------------------------------------------------------- 最近的推送

function via(n: NotificationItem) {
  if (n.push === 'pending') return [{ cls: 'wait', text: setup.value?.prefs.mode === 'digest' ? '等每日汇总' : '等免打扰结束' }];
  if (n.push === 'skipped') return [{ cls: 'muted', text: '只在站内信' }];
  if (!n.deliveredVia.length) return [{ cls: 'muted', text: '只在站内信' }];
  return n.deliveredVia.map((v) => ({ cls: 'ok', text: `${v} ✓` }));
}
</script>

<template>
  <div class="container page" :class="{ 'has-bar': dirty || saved }">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">推送设置</h1>
        <span v-if="setup" class="summary">{{ headLine }}</span>
      </div>
      <MyTabs />
    </div>

    <p v-if="error && !setup" class="error-box">{{ error }}</p>
    <p v-else-if="!setup || !prefs" class="empty">加载中…</p>
    <div v-else class="layout">
      <div class="main">
        <!-- 什么时候推送 -->
        <section class="block" aria-labelledby="h-rules">
          <div class="block-head">
            <h2 id="h-rules">什么时候推送</h2>
            <span>追的剧出了新集、完结、预约上线时，按这里的规则发到下面所有启用的渠道</span>
          </div>

          <fieldset class="modes">
            <legend class="sr-only">推送方式</legend>
            <label class="mode" :class="{ on: prefs.mode === 'realtime' }">
              <input v-model="prefs.mode" type="radio" name="mode" value="realtime" />
              <span class="mode-text">
                <b>实时推送</b>
                <span>确认新集能播放后马上推送；10 分钟内多个片源的同一次更新只推一次。</span>
              </span>
            </label>
            <label class="mode" :class="{ on: prefs.mode === 'digest' }">
              <input v-model="prefs.mode" type="radio" name="mode" value="digest" />
              <span class="mode-text">
                <b>每日汇总</b>
                <span>每天固定时间推一条，列出这段时间的全部更新。线路异常仍然实时提醒。</span>
                <span v-if="prefs.mode === 'digest'" class="time-row">
                  <span>每天</span>
                  <input id="digest-time" v-model="prefs.digestTime" type="time" class="time" aria-label="每日汇总的推送时间" required />
                  <span>推送</span>
                </span>
              </span>
            </label>
          </fieldset>

          <div class="box quiet">
            <div class="quiet-head">
              <span class="quiet-text">
                <b>免打扰时段</b>
                <span>
                  这段时间的提醒先攒着，结束后合并成一条推送；站内信照常。按 <span class="mono tz">{{ setup.timezone }}</span> 计算，可以在
                  <RouterLink to="/account" class="link">账号</RouterLink> 里修改。
                </span>
              </span>
              <button type="button" role="switch" class="switch" :aria-checked="prefs.quietEnabled" aria-label="免打扰时段" @click="prefs.quietEnabled = !prefs.quietEnabled">
                <span />
              </button>
            </div>
            <template v-if="prefs.quietEnabled && quiet">
              <div class="time-row">
                <label for="qs">从</label>
                <input id="qs" v-model="prefs.quietStart" type="time" class="time" required />
                <label for="qe">{{ quiet.crosses ? '到第二天' : '到' }}</label>
                <input id="qe" v-model="prefs.quietEnd" type="time" class="time" required />
                <span class="faint">{{ quiet.lenText }}</span>
              </div>
              <div
                class="timeline"
                role="img"
                :aria-label="`一天 24 小时里，${prefs.quietStart} 到${quiet.crosses ? '第二天 ' : ' '}${prefs.quietEnd} 免打扰，现在 ${nowText} ${quiet.inQuiet ? '处在免打扰时段' : '会实时推送'}`"
              >
                <div class="track">
                  <span v-for="(b, i) in quiet.bands" :key="i" class="band" :style="{ left: pctOf(b.from), width: pctOf(b.to - b.from) }" />
                  <span v-if="quiet.quietLabel !== null" class="tl-label q" :style="{ left: pctOf(quiet.quietLabel) }">免打扰</span>
                  <span v-if="quiet.normalLabel !== null" class="tl-label n" :style="{ left: pctOf(quiet.normalLabel) }">正常推送</span>
                  <span class="now" :style="{ left: pctOf(nowMin) }" />
                </div>
                <div class="ticks mono" aria-hidden="true">
                  <span style="left: 0" :class="{ hide: nowMin < 100 }">0:00</span>
                  <span v-for="h in [6, 12, 18]" :key="h" class="mid" :style="{ left: pctOf(h * 60) }" :class="{ hide: Math.abs(nowMin - h * 60) < 90 }">{{ h }}:00</span>
                  <span class="mid now-t" :style="{ left: pctOf(nowMin) }">现在 {{ nowText }}</span>
                  <span style="right: 0" :class="{ hide: nowMin > DAY - 150 }">24:00</span>
                </div>
              </div>
            </template>
          </div>

          <ul class="box rules">
            <li v-for="r in RULES" :key="r.key" class="rule">
              <span class="rule-text">
                <span class="rule-name">
                  <b>{{ r.label }}</b>
                  <span v-if="r.admin" class="admin">管理员</span>
                </span>
                <span>{{ r.hint }}</span>
              </span>
              <button type="button" role="switch" class="switch" :aria-checked="prefs[r.key]" :aria-label="r.label" @click="prefs[r.key] = !prefs[r.key]">
                <span />
              </button>
            </li>
          </ul>
        </section>

        <!-- 推送到哪里 -->
        <section class="block" aria-labelledby="h-ch">
          <div class="block-head">
            <h2 id="h-ch">推送到哪里</h2>
            <span>同一条提醒会同时发到所有启用的渠道；站内信始终保留一份</span>
          </div>
          <p v-if="!setup.publicUrl" class="notice">
            服务器没有设置 <code>PUBLIC_URL</code>：Telegram / Bark / Webhook 的消息里不会带链接（浏览器推送不受影响）。
          </p>

          <ul class="box channels">
            <!-- 站内信 -->
            <li class="ch">
              <div class="ch-row">
                <span class="mark accent" aria-hidden="true">信</span>
                <span class="ch-text">
                  <span class="ch-name"><b>站内信</b><span class="state ok">始终开启</span></span>
                  <span class="desc">所有提醒都会出现在「我的追剧」的通知栏，顶栏显示未读数</span>
                </span>
                <span class="ch-ops">
                  <button type="button" class="btn small" :disabled="busy.inbox" @click="testInbox">发送测试</button>
                </span>
              </div>
              <p v-if="notes.inbox" class="note" :class="notes.inbox.ok ? 'ok' : 'bad'" role="status">{{ notes.inbox.text }}</p>
            </li>

            <!-- 浏览器推送 -->
            <li class="ch">
              <div class="ch-row">
                <span class="mark" aria-hidden="true">PC</span>
                <span class="ch-text">
                  <span class="ch-name"><b>浏览器推送</b><span class="state" :class="webpushState.cls">{{ webpushState.text }}</span></span>
                  <span class="desc">
                    电脑和安卓浏览器直接可用；iPhone 要先添加到主屏幕。
                    <template v-if="!canPush">当前浏览器或连接不支持（需要 HTTPS 访问）。</template>
                  </span>
                </span>
                <span class="ch-ops">
                  <button v-if="canPush && !thisEndpoint" type="button" class="btn small primary" :disabled="busy.webpush" @click="enablePush">在这台设备开启</button>
                  <button v-else-if="canPush" type="button" class="btn small" :disabled="busy.webpush" @click="disablePush">关闭这台设备</button>
                </span>
              </div>
              <ul v-if="byKind('webpush').length" class="items">
                <li v-for="c in byKind('webpush')" :key="c.id">
                  <span class="item-main">
                    <span class="item-name">{{ c.name }}</span>
                    <span class="item-state" :class="state(c).cls">{{ state(c).text }}</span>
                  </span>
                  <button type="button" class="op" :disabled="busy[`ch${c.id}`]" :aria-label="`给 ${c.name} 发测试`" @click="testChannel(c)">测试</button>
                  <button type="button" class="op danger" :aria-label="`删除设备 ${c.name}`" @click="removeChannel(c)">删除</button>
                  <p v-if="notes[`ch${c.id}`]" class="note full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
                </li>
              </ul>
              <p v-if="notes.webpush" class="note" :class="notes.webpush.ok ? 'ok' : 'bad'" role="status">{{ notes.webpush.text }}</p>
            </li>

            <!-- Telegram -->
            <li class="ch">
              <div class="ch-row">
                <span class="mark blue" aria-hidden="true">TG</span>
                <span class="ch-text">
                  <span class="ch-name"><b>Telegram</b><span class="state" :class="tgState.cls">{{ tgState.text }}</span></span>
                  <span v-if="setup.telegram.configured" class="desc">通过站长配置的 @{{ setup.telegram.botUsername }} 发送</span>
                  <span v-else-if="isAdmin" class="desc">在 Telegram 找 @BotFather 创建一个 Bot，把它给的 Token 填在下面（加密保存，全站共用，只需配置一次）</span>
                  <span v-else class="desc">站长配置好 Telegram Bot 之后就可以在这里绑定</span>
                </span>
                <span v-if="setup.telegram.configured && !tgBind" class="ch-ops">
                  <button v-if="isAdmin" type="button" class="btn small ghost" :disabled="busy.telegram" @click="saveToken(null)">更换 Bot</button>
                  <button type="button" class="btn small" :class="{ primary: !byKind('telegram').length }" :disabled="busy.telegram" @click="startBind">
                    {{ byKind('telegram').length ? '再绑定一个' : '绑定 Telegram' }}
                  </button>
                </span>
              </div>
              <form v-if="!setup.telegram.configured && isAdmin" class="add" @submit.prevent="saveToken(tgToken)">
                <label class="sr-only" for="tg-token">Bot Token</label>
                <input id="tg-token" v-model="tgToken" class="field mono" placeholder="123456:ABC-DEF…" autocomplete="off" spellcheck="false" />
                <button class="add-btn" type="submit" :disabled="!tgToken.trim() || busy.telegram">连接</button>
              </form>
              <div v-if="tgBind" class="bind">
                <p>
                  1. 打开 <a :href="tgBind.link" target="_blank" rel="noopener" class="link">@{{ setup.telegram.botUsername }}</a> 并点“开始”（或发送 <code>/start {{ tgBind.code }}</code>）<br />
                  2. 回到这里点“完成绑定”。绑定码 15 分钟内有效。
                </p>
                <div class="bind-ops">
                  <a :href="tgBind.link" target="_blank" rel="noopener" class="btn small">打开 Telegram</a>
                  <button type="button" class="btn small primary" :disabled="busy.telegram" @click="finishBind">完成绑定</button>
                </div>
              </div>
              <ul v-if="byKind('telegram').length" class="items">
                <li v-for="c in byKind('telegram')" :key="c.id">
                  <span class="item-main">
                    <span class="item-name">{{ c.summary }}</span>
                    <span class="item-state" :class="state(c).cls">{{ state(c).text }}</span>
                  </span>
                  <button type="button" class="op" :disabled="busy[`ch${c.id}`]" :aria-label="`给 ${c.summary} 发测试`" @click="testChannel(c)">测试</button>
                  <button type="button" class="op danger" :aria-label="`解除绑定 ${c.summary}`" @click="removeChannel(c)">解绑</button>
                  <p v-if="notes[`ch${c.id}`]" class="note full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
                </li>
              </ul>
              <p v-if="notes.telegram" class="note" :class="notes.telegram.ok ? 'ok' : 'bad'" role="status">{{ notes.telegram.text }}</p>
            </li>

            <!-- Bark / Webhook -->
            <li v-for="kind in (['bark', 'webhook'] as const)" :key="kind" class="ch">
              <div class="ch-row">
                <span class="mark" aria-hidden="true">{{ kind === 'bark' ? 'B' : '{ }' }}</span>
                <span class="ch-text">
                  <span class="ch-name"><b>{{ CH_NAME[kind] }}</b><span class="state" :class="countState(kind, '地址').cls">{{ countState(kind, '地址').text }}</span></span>
                  <span v-if="kind === 'bark'" class="desc">在 iPhone 的 Bark App 里复制推送地址，形如 https://api.day.app/你的Key</span>
                  <span v-else class="desc">企业微信 / 钉钉 / 飞书群机器人、Server酱、PushPlus；地址里可用 <code>{title}</code> <code>{body}</code> <code>{url}</code> 占位符（GET），否则 POST JSON</span>
                </span>
              </div>
              <ul v-if="byKind(kind).length" class="items">
                <li v-for="c in byKind(kind)" :key="c.id">
                  <span class="item-main">
                    <span class="item-name mono" :class="{ off: !c.enabled }">{{ c.summary }}</span>
                    <span class="item-state" :class="state(c).cls">{{ state(c).text }}</span>
                  </span>
                  <button v-if="c.enabled" type="button" class="op" :disabled="busy[`ch${c.id}`]" :aria-label="`给 ${c.summary} 发测试`" @click="testChannel(c)">测试</button>
                  <button type="button" class="op" :aria-pressed="c.enabled" :aria-label="`${c.enabled ? '停用' : '启用'} ${c.summary}`" @click="toggleChannel(c)">{{ c.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="op danger" :aria-label="`删除 ${c.summary}`" @click="removeChannel(c)">删除</button>
                  <p v-if="notes[`ch${c.id}`]" class="note full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
                </li>
              </ul>
              <form class="add" @submit.prevent="addUrl(kind)">
                <label class="sr-only" :for="`url-${kind}`">{{ kind === 'bark' ? 'Bark 推送地址' : 'Webhook 地址' }}</label>
                <input :id="`url-${kind}`" v-model="urls[kind]" class="field mono" :placeholder="kind === 'bark' ? 'https://api.day.app/…' : 'https://…'" autocomplete="off" spellcheck="false" />
                <button class="add-btn" type="submit" :disabled="!urls[kind].trim() || busy[kind]">添加</button>
              </form>
              <p v-if="notes[kind]" class="note" :class="notes[kind]!.ok ? 'ok' : 'bad'" role="status">{{ notes[kind]!.text }}</p>
            </li>

            <!-- 邮件 -->
            <li class="ch" :class="{ dim: !setup.email.configured && !byKind('email').length }">
              <div class="ch-row">
                <span class="mark" aria-hidden="true">@</span>
                <span class="ch-text">
                  <span class="ch-name"><b>邮件</b><span class="state" :class="emailState.cls">{{ emailState.text }}</span></span>
                  <span v-if="!setup.email.configured" class="desc">
                    <template v-if="isAdmin">在后台 <RouterLink to="/admin/system" class="link">系统与备份</RouterLink> 里配置 SMTP 后可以添加邮箱，验证过的邮箱也能用来找回密码</template>
                    <template v-else>站长配置好邮件服务（SMTP）之后就可以添加邮箱，验证过的邮箱也能用来找回密码</template>
                  </span>
                  <span v-else class="desc">适合不常用手机推送的人；每日汇总模式下每天最多一封。验证过的邮箱也能用来找回密码</span>
                </span>
              </div>
              <ul v-if="byKind('email').length" class="items">
                <li v-for="c in byKind('email')" :key="c.id">
                  <span class="item-main">
                    <span class="item-name" :class="{ off: !c.enabled }">{{ c.summary }}</span>
                    <span class="item-state" :class="state(c).cls">{{ state(c).text }}</span>
                  </span>
                  <form v-if="!c.verified" class="verify" @submit.prevent="verifyEmail(c)">
                    <label class="sr-only" :for="`code-${c.id}`">{{ c.summary }} 的验证码</label>
                    <input :id="`code-${c.id}`" v-model="codes[c.id]" class="field code mono" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="验证码" />
                    <button type="submit" class="op" :disabled="busy[`ch${c.id}`] || (codes[c.id] ?? '').trim().length !== 6">验证</button>
                    <button type="button" class="op" :disabled="busy[`ch${c.id}`] || !setup.email.configured" @click="resendEmail(c)">重新发送</button>
                  </form>
                  <template v-else>
                    <button v-if="c.enabled" type="button" class="op" :disabled="busy[`ch${c.id}`] || !setup.email.configured" :aria-label="`给 ${c.summary} 发测试`" @click="testChannel(c)">测试</button>
                    <button type="button" class="op" :aria-pressed="c.enabled" :aria-label="`${c.enabled ? '停用' : '启用'} ${c.summary}`" @click="toggleChannel(c)">{{ c.enabled ? '停用' : '启用' }}</button>
                  </template>
                  <button type="button" class="op danger" :aria-label="`删除 ${c.summary}`" @click="removeChannel(c)">删除</button>
                  <p v-if="notes[`ch${c.id}`]" class="note full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
                </li>
              </ul>
              <form v-if="setup.email.configured" class="add" @submit.prevent="addEmail">
                <label class="sr-only" for="email-addr">邮箱地址</label>
                <input id="email-addr" v-model="emailAddr" class="field" type="email" placeholder="you@example.com" autocomplete="email" spellcheck="false" />
                <button class="add-btn" type="submit" :disabled="!emailAddr.trim() || busy.email">添加</button>
              </form>
              <p v-if="notes.email" class="note" :class="notes.email.ok ? 'ok' : 'bad'" role="status">{{ notes.email.text }}</p>
            </li>
          </ul>
        </section>
      </div>

      <aside class="side">
        <section class="card-2" aria-labelledby="h-preview">
          <h2 id="h-preview">收到的提醒长这样</h2>
          <div class="toast">
            <span class="toast-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>
            </span>
            <span class="toast-text">
              <span class="toast-meta"><span>VodHub</span><span>刚刚</span></span>
              <b>《片名》更新至第 18 集</b>
              <span>新出 2 集。你看到第 12 集，点开接着看。</span>
            </span>
          </div>
          <span class="faint xs">
            <template v-if="prefs.mode === 'digest'">每日汇总会写成「今天更新了 3 部剧」，逐部列出。</template>
            <template v-else>免打扰结束后合并的那条会写「免打扰期间更新了 3 部剧」。</template>
          </span>
          <button type="button" class="btn small ghost self-start" :disabled="busy.all" @click="testAll">给所有渠道发一条测试</button>
          <p v-if="notes.all" class="note" :class="notes.all.ok ? 'ok' : 'bad'" role="status">{{ notes.all.text }}</p>
        </section>

        <section class="card-2 log" aria-labelledby="h-log">
          <h2 id="h-log">最近的推送</h2>
          <p v-if="!recent" class="faint xs">加载中…</p>
          <p v-else-if="!recent.length" class="faint xs">还没有推送记录。</p>
          <div v-for="n in recent ?? []" :key="n.id" class="log-item">
            <component :is="n.href ? 'RouterLink' : 'span'" :to="n.href ?? undefined" class="log-title">{{ n.title }}</component>
            <span class="log-meta">
              <span class="faint">{{ ago(n.createdAt) }}</span>
              <span v-for="v in via(n)" :key="v.text" class="via" :class="v.cls">{{ v.text }}</span>
            </span>
          </div>
        </section>
      </aside>
    </div>

    <div v-if="setup && (dirty || saved || error)" class="save-bar" role="region" aria-label="保存推送规则">
      <span v-if="error" class="bar-msg bad" role="alert">{{ error }}</span>
      <span v-else-if="dirty" class="bar-msg warn"><i aria-hidden="true" />{{ changes.join('、') }}有改动，还没保存</span>
      <span v-else class="bar-msg ok" role="status">已保存</span>
      <span class="grow" />
      <template v-if="dirty">
        <button type="button" class="btn ghost" @click="reset">撤销改动</button>
        <button type="button" class="btn primary" :disabled="saving" @click="save">保存设置</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
h1 { margin: 0; font-size: 32px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-2); }
.xs { font-size: 12px; }
.grow { flex: 1; }
.ok { color: var(--ok-text); }
.warn { color: var(--warn); }
.bad { color: var(--bad-text); }
.muted { color: var(--text-3); }
.link { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
code { font-family: var(--mono); font-size: 12px; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--line-soft); color: var(--text-2); }

.layout { display: grid; grid-template-columns: minmax(0, 1fr) 344px; gap: 32px; align-items: start; }
.main { display: grid; gap: 36px; min-width: 0; }
.block { display: grid; gap: 14px; }
.block-head { display: grid; gap: 2px; }
.block-head h2 { margin: 0; font-size: 19px; font-weight: 600; }
.block-head span { font-size: 13px; color: var(--text-3); }
.box { margin: 0; padding: 0; list-style: none; border-radius: var(--r-lg); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.notice { margin: 0; padding: 11px 15px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); font-size: 13px; color: var(--text-2); }

/* 推送方式 */
.modes { margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.mode { padding: 17px 19px; border-radius: var(--r-lg); border: 1.5px solid var(--line); background: var(--surface); box-shadow: var(--rim); display: flex; gap: 12px; cursor: pointer; transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease); }
.mode:hover { border-color: var(--line-strong); }
.mode.on { border-color: var(--accent); background: rgb(242 166 59 / 0.055); }
.mode input { margin: 4px 0 0; accent-color: var(--accent); width: 18px; height: 18px; flex: none; }
.mode-text { display: grid; gap: 4px; align-content: start; }
.mode-text b { font-size: 15.5px; font-weight: 600; }
.mode-text > span { font-size: 13px; color: var(--text-2); }
.time-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 14px; color: var(--text-2); }
.mode .time-row { margin-top: 6px; cursor: default; }
.time { height: 40px; padding: 0 11px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--bg); color: var(--text); font-family: var(--mono); color-scheme: dark; transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease); }
.time:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgb(242 166 59 / 0.14); outline: none; }

/* 免打扰 */
.quiet { padding: 20px 22px; display: grid; gap: 14px; }
.quiet-head { display: flex; align-items: flex-start; gap: 16px; }
.quiet-text { flex: 1; display: grid; gap: 3px; }
.quiet-text b { font-size: 15.5px; font-weight: 600; }
.quiet-text > span { font-size: 13px; color: var(--text-3); }
.tz { color: var(--text-2); }
.timeline { display: grid; gap: 6px; }
.track { position: relative; height: 30px; border-radius: var(--r-sm); background: var(--accent-soft); border: 1px solid var(--line-soft); overflow: hidden; }
.band { position: absolute; top: 0; bottom: 0; background: repeating-linear-gradient(135deg, #2d2925 0 6px, #24211e 6px 12px); }
.tl-label { position: absolute; top: 0; bottom: 0; transform: translateX(-50%); display: flex; align-items: center; font-size: 12px; white-space: nowrap; pointer-events: none; }
.tl-label.q { color: var(--text-2); }
.tl-label.n { color: var(--accent); font-weight: 500; }
.now { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text); }
.ticks { position: relative; height: 16px; font-size: 11px; color: var(--text-3); }
.ticks span { position: absolute; white-space: nowrap; }
.ticks .mid { transform: translateX(-50%); }
.ticks .now-t { color: var(--text); }
.ticks .hide { visibility: hidden; }

/* 规则开关 */
.rule { display: flex; align-items: center; gap: 16px; padding: 15px 22px; }
.rule + .rule { border-top: 1px solid var(--line-soft); }
.rule-text { flex: 1; display: grid; gap: 2px; }
.rule-text > span:last-child { font-size: 13px; color: var(--text-3); }
.rule-name { display: flex; align-items: center; gap: 8px; }
.rule-name b { font-size: 14.5px; font-weight: 500; }
.admin { padding: 0 7px; border-radius: 5px; background: var(--ad-soft); color: var(--ad-text); font-size: 11px; line-height: 19px; }
.switch { flex: none; position: relative; width: 48px; height: 28px; padding: 0; border-radius: 999px; border: 1px solid var(--line-soft); background: var(--surface-3); cursor: pointer; transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease); }
.switch::before { content: ''; position: absolute; inset: -8px; }
.switch span { position: absolute; top: 2px; left: 2px; width: 22px; height: 22px; border-radius: 999px; background: var(--text-2); transition: transform 200ms var(--ease), background-color var(--t-fast) var(--ease); }
.switch[aria-checked='true'] { background: var(--accent); border-color: transparent; }
.switch[aria-checked='true'] span { transform: translateX(20px); background: var(--accent-ink); }

/* 渠道 */
.ch { padding: 18px 22px; display: grid; gap: 12px; }
.ch + .ch { border-top: 1px solid var(--line-soft); }
.ch.dim { opacity: 0.6; }
.ch-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; }
.mark { flex: 0 0 40px; height: 40px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); color: var(--text-2); display: grid; place-items: center; font-family: var(--mono); font-weight: 600; font-size: 13px; }
.mark.accent { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); font-family: var(--sans); }
.mark.blue { background: var(--ad-soft); border-color: transparent; color: var(--ad-text); }
.ch-text { flex: 1 1 260px; min-width: 0; display: grid; gap: 2px; }
.ch-name { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
.ch-name b { font-size: 15.5px; font-weight: 600; }
.state { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; }
.state::before { content: ''; width: 7px; height: 7px; border-radius: 999px; background: currentColor; }
.desc { font-size: 13px; color: var(--text-3); overflow-wrap: anywhere; }
.ch-ops { display: flex; gap: 8px; flex-wrap: wrap; }
.items { list-style: none; margin: 0 0 0 56px; padding: 0; border-radius: var(--radius); border: 1px solid var(--line-soft); background: var(--surface-0); }
.items li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 9px 10px 9px 14px; font-size: 14px; }
.items li + li { border-top: 1px solid var(--line-soft); }
.item-main { flex: 1 1 220px; min-width: 0; display: grid; }
.item-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item-name.mono { font-size: 13px; }
.item-name.off { color: var(--text-3); }
.item-state { font-size: 12px; }
.op { height: 32px; padding: 0 10px; border-radius: var(--r-sm); border: 0; background: transparent; color: var(--text-2); font-size: 13px; cursor: pointer; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.op:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
.op:disabled { opacity: 0.45; cursor: not-allowed; }
.op.danger { color: var(--bad-text); }
.full { flex-basis: 100%; }
.verify { display: flex; align-items: center; gap: 4px; }
.verify .code { width: 7.5em; height: 32px; letter-spacing: 0.15em; }
.add { margin-left: 56px; display: flex; gap: 8px; }
.field { flex: 1; min-width: 0; height: 40px; padding: 0 12px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--bg); color: var(--text); font-size: 14px; outline: none; transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease); }
.field:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgb(242 166 59 / 0.14); }
.add-btn { height: 40px; padding: 0 16px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface-2); color: var(--text); font-size: 14px; font-weight: 600; cursor: pointer; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease); }
.add-btn:hover:not(:disabled) { background: var(--surface-3); border-color: var(--line-strong); }
.add-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.bind { margin-left: 56px; display: grid; gap: 8px; padding: 12px 14px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line-soft); font-size: 13px; }
.bind p { margin: 0; }
.bind-ops { display: flex; gap: 8px; flex-wrap: wrap; }
.note { margin: 0; font-size: 13px; }
.ch > .note { margin-left: 56px; }

/* 右栏 */
.side { display: grid; gap: 20px; position: sticky; top: 88px; }
.card-2 { padding: 20px 22px; border-radius: var(--r-lg); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); display: grid; gap: 12px; }
.card-2 h2 { margin: 0; font-size: 15.5px; font-weight: 600; }
.toast { padding: 13px 14px; border-radius: var(--r-md); background: var(--surface-2); border: 1px solid var(--line); box-shadow: var(--shadow-md), var(--rim); display: flex; gap: 12px; }
.toast-icon { flex: 0 0 36px; height: 36px; border-radius: 9px; background: var(--accent); color: var(--accent-ink); display: grid; place-items: center; }
.toast-text { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 13px; color: var(--text-2); }
.toast-text b { font-size: 14px; color: var(--text); font-weight: 600; }
.toast-meta { display: flex; justify-content: space-between; color: var(--text-3); font-size: 12px; }
.self-start { justify-self: start; }
.log { gap: 0; }
.log h2 { margin-bottom: 8px; }
.log-item { padding: 10px 0; border-top: 1px solid var(--line-soft); display: grid; gap: 4px; font-size: 13.5px; }
.log-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11px; }
.log-meta .faint { font-size: 12px; margin-right: 2px; }
.via { padding: 0 6px; border-radius: 4px; line-height: 18px; }
.via.ok { background: var(--ok-soft); color: var(--ok-text); }
.via.wait { background: var(--warn-soft); color: var(--warn); }
.via.muted { background: var(--surface-2); }

/* 底部保存栏 */
.has-bar { padding-bottom: 120px; }
.save-bar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 25; padding: 14px max(28px, calc((100vw - 1340px) / 2 + 28px)); background: rgb(17 16 14 / 0.92); border-top: 1px solid var(--line); backdrop-filter: blur(14px); display: flex; flex-wrap: wrap; align-items: center; gap: 12px; box-shadow: 0 -8px 28px rgb(0 0 0 / 0.4); }
.bar-msg { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; }
.bar-msg i { width: 8px; height: 8px; border-radius: 999px; background: currentColor; }

@media (max-width: 1100px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .side { position: static; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); align-items: start; }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .modes { grid-template-columns: minmax(0, 1fr); }
  .ch, .quiet { padding: 14px 16px; }
  .rule { padding: 14px 16px; }
  .items, .add, .bind, .ch > .note { margin-left: 0; }
  .save-bar { padding: 12px 14px; }
  .save-bar .bar-msg { flex-basis: 100%; }
}
</style>
