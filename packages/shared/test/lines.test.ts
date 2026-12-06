import { describe, expect, it } from 'vitest';
import { lineLabels, versionTags } from '../src/lines.ts';

describe('版本标签', () => {
  it('取各片名去掉影片名后的部分', () => {
    expect(versionTags(['你却爱着一个他国语', '你却爱着一个他泰语', '你却爱着一个他泰语'], '你却爱着一个他')).toEqual([
      '国语',
      '泰语',
      '泰语',
    ]);
    expect(versionTags(['某剧', '某剧 [TV版]'], '某剧')).toEqual([null, 'TV版']);
    expect(versionTags(['某剧(国语)', '某剧（粤语）'], '某剧')).toEqual(['国语', '粤语']);
  });

  it('按影片名切，不会把共同的“国”字切掉', () => {
    expect(versionTags(['X国语', 'X国粤双语'], 'X')).toEqual(['国语', '国粤双语']);
  });

  it('影片名对不上时退回共同开头', () => {
    expect(versionTags(['你却爱着一个他国语', '你却爱着一个他泰语'], '你却爱着一个他国语')).toEqual(['国语', '泰语']);
  });

  it('片名都一样、或差异太长时不给标签', () => {
    expect(versionTags(['某剧', '某剧', '某剧 '], '某剧')).toEqual([null, null, null]);
    expect(versionTags(['A', 'B这是一个完全不同而且很长很长的片名'])).toEqual(['A', null]);
  });

  it('合并了不同译名（无共同开头）时，不把完整片名当成版本标签', () => {
    expect(versionTags(['复仇公主斯嘉丽', '复仇公主斯嘉丽', '无尽的斯嘉丽'], '复仇公主斯嘉丽')).toEqual([
      null,
      null,
      null,
    ]);
    expect(versionTags(['复仇公主斯嘉丽', '复仇公主斯嘉丽 粤语', '无尽的斯嘉丽'], '复仇公主斯嘉丽')).toEqual([
      null,
      '粤语',
      null,
    ]);
  });
});

describe('线路展示名', () => {
  const l = (id: number, sourceName: string, name: string, version: string | null = null) => ({
    id,
    sourceName,
    name,
    version,
  });

  it('每个源一条线路时只显示源名', () => {
    expect([...lineLabels([l(1, '甲', 'am3u8'), l(2, '乙', 'bm3u8')]).values()]).toEqual(['甲', '乙']);
  });

  it('同一个源多个版本时带版本', () => {
    const m = lineLabels([l(1, '甲', 'ik', '国语'), l(2, '甲', 'ik', '泰语'), l(3, '乙', 'md', '泰语')]);
    expect([...m.values()]).toEqual(['甲 · 国语', '甲 · 泰语', '乙 · 泰语']);
  });

  it('仍重复时补线路名，线路名也一样时补序号', () => {
    expect([...lineLabels([l(1, '甲', 'ik'), l(2, '甲', 'hd')]).values()]).toEqual(['甲 · ik', '甲 · hd']);
    expect([...lineLabels([l(1, '甲', 'ik'), l(2, '甲', 'ik')]).values()]).toEqual(['甲 · 1', '甲 · 2']);
  });
});
