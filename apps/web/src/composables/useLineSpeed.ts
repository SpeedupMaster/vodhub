import { speedKey, type PlayCandidate } from '@vodhub/shared';
import { computed, onBeforeUnmount, ref, type Ref } from 'vue';
import { clearSpeeds, loadSpeeds, saveSpeed, setSyncEnabled, syncEnabled } from '../lib/linePrefs.ts';
import { measure, speedText, type SpeedResult } from '../lib/speedtest.ts';

export function speedLabel(r: SpeedResult | 'pending'): string {
  if (r === 'pending') return '测速中…';
  return r.ok ? `${speedText(r.bytesPerSec)} · ${r.latencyMs} ms` : (r.error ?? '失败');
}

export interface UseLineSpeedOptions {
  candidates: Ref<PlayCandidate[]>;
  currentLineId: Ref<number | undefined>;
  usesProxy: (index: number) => boolean;
  showToast: (text: string) => void;
}

export function useLineSpeed(opts: UseLineSpeedOptions) {
  /** 线路测速结果（按 lineId）；'pending' 表示正在测 */
  const speed = ref<Record<number, SpeedResult | 'pending'>>({});
  const speedBusy = ref(false);
  /** 因为本机记录较快而挪到第一位的线路 */
  const preferred = ref<number | null>(null);
  /** 这台设备是否和同一账号的其他设备同步测速记录（M11，默认关） */
  const syncSpeedsOn = ref(syncEnabled());
  let speedCtl: AbortController | null = null;

  /** 测速最快的线路 */
  const fastest = computed(() => {
    let best: { lineId: number; bps: number } | null = null;
    for (const c of opts.candidates.value) {
      const r = speed.value[c.lineId];
      if (r && r !== 'pending' && r.ok && (!best || r.bytesPerSec > best.bps)) {
        best = { lineId: c.lineId, bps: r.bytesPerSec };
      }
    }
    return best?.lineId ?? null;
  });

  function cancelSpeed() {
    speedCtl?.abort();
    speedCtl = null;
    speedBusy.value = false;
  }

  function resetSpeed() {
    cancelSpeed();
    speed.value = {};
  }

  /** 依次测每条线路（并发会互相抢带宽，测不准）；用的是播放器实际会请求的地址 */
  async function speedTest() {
    const list = opts.candidates.value;
    if (!list.length) return;
    cancelSpeed();
    const ctl = new AbortController();
    speedCtl = ctl;
    speedBusy.value = true;
    speed.value = {};
    for (const [i, c] of list.entries()) {
      speed.value = { ...speed.value, [c.lineId]: 'pending' };
      const proxied = opts.usesProxy(i);
      const r = await measure(proxied ? c.url : c.rawUrl, ctl.signal);
      if (ctl.signal.aborted) return;
      speed.value = { ...speed.value, [c.lineId]: r };
      saveSpeed(speedKey(c.sourceId, proxied), r.ok ? r.bytesPerSec : 0, 0.7);
    }
    speedBusy.value = false;
    speedCtl = null;
    const best = list.find((c) => c.lineId === fastest.value);
    if (!best) opts.showToast('所有线路都测不通');
    else if (best.lineId === opts.currentLineId.value) opts.showToast('当前线路就是最快的');
    else opts.showToast(`最快：${best.label}，点它就能切换`);
  }

  async function toggleSpeedSync(on: boolean) {
    syncSpeedsOn.value = on;
    if (!on) {
      await setSyncEnabled(false);
      opts.showToast('已停止同步，这台设备的记录只留在本机');
      return;
    }
    const ok = await setSyncEnabled(true);
    opts.showToast(ok ? `已同步：共 ${Object.keys(loadSpeeds()).length} 条线路的记录` : '同步失败，下次打开播放页时再试');
  }

  async function forgetSpeeds() {
    const synced = syncSpeedsOn.value;
    preferred.value = null;
    try {
      await clearSpeeds();
      opts.showToast(synced ? '已清除测速记录，其他设备同步后也会清除' : '已清除这台设备的测速记录');
    } catch {
      opts.showToast('这台设备的记录已清除，服务器上的没清掉，稍后再试');
    }
  }

  onBeforeUnmount(cancelSpeed);

  return {
    speed,
    speedBusy,
    preferred,
    syncSpeedsOn,
    fastest,
    speedLabel,
    speedTest,
    cancelSpeed,
    resetSpeed,
    toggleSpeedSync,
    forgetSpeeds,
  };
}
