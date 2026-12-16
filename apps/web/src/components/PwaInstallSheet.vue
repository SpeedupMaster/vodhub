<script setup lang="ts">
import { ref } from 'vue';
import { iosBrowser, iosGuideOpen, openInstallGuide } from '../lib/pwa.ts';
import BaseSheet from './BaseSheet.vue';

const copied = ref(false);

async function copyUrl() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 2400);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <BaseSheet
    :open="iosGuideOpen"
    title="添加到主屏幕"
    subtitle="以全屏独立窗口运行 VodHub，并在 iPhone / iPad 上启用浏览器推送提醒"
    :width="460"
    @close="openInstallGuide(false)"
  >
    <div v-if="iosBrowser === 'other-ios'" class="ios-warn" role="note">
      <p>当前不是 Safari 浏览器。iOS 仅支持通过 <b>Safari</b> 添加到主屏幕，请先复制链接并在 Safari 中打开。</p>
      <button type="button" class="btn small primary" @click="copyUrl">
        {{ copied ? '已复制链接' : '复制当前链接' }}
      </button>
    </div>

    <ol class="ios-steps">
      <li>
        <span class="step-num" aria-hidden="true">1</span>
        <div class="step-body">
          <b>点击浏览器工具栏的「分享」按钮</b>
          <span class="muted">
            找到
            <svg
              class="inline-ico"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3v12" />
              <path d="m8 7 4-4 4 4" />
              <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
            </svg>
            分享图标（iPhone 在底部居中，iPad 在顶部地址栏右侧）
          </span>
        </div>
      </li>
      <li>
        <span class="step-num" aria-hidden="true">2</span>
        <div class="step-body">
          <b>向下滑动，选择「添加到主屏幕」</b>
          <span class="muted">在系统菜单中找到带加号方框的「添加到主屏幕」选项</span>
        </div>
      </li>
      <li>
        <span class="step-num" aria-hidden="true">3</span>
        <div class="step-body">
          <b>点击右上角「添加」完成安装</b>
          <span class="muted">回到桌面从 VodHub 图标打开，即可享受全屏观影与追剧推送</span>
        </div>
      </li>
    </ol>

    <template #footer>
      <span class="faint small">添加后不占用 App Store 空间，随时可长按移除</span>
      <button type="button" class="btn small" @click="openInstallGuide(false)">知道了</button>
    </template>
  </BaseSheet>
</template>

<style scoped>
.ios-warn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--r-sm);
  background: var(--warn-soft);
  border: 1px solid rgb(234 185 73 / 0.34);
  font-size: 13.5px;
  color: var(--text);
}
.ios-warn p {
  margin: 0;
  line-height: 1.5;
}
.ios-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 12px;
}
.ios-steps li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.step-num {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 700;
  margin-top: 1px;
}
.step-body {
  display: grid;
  gap: 3px;
  font-size: 13.5px;
  line-height: 1.45;
}
.step-body b {
  color: var(--text);
  font-weight: 600;
}
.inline-ico {
  display: inline-block;
  vertical-align: -2px;
  margin: 0 2px;
  color: var(--accent-text);
}
</style>
