/** 与原生 HTMLMediaElement.buffered (TimeRanges) 兼容的最小接口，便于纯函数单测 */
export interface BufferedLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

export function isTimeBuffered(ranges: BufferedLike, sec: number): boolean {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= sec + 0.15 && sec <= ranges.end(i) - 0.05) return true;
  }
  return false;
}

/** 暂停态或去广告断点后可能存在微小 PTS 偏移（如目标 110.0s，实际缓冲从 110.18s 起），找出紧邻目标后的已缓冲起点 */
export function findNearbyBufferedStart(ranges: BufferedLike, sec: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (start > sec && start - sec <= 2.5 && end - start > 0.1) {
      if (best === null || start < best) best = start;
    }
  }
  return best !== null ? best + 0.02 : null;
}
