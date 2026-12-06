/** 将资源站返回的含 HTML 标签/实体的文本转为安全纯文本 */
export function stripHtmlText(raw: string | null | undefined): string {
  if (!raw) return '';
  if (typeof DOMParser !== 'undefined') {
    return new DOMParser().parseFromString(raw, 'text/html').body.textContent?.trim() ?? '';
  }
  return raw.replace(/<[^>]+>/g, '').trim();
}
