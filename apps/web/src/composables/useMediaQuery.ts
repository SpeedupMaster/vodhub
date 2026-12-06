import { onBeforeUnmount, onMounted, type Ref, ref } from 'vue';

/**
 * 响应式媒体查询 composable（支持 SSR / Vitest 环境，无初始闪烁且自动清理监听）。
 */
export function useMediaQuery(query: string): Ref<boolean> {
  const canMatch = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  let mql: MediaQueryList | null = canMatch ? window.matchMedia(query) : null;
  const matches = ref<boolean>(mql?.matches ?? false);

  const onChange = (e: MediaQueryListEvent) => {
    matches.value = e.matches;
  };

  onMounted(() => {
    if (!mql && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mql = window.matchMedia(query);
    }
    if (!mql) return;
    matches.value = mql.matches;
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(onChange);
    }
  });

  onBeforeUnmount(() => {
    if (!mql) return;
    if (typeof mql.removeEventListener === 'function') {
      mql.removeEventListener('change', onChange);
    } else if (typeof mql.removeListener === 'function') {
      mql.removeListener(onChange);
    }
  });

  return matches;
}
