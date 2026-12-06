import type { PlayInfo } from '@vodhub/shared';
import { onBeforeUnmount, onMounted, type Ref, ref, watch } from 'vue';
import { fmtClock } from '../lib/clock.ts';

export interface UsePlayerViewportOptions {
  playerEl: Ref<HTMLElement | null>;
  videoEl: Ref<HTMLVideoElement | null>;
  info: Ref<PlayInfo | null>;
  showToast: (text: string) => void;
  bumpControls: () => void;
}

/** 播放器视口能力：全屏、网页全屏、画中画与当前画面截图 */
export function usePlayerViewport(opts: UsePlayerViewportOptions) {
  const webFullscreen = ref(false);
  const fullscreen = ref(false);
  const pipSupported =
    typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled;
  const pipActive = ref(false);
  const shutterFlash = ref(false);
  let shutterTimer: ReturnType<typeof setTimeout> | undefined;

  async function togglePip() {
    const v = opts.videoEl.value;
    if (!v || !pipSupported) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
      }
    } catch {
      opts.showToast('当前无法切换画中画');
    }
  }

  async function toggleWebFullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    webFullscreen.value = !webFullscreen.value;
    opts.bumpControls();
  }

  async function toggleFullscreen() {
    const el = opts.playerEl.value;
    const v = opts.videoEl.value as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el?.requestFullscreen) {
        webFullscreen.value = false;
        await el.requestFullscreen();
      } else if (v?.webkitEnterFullscreen) {
        v.webkitEnterFullscreen();
      }
    } catch {
      opts.showToast('当前浏览器不支持全屏');
    }
    opts.bumpControls();
  }

  function onFullscreenChange() {
    fullscreen.value = !!document.fullscreenElement;
    opts.bumpControls();
  }

  function captureScreenshot() {
    const v = opts.videoEl.value;
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) {
      opts.showToast('画面尚未就绪，稍后再试');
      return;
    }
    const w = v.videoWidth;
    const h = v.videoHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(v, 0, 0, w, h);
      canvas.toBlob((blob) => {
        if (!blob) {
          opts.showToast('截图失败，请重试');
          return;
        }
        const clean = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
        const t = fmtClock(v.currentTime).replace(/:/g, '-');
        const name = `${[
          clean(opts.info.value?.video.title ?? 'VodHub'),
          clean(opts.info.value?.episode.label ?? ''),
          t,
        ]
          .filter(Boolean)
          .join('-')}.png`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        shutterFlash.value = true;
        clearTimeout(shutterTimer);
        shutterTimer = setTimeout(() => {
          shutterFlash.value = false;
        }, 220);
        opts.showToast(`已保存截图（${w}×${h}）`);
      }, 'image/png');
    } catch {
      opts.showToast('当前播放源受跨域限制，无法直接截图');
    }
  }

  watch(webFullscreen, (on) => {
    if (typeof document !== 'undefined') document.body.style.overflow = on ? 'hidden' : '';
  });

  onMounted(() => {
    document.addEventListener('fullscreenchange', onFullscreenChange);
  });

  onBeforeUnmount(() => {
    clearTimeout(shutterTimer);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    if (typeof document !== 'undefined') document.body.style.overflow = '';
  });

  return {
    webFullscreen,
    fullscreen,
    pipSupported,
    pipActive,
    shutterFlash,
    togglePip,
    toggleWebFullscreen,
    toggleFullscreen,
    captureScreenshot,
  };
}
