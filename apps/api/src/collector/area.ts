/**
 * 资源站的地区字段写法五花八门：“国产 / 大陆 / 中国大陆”是一回事，“港台”是两个地区，
 * 分隔符有逗号、斜杠、空格，还有被截断的“沙特阿拉”。统一成标准名称、用英文逗号连接。
 */

/** 别名 → 标准名称；一个别名可以对应多个地区（港台） */
const ALIASES: Record<string, string[]> = {
  国产: ['中国大陆'],
  大陆: ['中国大陆'],
  内地: ['中国大陆'],
  中国: ['中国大陆'],
  中国内地: ['中国大陆'],
  华语: ['中国大陆'],
  香港: ['中国香港'],
  港: ['中国香港'],
  台湾: ['中国台湾'],
  台: ['中国台湾'],
  澳门: ['中国澳门'],
  港台: ['中国香港', '中国台湾'],
  南韩: ['韩国'],
  韩国语: ['韩国'],
  韩: ['韩国'],
  日: ['日本'],
  美: ['美国'],
  英: ['英国'],
  法: ['法国'],
  德: ['德国'],
  加: ['加拿大'],
  泰: ['泰国'],
  沙特: ['沙特阿拉伯'],
  沙特阿拉: ['沙特阿拉伯'],
  俄国: ['俄罗斯'],
  前苏联: ['苏联'],
};
/** 没有意义的值，丢掉 */
const NOISE = new Set(['其他', '其它', '未知', '暂无', '无', '不详', '全部', '-', '—']);

/** 把一个地区字段拆成标准名称列表，去重，保持原顺序（第一个是主要地区） */
export function areaTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(/[,，、/|;；\s]+/)) {
    const t = part.trim();
    if (!t || NOISE.has(t)) continue;
    for (const name of ALIASES[t] ?? [t]) if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** 入库用：标准化后用英文逗号连接；什么都没剩下时为 null */
export function normalizeArea(raw: string | null | undefined): string | null {
  const t = areaTokens(raw);
  return t.length ? t.join(',') : null;
}
