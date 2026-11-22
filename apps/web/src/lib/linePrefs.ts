import { pruneSpeeds, recordSpeed, type SpeedBook } from '@vodhub/shared';

/** 这台设备上各线路的速度记录（只存在本机，不上传） */
const KEY = 'vh.lineSpeed';

export function loadSpeeds(): SpeedBook {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? pruneSpeeds(raw as SpeedBook, Date.now()) : {};
  } catch {
    return {};
  }
}

/** 记一次速度；bps 为 0 表示失败 */
export function saveSpeed(key: string, bps: number, alpha?: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify(recordSpeed(loadSpeeds(), key, bps, Date.now(), alpha)));
  } catch {
    // 隐私模式 / 存储满了：不记
  }
}

export function clearSpeeds() {
  localStorage.removeItem(KEY);
}
