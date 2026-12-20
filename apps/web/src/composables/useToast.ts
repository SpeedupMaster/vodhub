import { onScopeDispose, type Ref, ref } from 'vue';

export interface ToastController {
  message: Ref<string>;
  show: (text: string, ms?: number) => void;
  clear: () => void;
}

/** 统一轻提示状态管理（组件卸载或作用域销毁时自动清理定时器） */
export function useToast(defaultMs = 3800): ToastController {
  const message = ref('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    message.value = '';
  }

  function show(text: string, ms = defaultMs) {
    message.value = text;
    clearTimeout(timer);
    timer = setTimeout(() => {
      message.value = '';
      timer = undefined;
    }, ms);
  }

  onScopeDispose(() => {
    clearTimeout(timer);
    timer = undefined;
  });

  return { message, show, clear };
}
