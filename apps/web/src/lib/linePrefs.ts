import { pruneSpeeds, recordSpeed, type SpeedBook } from '@vodhub/shared';
import { storageGet, storageSet } from './storage.ts';

/** 本机各线路的速度记录（存在 localStorage，仅用于优先选更快线路） */
const KEY = 'vh.lineSpeed';

export function loadSpeeds(): SpeedBook {
  try {
    const raw = JSON.parse(storageGet(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? pruneSpeeds(raw as SpeedBook, Date.now()) : {};
  } catch {
    return {};
  }
}

function writeSpeeds(book: SpeedBook) {
  storageSet(KEY, JSON.stringify(book));
}

/** 记一次本机速度；bps 为 0 表示失败 */
export function saveSpeed(key: string, bps: number, alpha?: number) {
  writeSpeeds(recordSpeed(loadSpeeds(), key, bps, Date.now(), alpha));
}
