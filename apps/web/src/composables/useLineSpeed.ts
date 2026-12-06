import { type PlayCandidate, speedKey } from '@vodhub/shared';
import { computed, onBeforeUnmount, type Ref, ref } from 'vue';
import { loadSpeeds, saveSpeed } from '../lib/linePrefs.ts';
import { type FasterCandidate, pickProbeCandidates, shouldAutoSwitchToProbed } from '../lib/playMode.ts';
import { measure, type SpeedResult, speedText } from '../lib/speedtest.ts';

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
  let speedCtl: AbortController | null = null;
  let probeCtl: AbortController | null = null;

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

  function cancelProbe() {
    probeCtl?.abort();
    probeCtl = null;
  }

  function cancelSpeed() {
    cancelProbe();
    speedCtl?.abort();
    speedCtl = null;
    speedBusy.value = false;
  }

  function resetSpeed() {
    cancelSpeed();
    speed.value = {};
  }

  /**
   * 慢速线路静默后台探测：仅测其他健康备用线（每条最多 512 KB / 3.5 秒），不重测正在播放的线路。
   * 测速结果会写入本机记录，若发现明显更快的线路则通过回调通知自动切换。
   */
  async function probeBackups(currentIdx: number, currentBps: number): Promise<FasterCandidate | null> {
    if (speedBusy.value || probeCtl) return null;
    const list = opts.candidates.value;
    const targets = pickProbeCandidates(list, currentIdx, loadSpeeds(), opts.usesProxy, Date.now(), 3);
    if (!targets.length) return null;

    const ctl = new AbortController();
    probeCtl = ctl;
    const results: { index: number; candidate: PlayCandidate; result: SpeedResult }[] = [];
    try {
      for (const t of targets) {
        if (ctl.signal.aborted) return null;
        const proxied = opts.usesProxy(t.index);
        const r = await measure(proxied ? t.candidate.url : t.candidate.rawUrl, ctl.signal, {
          maxBytes: 512 * 1024,
          maxSegmentMs: 3500,
        });
        if (ctl.signal.aborted) return null;
        speed.value = { ...speed.value, [t.candidate.lineId]: r };
        saveSpeed(speedKey(t.candidate.sourceId, proxied), r.ok ? r.bytesPerSec : 0, 0.7);
        results.push({ index: t.index, candidate: t.candidate, result: r });
      }
      return shouldAutoSwitchToProbed(currentBps, results);
    } finally {
      if (probeCtl === ctl) probeCtl = null;
    }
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

  onBeforeUnmount(cancelSpeed);

  return {
    speed,
    speedBusy,
    preferred,
    fastest,
    speedLabel,
    speedTest,
    probeBackups,
    cancelProbe,
    cancelSpeed,
    resetSpeed,
  };
}
