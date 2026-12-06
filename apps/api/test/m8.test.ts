import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { CODE_COOLDOWN_MS, CODE_TTL_MS, CodeCooldownError, EmailCodes } from '../src/services/codes.ts';

let handle: DbHandle;

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
});

afterAll(async () => {
  await handle?.close();
});

describe('邮件验证码', () => {
  it('冷却、错误次数上限、过期、一次性', async () => {
    let t = Date.UTC(2026, 10, 22);
    const codes = new EmailCodes(handle.db, 'secret', () => t);
    const c1 = await codes.issue('u1', 'reset');
    expect(c1).toMatch(/^\d{6}$/);
    await expect(codes.issue('u1', 'reset')).rejects.toBeInstanceOf(CodeCooldownError);
    // 不同用途 / 用户互不影响
    await codes.issue('u1', 'verify');
    const other = await codes.issue('u2', 'reset');

    const wrong = c1 === '000000' ? '111111' : '000000';
    if (other !== c1) expect(await codes.consume('u2', 'reset', null, c1)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, wrong)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c1)).toBe(true);
    expect(await codes.consume('u1', 'reset', null, c1)).toBe(false); // 用过就删

    // 试满 5 次后，正确的也不行
    t += CODE_COOLDOWN_MS;
    const c2 = await codes.issue('u1', 'reset');
    const bad = c2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await codes.consume('u1', 'reset', null, bad)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c2)).toBe(false);

    // 过期
    t += CODE_COOLDOWN_MS;
    const c3 = await codes.issue('u1', 'reset');
    t += CODE_TTL_MS;
    expect(await codes.consume('u1', 'reset', null, c3)).toBe(false);

    // 重新发送会作废旧的
    const c4 = await codes.issue('u1', 'reset');
    t += CODE_COOLDOWN_MS;
    const c5 = await codes.issue('u1', 'reset');
    if (c4 !== c5) expect(await codes.consume('u1', 'reset', null, c4)).toBe(false);
    expect(await codes.consume('u1', 'reset', null, c5)).toBe(true);
  });
});
