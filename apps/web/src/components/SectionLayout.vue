<script setup lang="ts">
/**
 * 后台的设置页式布局：左侧吸顶的分组导航（每组带状态），右侧单列内容。
 * 每个分组是插槽里一个带 id 的元素，id 和 sections 里的 id 对应。
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

export type SectionTone = 'ok' | 'warn' | 'bad' | 'off';
export interface SectionItem {
  id: string;
  label: string;
  status?: string;
  tone?: SectionTone;
}

const props = withDefaults(defineProps<{ sections: SectionItem[]; label: string; width?: number }>(), { width: 860 });

/** 吸顶站点顶栏的下沿；窄屏顶栏会折成好几行，不能写死 60px */
function headerBottom() {
  const h = document.querySelector('header.header');
  return h && getComputedStyle(h).position === 'sticky' ? h.getBoundingClientRect().bottom : 0;
}

/** 导航吸顶的位置跟着顶栏高度走（中等宽度时顶栏会折成两行） */
const navTop = ref(76);
const onResize = () => {
  navTop.value = Math.round(headerBottom()) + 16;
};

/** 滚动时高亮当前分组：最后一个顶部越过顶栏下沿的分组 */
const active = ref('');
let raf = 0;
let lockUntil = 0;
function spy() {
  const list = props.sections;
  if (!list.length || Date.now() < lockUntil) return;
  // 滚到底时后面几组到不了顶部，直接算最后一组（没滚动过不算：数据没加载完时页面本来就到底了）
  if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4) {
    active.value = list[list.length - 1]!.id;
    return;
  }
  let cur = list[0]!.id;
  const line = headerBottom() + 60;
  for (const s of list) {
    const el = document.getElementById(s.id);
    if (el && el.getBoundingClientRect().top <= line) cur = s.id;
  }
  active.value = cur;
}
const onScroll = () => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(spy);
};

// 分组是异步加载出来的，出来以后算一次
watch(
  () => props.sections.map((s) => s.id).join(),
  async () => {
    await nextTick();
    spy();
  },
);

// 窄屏导航横向滚动时，把当前分组的标签滚到看得见的位置（只动导航自己，不动页面）
const navEl = ref<HTMLElement | null>(null);
watch(active, async () => {
  await nextTick();
  const n = navEl.value;
  const el = n?.querySelector<HTMLElement>('.on');
  if (!n || !el || n.scrollWidth <= n.clientWidth) return;
  n.scrollTo({ left: el.offsetLeft - (n.clientWidth - el.offsetWidth) / 2, behavior: 'smooth' });
});

function go(id: string) {
  active.value = id;
  lockUntil = Date.now() + 800; // 平滑滚动途中不要被滚动高亮改回去
  const el = document.getElementById(id);
  if (!el) return;
  scrollTo({
    top: el.getBoundingClientRect().top + scrollY - headerBottom() - 16,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
}

onMounted(() => {
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onResize);
  onResize();
  spy();
});
onBeforeUnmount(() => {
  removeEventListener('scroll', onScroll);
  removeEventListener('resize', onResize);
  cancelAnimationFrame(raf);
});

defineExpose({ go });
</script>

<template>
  <div class="settings" :style="{ '--col-max': `${width}px` }">
    <nav ref="navEl" class="snav" :style="{ '--nav-top': `${navTop}px` }" :aria-label="label">
      <a
        v-for="n in sections"
        :key="n.id"
        :href="`#${n.id}`"
        class="snav-item"
        :class="{ on: active === n.id }"
        :aria-current="active === n.id ? 'true' : undefined"
        @click.prevent="go(n.id)"
      >
        <span class="snav-label">{{ n.label }}</span>
        <span v-if="n.status" class="snav-st" :class="n.tone">{{ n.status }}</span>
      </a>
    </nav>
    <div class="scol">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.settings { display: grid; grid-template-columns: 200px minmax(0, var(--col-max, 860px)); gap: 28px; align-items: start; }
.snav { position: sticky; top: var(--nav-top, 76px); display: grid; gap: 2px; max-height: calc(100vh - var(--nav-top, 76px) - 16px); overflow-y: auto; scrollbar-width: none; }
.snav-item { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 40px; padding: 0 12px; border-radius: 8px; color: var(--text-2); font-size: 14px; }
.snav-item:hover { background: var(--surface); color: var(--text); }
.snav-item.on { background: var(--surface-2); color: var(--text); box-shadow: inset 2px 0 0 var(--accent); }
.snav-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.snav-st { flex: none; font-size: 12px; color: var(--text-3); white-space: nowrap; }
.snav-st.ok { color: var(--ok); }
.snav-st.warn { color: var(--warn); }
.snav-st.bad { color: var(--bad); }
/* minmax(0, 1fr)：卡片里有宽表格、长输入框时不撑破这一列 */
.scol { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; min-width: 0; }
@media (max-width: 860px) {
  .settings { grid-template-columns: 1fr; gap: 12px; }
  /* 窄屏导航变成一条可横滑的标签；站点顶栏这时已经很高，不再吸顶 */
  .snav { position: static; display: flex; gap: 6px; max-height: none; overflow-x: auto; }
  .snav-item { flex: none; min-height: 34px; border: 1px solid var(--line); border-radius: 999px; }
  .snav-item.on { box-shadow: none; border-color: var(--accent); }
}
</style>
