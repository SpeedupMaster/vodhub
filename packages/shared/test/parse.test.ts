import { describe, expect, it } from 'vitest';
import {
  chineseToInt,
  episodeKey,
  normalizeTitle,
  parseEpisodeNumber,
  parsePlayData,
  stripVersionSuffix,
} from '../src/index.ts';

describe('chineseToInt', () => {
  it.each([
    ['一', 1],
    ['十', 10],
    ['十二', 12],
    ['二十', 20],
    ['二十三', 23],
    ['一百零五', 105],
    ['两', 2],
  ])('%s → %d', (s, n) => expect(chineseToInt(s)).toBe(n));
  it('rejects non-numerals', () => expect(chineseToInt('上')).toBeNull());
});

describe('parseEpisodeNumber', () => {
  it.each([
    ['第01集', 1],
    ['第12集', 12],
    ['01', 1],
    ['1', 1],
    ['01集', 1],
    ['EP3', 3],
    ['E07', 7],
    ['ep.12', 12],
    ['第一集', 1],
    ['第十二话', 12],
    ['第1季第3集', 3],
    ['01 HD', 1],
    ['第05期', 5],
    ['第3回', 3],
  ])('%s → %d', (label, n) => expect(parseEpisodeNumber(label)).toBe(n));

  it.each(['正片', 'HD中字', '20261121', '第20261121期', 'TC抢先版', ''])('%s → null', (label) => {
    expect(parseEpisodeNumber(label)).toBeNull();
  });
});

describe('parsePlayData', () => {
  it('splits lines and episodes', () => {
    const lines = parsePlayData(
      'ffm3u8$$$ffyun',
      '第01集$https://a.example/1/index.m3u8#第02集$https://a.example/2/index.m3u8$$$第01集$https://share.example/x$$$',
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ name: 'ffm3u8', isHls: true });
    expect(lines[0]!.episodes.map((e) => [e.sort, e.label, e.epNo])).toEqual([
      [0, '第01集', 1],
      [1, '第02集', 2],
    ]);
    expect(lines[1]).toMatchObject({ name: 'ffyun', isHls: false });
  });

  it('handles missing labels, junk entries and query strings', () => {
    const [line] = parsePlayData('x', 'https://a.example/1.m3u8?t=1#bad$notaurl#$https://a.example/2.m3u8');
    expect(line!.episodes.map((e) => e.label)).toEqual(['第1集', '第2集']);
    expect(line!.isHls).toBe(true);
  });

  it('names unnamed lines', () => {
    const lines = parsePlayData('', '正片$https://a.example/m.m3u8');
    expect(lines[0]!.name).toBe('线路1');
    expect(episodeKey(lines[0]!.episodes[0]!)).toBe('s0');
  });
});

describe('normalizeTitle', () => {
  it.each([
    ['雾港来信', '雾港来信'],
    ['雾港来信 [TV版]', '雾港来信'],
    ['雾港来信（国语版）', '雾港来信'],
    ['雾港来信 国语 完结', '雾港来信'],
    ['山海旧事 第二季', '山海旧事第2季'],
    ['山海旧事第2季', '山海旧事第2季'],
    ['Ｆｕｌｌ·Width  Title!', 'fullwidthtitle'],
    ['名侦探 剧场版', '名侦探剧场版'],
  ])('%s → %s', (input, out) => expect(normalizeTitle(input)).toBe(out));

  it('keeps the title when it is only a suffix word', () => {
    expect(stripVersionSuffix('完结')).toBe('完结');
  });
});
