import type { SystemInfo } from '@vodhub/shared';
import type { TaskRunner } from '../jobs/runner.ts';
import type { NotifyService } from '../notify/service.ts';
import type { ImageService } from '../meta/images.ts';
import type { TmdbService } from '../meta/tmdb.ts';
import type { BackupService } from './backups.ts';
import type { OffsiteService } from './offsite.ts';
import type { SettingsService } from './settings.ts';

/** “系统与备份”页的汇总信息 */
export async function systemInfo(d: {
  dbKind: 'pglite' | 'postgres';
  backups: BackupService;
  tmdb: TmdbService;
  images: ImageService;
  imageMaxMb: number;
  settings: SettingsService;
  tasks: TaskRunner;
  notify: NotifyService;
  offsite: OffsiteService;
}): Promise<SystemInfo> {
  const [files, unavailable, tmdbSettings, configured, counts, imgStats, webp, smtp, offsite] = await Promise.all([
    d.backups.list(),
    d.backups.unavailable(),
    d.settings.tmdb(),
    d.tmdb.configured(),
    d.tmdb.counts(),
    d.images.stats(),
    d.images.sharpAvailable(),
    d.notify.smtpInfo(),
    d.offsite.info(),
  ]);
  return {
    db: d.dbKind,
    backups: {
      dir: d.backups.opts.dir,
      keep: d.backups.opts.keep,
      hour: d.backups.opts.hour,
      files,
      available: !unavailable,
      note: unavailable ?? d.backups.lastError,
    },
    tmdb: { configured, apiBase: tmdbSettings.apiBase, language: tmdbSettings.language, counts, lastError: tmdbSettings.lastError },
    images: { enabled: d.images.enabled, dir: d.images.dir, files: imgStats.files, bytes: imgStats.bytes, maxMb: d.imageMaxMb, webp },
    smtp,
    offsite,
    tasks: d.tasks.list(),
  };
}
