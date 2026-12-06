import type { FavoriteFolder, FavoriteItem, FavoritesData } from '@vodhub/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { favoriteFolders, favorites, subscriptions, videos, watchHistory } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { type CardRow, cardColumns, toCard } from './video-cards.ts';

export class FavoriteError extends AppError {}

const MAX_FOLDERS = 20;
const MAX_FOLDER_NAME = 20;
const MAX_NOTE = 200;

/** 收藏与自定义片单分组管理 */
export class FavoritesService {
  constructor(private readonly db: Db) {}

  async isFavorite(userKey: string, videoId: number) {
    const [f] = await this.db
      .select({ v: favorites.videoId })
      .from(favorites)
      .where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)));
    return !!f;
  }

  /** 收藏；影片不存在返回 false */
  async addFavorite(userKey: string, videoId: number) {
    const [v] = await this.db.select({ id: videos.id }).from(videos).where(eq(videos.id, videoId));
    if (!v) return false;
    await this.db.insert(favorites).values({ userKey, videoId }).onConflictDoNothing();
    return true;
  }

  async removeFavorite(userKey: string, videoId: number) {
    await this.db.delete(favorites).where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)));
  }

  /** 收藏列表（最近收藏的在前），附带看到哪了、是否在追，以及分组 */
  async favorites(userKey: string): Promise<FavoritesData> {
    const rows = await this.db
      .select({
        v: cardColumns,
        addedAt: favorites.createdAt,
        folderId: favorites.folderId,
        note: favorites.note,
        h: watchHistory,
        sub: subscriptions.id,
      })
      .from(favorites)
      .innerJoin(videos, eq(videos.id, favorites.videoId))
      .leftJoin(watchHistory, and(eq(watchHistory.userKey, userKey), eq(watchHistory.videoId, favorites.videoId)))
      .leftJoin(subscriptions, and(eq(subscriptions.userKey, userKey), eq(subscriptions.videoId, favorites.videoId)))
      .where(eq(favorites.userKey, userKey))
      .orderBy(desc(favorites.createdAt))
      .limit(500);
    const items: FavoriteItem[] = rows.map((r) => ({
      video: toCard(r.v as CardRow),
      addedAt: r.addedAt.toISOString(),
      history: r.h
        ? {
            epLabel: r.h.epLabel,
            positionSec: r.h.positionSec,
            durationSec: r.h.durationSec,
            updatedAt: r.h.updatedAt.toISOString(),
          }
        : null,
      following: r.sub != null,
      folderId: r.folderId,
      note: r.note,
    }));
    const counts = new Map<number, number>();
    for (const i of items) if (i.folderId != null) counts.set(i.folderId, (counts.get(i.folderId) ?? 0) + 1);
    const folders = (await this.folderRows(userKey)).map((f) => ({
      id: f.id,
      name: f.name,
      count: counts.get(f.id) ?? 0,
    }));
    return { items, folders };
  }

  private folderRows(userKey: string) {
    return this.db
      .select({ id: favoriteFolders.id, name: favoriteFolders.name })
      .from(favoriteFolders)
      .where(eq(favoriteFolders.userKey, userKey))
      .orderBy(favoriteFolders.sort, favoriteFolders.id);
  }

  /** 改收藏的分组 / 备注；没收藏过返回 false */
  async updateFavorite(userKey: string, videoId: number, patch: { folderId?: number | null; note?: string }) {
    const set: { folderId?: number | null; note?: string } = {};
    if (patch.folderId !== undefined) {
      if (patch.folderId !== null && !(await this.folderRows(userKey)).some((f) => f.id === patch.folderId))
        throw new FavoriteError('分组不存在');
      set.folderId = patch.folderId;
    }
    if (patch.note !== undefined) {
      const note = patch.note.trim();
      if (note.length > MAX_NOTE) throw new FavoriteError(`备注最多 ${MAX_NOTE} 个字`);
      set.note = note;
    }
    if (!Object.keys(set).length) return this.isFavorite(userKey, videoId);
    const done = await this.db
      .update(favorites)
      .set(set)
      .where(and(eq(favorites.userKey, userKey), eq(favorites.videoId, videoId)))
      .returning({ v: favorites.videoId });
    return done.length > 0;
  }

  private async folderName(userKey: string, raw: string, exceptId?: number) {
    const name = raw.trim();
    if (!name) throw new FavoriteError('分组名不能为空');
    if (name.length > MAX_FOLDER_NAME) throw new FavoriteError(`分组名最多 ${MAX_FOLDER_NAME} 个字`);
    const rows = await this.folderRows(userKey);
    if (rows.some((f) => f.name === name && f.id !== exceptId)) throw new FavoriteError('已经有同名的分组');
    return { name, rows };
  }

  async createFolder(userKey: string, raw: string): Promise<FavoriteFolder> {
    const { name, rows } = await this.folderName(userKey, raw);
    if (rows.length >= MAX_FOLDERS) throw new FavoriteError(`最多 ${MAX_FOLDERS} 个分组`);
    const [row] = await this.db
      .insert(favoriteFolders)
      .values({ userKey, name, sort: rows.length })
      .returning({ id: favoriteFolders.id, name: favoriteFolders.name });
    return { ...row!, count: 0 };
  }

  async renameFolder(userKey: string, id: number, raw: string) {
    const { name } = await this.folderName(userKey, raw, id);
    const done = await this.db
      .update(favoriteFolders)
      .set({ name })
      .where(and(eq(favoriteFolders.userKey, userKey), eq(favoriteFolders.id, id)))
      .returning({ id: favoriteFolders.id });
    if (!done.length) throw new FavoriteError('分组不存在');
  }

  /** 删除分组：里面的收藏变成未分组 */
  async deleteFolder(userKey: string, id: number) {
    await this.db.delete(favoriteFolders).where(and(eq(favoriteFolders.userKey, userKey), eq(favoriteFolders.id, id)));
  }
}
