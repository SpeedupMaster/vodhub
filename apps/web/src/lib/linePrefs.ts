import { pruneSpeeds, recordSpeed, type SpeedBook } from '@vodhub/shared';

/** 本机各线路的速度记录（存在 localStorage，仅用于优先选更快线路） */
const KEY = 'vh.lineSpeed';

export function loadSpeeds(): SpeedBook {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? pruneSpeeds(raw as SpeedBook, Date.now()) : {};
  } catch {
    return {};
  }
}

function writeSpeeds(book: SpeedBook) {
  try {
    localStorage.setItem(KEY, JSON.stringify(book));
  } catch {
    // 隐私模式 / 存储满了：不记
  }
}

/** 记一次本机速度；bps 为 0 表示失败 */
export function saveSpeed(key: string, bps: number, alpha?: number) {
  writeSpeeds(recordSpeed(loadSpeeds(), key, bps, Date.now(), alpha));
}
