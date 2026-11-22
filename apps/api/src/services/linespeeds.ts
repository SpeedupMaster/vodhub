import { mergeSpeeds, type SpeedBook, type SpeedSync } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { lineSpeeds } from '../db/schema.ts';

/** 设备时钟可能比服务器快一点；再往后的时间当成“现在” */
const CLOCK_SKEW_MS = 5 * 60_000;

/** 上传的测速记录：key 是“源 id:p|d”，最多 200 条（和 pruneSpeeds 一致，多一点余量） */
export const speedBookSchema = z
  .record(
    z.string().regex(/^\d{1,9}:[pd]$/),
    z.object({
      bps: z.number().finite().min(0).max(1e10),
      at: z.number().int().min(0),
      n: z.number().int().min(1).max(1_000_000),
    }),
  )
  .refine((b) => Object.keys(b).length <= 400, '记录太多');

/** 线路测速记录的多设备同步（M11）：同一个账号的设备各自上传，服务器按“每条线路取较新的一次”合并 */
export class LineSpeedService {
  constructor(
    private db: Db,
    private now: () => number = Date.now,
  ) {}

  async get(userKey: string): Promise<SpeedSync> {
    const [row] = await this.db.select().from(lineSpeeds).where(eq(lineSpeeds.userKey, userKey));
    const clearedAt = row?.clearedAt?.getTime() ?? null;
    return { book: row ? mergeSpeeds(row.book, {}, this.now(), clearedAt) : {}, clearedAt };
  }

  /** 把设备上的记录并进来，返回合并后的完整记录（设备用它覆盖本机） */
  async merge(userKey: string, incoming: SpeedBook): Promise<SpeedSync> {
    const now = this.now();
    const book: SpeedBook = {};
    for (const [k, s] of Object.entries(incoming)) book[k] = s.at > now + CLOCK_SKEW_MS ? { ...s, at: now } : s;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(lineSpeeds).where(eq(lineSpeeds.userKey, userKey)).for('update');
      const clearedAt = row?.clearedAt?.getTime() ?? null;
      const merged = mergeSpeeds(row?.book ?? {}, book, now, clearedAt);
      await tx
        .insert(lineSpeeds)
        .values({ userKey, book: merged, updatedAt: new Date(now) })
        .onConflictDoUpdate({ target: lineSpeeds.userKey, set: { book: merged, updatedAt: new Date(now) } });
      return { book: merged, clearedAt };
    });
  }

  /** 清空，并记下清除时间：其他设备下次同步时也会丢掉更早的记录 */
  async clear(userKey: string): Promise<SpeedSync> {
    const now = new Date(this.now());
    await this.db
      .insert(lineSpeeds)
      .values({ userKey, book: {}, clearedAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: lineSpeeds.userKey, set: { book: {}, clearedAt: now, updatedAt: now } });
    return { book: {}, clearedAt: now.getTime() };
  }
}
