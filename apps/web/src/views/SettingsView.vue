<script setup lang="ts">
import MyTabs from '../components/MyTabs.vue';
import type { NotifyPrefs, PushChannelInfo, PushChannelKind, PushSetup } from '@vodhub/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../api.ts';
import { ago } from '../lib/time.ts';
import { isAdmin } from '../lib/session.ts';
import { currentEndpoint, disableWebPush, enableWebPush, pushSupported } from '../lib/webpush.ts';

const setup = ref<PushSetup | null>(null);
const prefs = ref<NotifyPrefs | null>(null);
const error = ref('');
const saved = ref(false);
const saving = ref(false);
/** 每个渠道卡片自己的提示（测试结果 / 错误） */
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
const webpushOn = computed(() => byKind('webpush').length > 0);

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

const toggleChannel = (c: PushChannelInfo) => act(`ch${c.id}`, async () => void (await api.push.updateChannel(c.id, { enabled: !c.enabled })));

function removeChannel(c: PushChannelInfo) {
  if (!confirm(`删除推送渠道“${c.name}”？`)) return;
  return act(`ch${c.id}`, async () => void (await api.push.deleteChannel(c.id)));
}

const addUrl = (kind: 'bark' | 'webhook') =>
  act(kind, async () => {
    await api.push.addChannel(kind, urls[kind]);
    urls[kind] = '';
    return '已添加，可以点“发送测试”试试';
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

async function save() {
  if (!prefs.value) return;
  saving.value = true;
  saved.value = false;
  error.value = '';
  try {
    prefs.value = await api.push.savePrefs(prefs.value);
    if (setup.value) setup.value.prefs = { ...prefs.value };
    saved.value = true;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

function reset() {
  if (setup.value) prefs.value = { ...setup.value.prefs };
  saved.value = false;
}

function state(c: PushChannelInfo) {
  if (!c.verified) return { cls: 'warn', text: c.lastError ? `待验证 · ${c.lastError}` : '待验证：输入邮件里的 6 位验证码' };
  if (!c.enabled) return { cls: 'faint', text: '已停用' };
  if (c.lastError) return { cls: 'bad', text: `上次失败：${c.lastError}` };
  if (c.lastOkAt) return { cls: 'ok', text: `${ago(c.lastOkAt)}送达` };
  return { cls: 'faint', text: '已添加，还没推送过' };
}

const ALL_RULES = [
  { key: 'finishedAlert', label: '完结提醒', hint: '追的剧完结时提醒：“已完结，可以一口气看完了”', admin: false },
  { key: 'onlineAlert', label: '预约上线提醒', hint: '预约的片名被收录时提醒，并自动加入追剧', admin: false },
  { key: 'lineAlert', label: '线路异常提醒', hint: '采集源熔断（连续失败被暂停）和恢复时提醒（管理员）', admin: true },
  { key: 'systemAlert', label: '系统告警', hint: '后台任务（采集、备份、TMDB 等）失败和恢复时提醒（管理员）', admin: true },
] as const;
const RULES = computed(() => ALL_RULES.filter((r) => !r.admin || isAdmin.value));
</script>

<template>
  <div class="container page">
    <div class="head">
      <h1 class="title-serif">通知与推送</h1>
      <MyTabs />
    </div>

    <p v-if="error && !setup" class="error-box">{{ error }}</p>
    <p v-else-if="!setup || !prefs" class="empty">加载中…</p>
    <template v-else>
      <section aria-labelledby="h-ch">
        <div class="sec-head">
          <h2 id="h-ch">推送渠道</h2>
          <span class="faint small">追剧更新会同时发到所有已启用的渠道；站内信始终保留一份。</span>
        </div>
        <p v-if="!setup.publicUrl" class="faint small notice">
          服务器没有设置 <code>PUBLIC_URL</code>：Telegram / Bark / Webhook 的消息里不会带链接（浏览器推送不受影响）。
        </p>

        <div class="cards">
          <!-- 站内信 -->
          <div class="card ch">
            <div class="ch-head">
              <span class="mark" aria-hidden="true">信</span>
              <span class="ch-title"><b>站内信</b><span class="ok small">始终开启</span></span>
            </div>
            <p class="faint small">所有提醒都会出现在“我的追剧”的通知栏，顶栏显示未读数。</p>
            <div class="ch-ops">
              <button type="button" class="btn small" :disabled="busy.inbox" @click="testInbox">发送测试</button>
            </div>
            <p v-if="notes.inbox" class="small" :class="notes.inbox.ok ? 'ok' : 'bad'" role="status">{{ notes.inbox.text }}</p>
          </div>

          <!-- 浏览器推送 -->
          <div class="card ch">
            <div class="ch-head">
              <span class="mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
              </span>
              <span class="ch-title"><b>浏览器推送</b><span class="small" :class="webpushOn ? 'ok' : 'faint'">{{ webpushOn ? `${byKind('webpush').length} 台设备` : '未开启' }}</span></span>
            </div>
            <p class="faint small">
              电脑和安卓浏览器直接可用；iPhone 需要先“添加到主屏幕”再从主屏幕打开。
              <template v-if="!canPush">当前浏览器或连接不支持（需要 HTTPS 访问）。</template>
            </p>
            <ul v-if="byKind('webpush').length" class="list">
              <li v-for="c in byKind('webpush')" :key="c.id">
                <span class="li-main">
                  <span>{{ c.name }}<span v-if="thisEndpoint && c.summary" class="faint"> · {{ c.summary }}</span></span>
                  <span class="xs" :class="state(c).cls">{{ state(c).text }}</span>
                </span>
                <span class="li-ops">
                  <button type="button" class="btn small" :disabled="busy[`ch${c.id}`]" @click="testChannel(c)">发送测试</button>
                  <button type="button" class="btn ghost small" :aria-label="`删除设备 ${c.name}`" @click="removeChannel(c)">删除</button>
                </span>
                <p v-if="notes[`ch${c.id}`]" class="small full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
              </li>
            </ul>
            <div class="ch-ops">
              <button v-if="canPush && !thisEndpoint" type="button" class="btn small primary" :disabled="busy.webpush" @click="enablePush">在这台设备开启</button>
              <button v-else-if="canPush" type="button" class="btn small" :disabled="busy.webpush" @click="disablePush">关闭这台设备</button>
            </div>
            <p v-if="notes.webpush" class="small" :class="notes.webpush.ok ? 'ok' : 'bad'" role="status">{{ notes.webpush.text }}</p>
          </div>

          <!-- Telegram -->
          <div class="card ch">
            <div class="ch-head">
              <span class="mark" aria-hidden="true">TG</span>
              <span class="ch-title">
                <b>Telegram</b>
                <span class="small" :class="byKind('telegram').length ? 'ok' : 'faint'">
                  {{ byKind('telegram').length ? '已绑定' : setup.telegram.configured ? `未绑定 · @${setup.telegram.botUsername}` : '站长未配置 Bot' }}
                </span>
              </span>
            </div>
            <p v-if="!setup.telegram.configured && !isAdmin" class="faint small">站长配置好 Telegram Bot 之后就可以在这里绑定。</p>
            <template v-else-if="!setup.telegram.configured">
              <p class="faint small">在 Telegram 找 @BotFather 创建一个 Bot，把它给的 Token 填在这里（加密保存，全站共用，只需配置一次）。</p>
              <form class="inline" @submit.prevent="saveToken(tgToken)">
                <label class="sr-only" for="tg-token">Bot Token</label>
                <input id="tg-token" v-model="tgToken" class="input" placeholder="123456:ABC-DEF…" autocomplete="off" spellcheck="false" />
                <button class="btn small" type="submit" :disabled="!tgToken.trim() || busy.telegram">连接</button>
              </form>
            </template>
            <template v-else>
              <ul v-if="byKind('telegram').length" class="list">
                <li v-for="c in byKind('telegram')" :key="c.id">
                  <span class="li-main">
                    <span>{{ c.summary }}</span>
                    <span class="xs" :class="state(c).cls">{{ state(c).text }}</span>
                  </span>
                  <span class="li-ops">
                    <button type="button" class="btn small" :disabled="busy[`ch${c.id}`]" @click="testChannel(c)">发送测试</button>
                    <button type="button" class="btn ghost small" :aria-label="`解除绑定 ${c.summary}`" @click="removeChannel(c)">解绑</button>
                  </span>
                  <p v-if="notes[`ch${c.id}`]" class="small full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
                </li>
              </ul>
              <div v-if="tgBind" class="bind">
                <p class="small">
                  1. 打开 <a :href="tgBind.link" target="_blank" rel="noopener" class="link">@{{ setup.telegram.botUsername }}</a> 并点“开始”（或发送 <code class="mono">/start {{ tgBind.code }}</code>）<br />
                  2. 回到这里点“完成绑定”。绑定码 15 分钟内有效。
                </p>
                <div class="ch-ops">
                  <a :href="tgBind.link" target="_blank" rel="noopener" class="btn small">打开 Telegram</a>
                  <button type="button" class="btn small primary" :disabled="busy.telegram" @click="finishBind">完成绑定</button>
                </div>
              </div>
              <div v-else class="ch-ops">
                <button type="button" class="btn small" :class="{ primary: !byKind('telegram').length }" :disabled="busy.telegram" @click="startBind">
                  {{ byKind('telegram').length ? '再绑定一个' : '绑定 Telegram' }}
                </button>
                <button v-if="isAdmin" type="button" class="btn ghost small" :disabled="busy.telegram" @click="saveToken(null)">更换 Bot</button>
              </div>
            </template>
            <p v-if="notes.telegram" class="small" :class="notes.telegram.ok ? 'ok' : 'bad'" role="status">{{ notes.telegram.text }}</p>
          </div>

          <!-- Bark / Webhook -->
          <div v-for="kind in (['bark', 'webhook'] as const)" :key="kind" class="card ch">
            <div class="ch-head">
              <span class="mark" aria-hidden="true">{{ kind === 'bark' ? 'B' : '{ }' }}</span>
              <span class="ch-title">
                <b>{{ kind === 'bark' ? 'Bark' : 'Webhook' }}</b>
                <span class="small" :class="byKind(kind).length ? 'ok' : 'faint'">{{ byKind(kind).length ? `${byKind(kind).length} 个地址` : '未添加' }}</span>
              </span>
            </div>
            <p v-if="kind === 'bark'" class="faint small">iPhone 上的 Bark App 里复制推送地址，形如 https://api.day.app/你的Key</p>
            <p v-else class="faint small">
              支持企业微信 / 钉钉 / 飞书群机器人、Server酱、PushPlus 等。地址里可以用 <code>{title}</code> <code>{body}</code> <code>{url}</code> 占位符（GET）；否则 POST JSON。
            </p>
            <ul v-if="byKind(kind).length" class="list">
              <li v-for="c in byKind(kind)" :key="c.id">
                <span class="li-main">
                  <span :class="{ faint: !c.enabled }">{{ c.summary }}</span>
                  <span class="xs" :class="state(c).cls">{{ state(c).text }}</span>
                </span>
                <span class="li-ops">
                  <button type="button" class="btn small" :disabled="busy[`ch${c.id}`] || !c.enabled" @click="testChannel(c)">发送测试</button>
                  <button type="button" class="btn ghost small" :aria-pressed="c.enabled" @click="toggleChannel(c)">{{ c.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn ghost small" :aria-label="`删除 ${c.summary}`" @click="removeChannel(c)">删除</button>
                </span>
                <p v-if="notes[`ch${c.id}`]" class="small full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
              </li>
            </ul>
            <form class="inline" @submit.prevent="addUrl(kind)">
              <label class="sr-only" :for="`url-${kind}`">{{ kind === 'bark' ? 'Bark 推送地址' : 'Webhook 地址' }}</label>
              <input :id="`url-${kind}`" v-model="urls[kind]" class="input" :placeholder="kind === 'bark' ? 'https://api.day.app/…' : 'https://…'" autocomplete="off" spellcheck="false" />
              <button class="btn small" type="submit" :disabled="!urls[kind].trim() || busy[kind]">添加</button>
            </form>
            <p v-if="notes[kind]" class="small" :class="notes[kind]!.ok ? 'ok' : 'bad'" role="status">{{ notes[kind]!.text }}</p>
          </div>

          <!-- 邮件 -->
          <div class="card ch" :class="{ dim: !setup.email.configured && !byKind('email').length }">
            <div class="ch-head">
              <span class="mark" aria-hidden="true">@</span>
              <span class="ch-title">
                <b>邮件</b>
                <span class="small" :class="byKind('email').length ? 'ok' : 'faint'">
                  {{ byKind('email').length ? `${byKind('email').length} 个邮箱` : setup.email.configured ? '未添加' : '站长未配置邮件服务' }}
                </span>
              </span>
            </div>
            <p v-if="!setup.email.configured" class="faint small">
              <template v-if="isAdmin">在后台 <RouterLink to="/admin/system" class="link">系统与备份</RouterLink> 里配置 SMTP 后即可使用。</template>
              <template v-else>站长配置好邮件服务（SMTP）之后就可以添加邮箱。</template>
            </p>
            <p v-else class="faint small">适合不常用手机推送的人；每日汇总模式下每天最多一封。添加后要输入邮件里的验证码，验证过的邮箱也可以用来找回密码。</p>
            <ul v-if="byKind('email').length" class="list">
              <li v-for="c in byKind('email')" :key="c.id">
                <span class="li-main">
                  <span :class="{ faint: !c.enabled }">{{ c.summary }}</span>
                  <span class="xs" :class="state(c).cls">{{ state(c).text }}</span>
                </span>
                <form v-if="!c.verified" class="li-ops verify" @submit.prevent="verifyEmail(c)">
                  <label class="sr-only" :for="`code-${c.id}`">{{ c.summary }} 的验证码</label>
                  <input
                    :id="`code-${c.id}`"
                    v-model="codes[c.id]"
                    class="input code"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    maxlength="6"
                    placeholder="验证码"
                  />
                  <button type="submit" class="btn small" :disabled="busy[`ch${c.id}`] || (codes[c.id] ?? '').trim().length !== 6">验证</button>
                  <button type="button" class="btn ghost small" :disabled="busy[`ch${c.id}`] || !setup.email.configured" @click="resendEmail(c)">重新发送</button>
                  <button type="button" class="btn ghost small" :aria-label="`删除 ${c.summary}`" @click="removeChannel(c)">删除</button>
                </form>
                <span v-else class="li-ops">
                  <button type="button" class="btn small" :disabled="busy[`ch${c.id}`] || !c.enabled || !setup.email.configured" @click="testChannel(c)">发送测试</button>
                  <button type="button" class="btn ghost small" :aria-pressed="c.enabled" @click="toggleChannel(c)">{{ c.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn ghost small" :aria-label="`删除 ${c.summary}`" @click="removeChannel(c)">删除</button>
                </span>
                <p v-if="notes[`ch${c.id}`]" class="small full" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
              </li>
            </ul>
            <form v-if="setup.email.configured" class="inline" @submit.prevent="addEmail">
              <label class="sr-only" for="email-addr">邮箱地址</label>
              <input id="email-addr" v-model="emailAddr" class="input" type="email" placeholder="you@example.com" autocomplete="email" spellcheck="false" />
              <button class="btn small" type="submit" :disabled="!emailAddr.trim() || busy.email">添加</button>
            </form>
            <p v-if="notes.email" class="small" :class="notes.email.ok ? 'ok' : 'bad'" role="status">{{ notes.email.text }}</p>
          </div>
        </div>
      </section>

      <form class="rules" aria-labelledby="h-rule" @submit.prevent="save">
        <h2 id="h-rule">推送规则</h2>
        <fieldset class="card mode">
          <legend class="sr-only">推送方式</legend>
          <label class="radio">
            <input v-model="prefs.mode" type="radio" name="mode" value="realtime" />
            <span><b>实时推送</b><span class="faint small">确认新集可以播放后推送；10 分钟内多个片源的同一更新只推一次。</span></span>
          </label>
          <label class="radio">
            <input v-model="prefs.mode" type="radio" name="mode" value="digest" />
            <span>
              <b>每日汇总</b><span class="faint small">每天在指定时间推送一条，列出这段时间所有更新（线路异常提醒仍然实时）。</span>
              <span v-if="prefs.mode === 'digest'" class="time-row">
                <label for="digest-time" class="small">推送时间</label>
                <input id="digest-time" v-model="prefs.digestTime" type="time" class="input time" required />
              </span>
            </span>
          </label>
        </fieldset>

        <div class="card rule-list">
          <div class="rule">
            <span class="rule-text">
              <span>免打扰时段</span>
              <span class="faint small">
                这段时间内的提醒先存着，结束后合并成一条推送（站内信照常）。按 <b class="mono">{{ setup.timezone }}</b> 时区计算，可以在
                <RouterLink to="/account" class="link">账号</RouterLink> 里修改。
              </span>
              <span v-if="prefs.quietEnabled" class="time-row">
                <label for="qs" class="small">开始</label>
                <input id="qs" v-model="prefs.quietStart" type="time" class="input time" required />
                <span class="faint">至</span>
                <label for="qe" class="small">结束</label>
                <input id="qe" v-model="prefs.quietEnd" type="time" class="input time" required />
              </span>
            </span>
            <button type="button" role="switch" class="switch" :aria-checked="prefs.quietEnabled" aria-label="免打扰时段" @click="prefs.quietEnabled = !prefs.quietEnabled">
              <span />
            </button>
          </div>
          <div v-for="r in RULES" :key="r.key" class="rule">
            <span class="rule-text">
              <span>{{ r.label }}</span>
              <span class="faint small">{{ r.hint }}</span>
            </span>
            <button type="button" role="switch" class="switch" :aria-checked="prefs[r.key]" :aria-label="r.label" @click="prefs[r.key] = !prefs[r.key]">
              <span />
            </button>
          </div>
        </div>

        <p v-if="error" class="error-box">{{ error }}</p>
        <div class="save-row">
          <span v-if="saved" class="ok small" role="status">已保存</span>
          <button type="button" class="btn ghost" @click="reset">取消</button>
          <button type="submit" class="btn primary" :disabled="saving">保存设置</button>
        </div>
      </form>
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
h2 { margin: 0; font-family: var(--serif); font-size: 20px; }
.sec-head { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-bottom: 12px; }
.small { font-size: 13px; }
.xs { font-size: 12px; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
.notice { margin: 0 0 12px; }
code { font-family: var(--mono); font-size: 12px; padding: 0 4px; border-radius: 4px; background: var(--surface-2); color: var(--text-2); }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.ch { padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
.ch p { margin: 0; }
.ch.dim { opacity: 0.7; }
.ch-head { display: flex; align-items: center; gap: 12px; }
.mark { flex: none; width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--surface-2); color: var(--accent); font-family: var(--mono); font-size: 13px; font-weight: 700; }
.ch-title { display: grid; gap: 0; }
.ch-ops { display: flex; gap: 8px; flex-wrap: wrap; margin-top: auto; }
.list { list-style: none; margin: 0; padding: 0; display: grid; }
.list li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 8px 0; border-top: 1px solid var(--line); }
.li-main { flex: 1 1 140px; min-width: 0; display: grid; font-size: 14px; overflow-wrap: anywhere; }
.li-ops { display: flex; gap: 6px; flex-wrap: wrap; }
.full { flex-basis: 100%; }
.inline { display: flex; gap: 8px; }
.verify { flex-wrap: wrap; }
.verify .code { width: 7.5em; min-height: 32px; font-family: var(--mono); letter-spacing: 0.15em; }
.warn { color: var(--warn); }
.inline .input { min-height: 36px; font-size: 14px; }
.bind { display: grid; gap: 8px; padding: 10px 12px; border-radius: 8px; background: var(--surface-2); }
.link { color: var(--accent); text-decoration: underline; }
.rules { display: grid; gap: 14px; margin-top: 36px; max-width: 760px; }
.mode { margin: 0; padding: 6px 18px; display: grid; }
.radio { display: flex; gap: 12px; padding: 12px 0; cursor: pointer; }
.radio + .radio { border-top: 1px solid var(--line); }
.radio input { margin-top: 5px; accent-color: var(--accent); width: 16px; height: 16px; flex: none; }
.radio > span { display: grid; gap: 2px; }
.time-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
.input.time { width: auto; min-height: 36px; }
.rule-list { padding: 0 18px; }
.rule { display: flex; align-items: center; gap: 16px; padding: 14px 0; }
.rule + .rule { border-top: 1px solid var(--line); }
.rule-text { flex: 1; display: grid; gap: 2px; }
.switch { flex: none; position: relative; width: 48px; height: 28px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface-2); cursor: pointer; padding: 0; }
.switch::before { content: ''; position: absolute; inset: -8px; }
.switch span { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 999px; background: var(--text-3); transition: transform 0.15s; }
.switch[aria-checked='true'] { background: var(--accent); border-color: var(--accent); }
.switch[aria-checked='true'] span { transform: translateX(20px); background: var(--accent-ink); }
.save-row { display: flex; justify-content: flex-end; align-items: center; gap: 10px; }
@media (max-width: 600px) {
  .cards { grid-template-columns: 1fr; }
}
</style>
