import { describe, expect, it } from 'vitest';
import { guessCategory } from '../src/collector/category-guess.ts';

describe('guessCategory', () => {
  it('名字带“剧”但以“片”结尾的是电影', () => {
    expect(guessCategory('喜剧片')).toBe('movie');
    expect(guessCategory('剧情片')).toBe('movie');
  });

  it('其他常见分类', () => {
    expect(guessCategory('电影')).toBe('movie');
    expect(guessCategory('动作片')).toBe('movie');
    expect(guessCategory('连续剧')).toBe('tv');
    expect(guessCategory('国产剧')).toBe('tv');
    expect(guessCategory('动画片')).toBe('anime');
    expect(guessCategory('综艺')).toBe('variety');
    expect(guessCategory('纪录片')).toBe('documentary');
    expect(guessCategory('记录片')).toBe('documentary');
    expect(guessCategory('大陆纪录片')).toBe('documentary');
    expect(guessCategory('纪实片')).toBe('documentary');
    expect(guessCategory('纪录')).toBe('documentary');
    expect(guessCategory('短剧')).toBeNull();
    expect(guessCategory('伦理片')).toBeNull();
  });
});
