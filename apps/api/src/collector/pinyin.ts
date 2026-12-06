import { stripVersionSuffix } from '@vodhub/shared';
import { pinyin } from 'pinyin-pro';

/** 生成片名的全拼和首字母，供搜索与合并匹配复用 */
export function titlePinyin(title: string) {
  const plain = stripVersionSuffix(title).replace(/[\s\p{P}\p{S}]/gu, '');
  const full = pinyin(plain, { toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('').toLowerCase();
  const initials = pinyin(plain, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' })
    .join('')
    .toLowerCase();
  return { full, initials };
}
