import { isSafeRegexPattern } from '@vodhub/shared';
import { z } from 'zod';
import { AppError } from '../errors.ts';

export const id = z.coerce.number().int().positive();
export const idParam = z.object({ id });
export const page = z.coerce.number().int().min(1).max(10000).default(1);
export const seconds = z
  .number()
  .min(0)
  .max(6 * 3600)
  .nullable();
export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM');
export const userKeyParam = z.object({ key: z.string().min(1).max(40) });

/** 兼容 sendBeacon 的 text/plain 字符串 JSON 请求体 */
export const parseTextBody = (body: unknown) => {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    throw new AppError('请求体不是合法的 JSON', 400);
  }
};

/** 采集源字段（不带默认值，PATCH 只更新传入的字段） */
export const sourceFields = z.object({
  name: z.string().trim().min(1).max(40),
  apiUrl: z
    .string()
    .trim()
    .url()
    .refine((u) => /^https?:\/\//i.test(u), '只支持 http / https 地址'),
  format: z.enum(['json', 'xml']),
  enabled: z.boolean(),
  weight: z.number().int().min(0).max(1000),
  requestIntervalMs: z.number().int().min(0).max(60000),
  headers: z.record(z.string(), z.string()),
  adFilter: z.boolean(),
  backupUrls: z
    .array(
      z
        .string()
        .trim()
        .url()
        .refine((u) => /^https?:\/\//i.test(u), '只支持 http / https 地址'),
    )
    .max(5),
});

export const sourceInput = sourceFields.extend({
  format: sourceFields.shape.format.default('json'),
  enabled: sourceFields.shape.enabled.default(true),
  weight: sourceFields.shape.weight.default(50),
  requestIntervalMs: sourceFields.shape.requestIntervalMs.default(500),
  headers: sourceFields.shape.headers.default({}),
  adFilter: sourceFields.shape.adFilter.default(true),
  backupUrls: sourceFields.shape.backupUrls.default([]),
});

const adRuleFields = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(['host', 'path', 'regex']),
  pattern: z.string().trim().min(1).max(300),
  points: z.number().int().min(0).max(1000),
  sourceId: z.number().int().positive().nullable(),
  enabled: z.boolean(),
});

/** 校验去广告自定义正则的语法合法性与防 ReDoS 安全性 */
export function checkAdRegex(r: { kind?: string; pattern?: string }, ctx: z.RefinementCtx) {
  if (r.kind !== 'regex' || !r.pattern) return;
  try {
    new RegExp(r.pattern);
  } catch {
    ctx.addIssue({ code: 'custom', message: '正则表达式无效', path: ['pattern'] });
    return;
  }
  if (!isSafeRegexPattern(r.pattern)) {
    ctx.addIssue({
      code: 'custom',
      message: '正则表达式存在回溯安全风险（禁止嵌套量词、反向引用或过多无界通配符）',
      path: ['pattern'],
    });
  }
}

export const adRuleInput = adRuleFields
  .extend({
    points: adRuleFields.shape.points.default(100),
    sourceId: adRuleFields.shape.sourceId.default(null),
    enabled: adRuleFields.shape.enabled.default(true),
  })
  .superRefine(checkAdRegex);

export const adRulePatch = adRuleFields.partial().superRefine(checkAdRegex);

export const historyInput = z.object({
  videoId: id,
  epKey: z.string().regex(/^[ns]\d+$/),
  epLabel: z.string().max(100),
  lineId: z.number().int().positive().nullable(),
  positionSec: z.number().min(0),
  durationSec: z.number().min(0),
});

export const notifyPrefsInput = z
  .object({
    mode: z.enum(['realtime', 'digest']),
    digestTime: hhmm,
    quietEnabled: z.boolean(),
    quietStart: hhmm,
    quietEnd: hhmm,
    finishedAlert: z.boolean(),
    onlineAlert: z.boolean(),
    lineAlert: z.boolean(),
    systemAlert: z.boolean(),
  })
  .partial();
