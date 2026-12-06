const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 中文数字转整数，支持到“千”：十二 → 12，二十三 → 23，一百零五 → 105。无法识别返回 null。 */
export function chineseToInt(s: string): number | null {
  if (!s) return null;
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) {
      current = CN_DIGIT[ch]!;
    } else if (ch in units) {
      total += (current || 1) * units[ch]!;
      current = 0;
    } else {
      return null;
    }
  }
  return total + current;
}

const EP_SUFFIX = '[集话話期回]';

/**
 * 从选集名中解析集号。
 * 支持：第01集、01、01集、EP1、E01、第一集、第十二话、第1季第3集、“01 HD”。
 * 无法确定集号（如“正片”“HD中字”“20261121”这类日期期数）时返回 null。
 */
export function parseEpisodeNumber(label: string): number | null {
  const s = label.trim().replace(/\s+/g, ' ');
  if (!s) return null;

  let m = s.match(new RegExp(`(?<!\\d)(\\d{1,4})\\s*${EP_SUFFIX}`));
  if (m) return Number(m[1]);

  m = s.match(new RegExp(`第([零〇一二两三四五六七八九十百千]+)${EP_SUFFIX}`));
  if (m) return chineseToInt(m[1]!);

  m = s.match(/(?:^|[^a-z])(?:ep|e)\s*[._-]?\s*(\d{1,4})(?!\d)/i);
  if (m) return Number(m[1]);

  // 纯数字或数字开头（01 / 01 HD / 01_4K），排除日期（≥5 位）
  m = s.match(/^(\d{1,4})(?!\d)(?:$|[^\d])/);
  if (m) return Number(m[1]);

  return null;
}
