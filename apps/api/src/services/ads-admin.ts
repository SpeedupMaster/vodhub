import { BUILTIN_AD_RULES, type AdFilterSettings, type AdRulesOverview } from '@vodhub/shared';
import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { adRules, sources } from '../db/schema.ts';
import type { FingerprintService } from '../ads/fingerprints.ts';
import type { HlsProxy } from '../hls/proxy.ts';
import type { SettingsService } from './settings.ts';

export interface AdRuleInput {
  name: string;
  kind: 'host' | 'path' | 'regex';
  pattern: string;
  points: number;
  sourceId: number | null;
  enabled: boolean;
}

export class AdsAdminService {
  constructor(
    private db: Db,
    private settings: SettingsService,
    private proxy: HlsProxy,
    private fingerprints: FingerprintService,
  ) {}

  async overview(): Promise<AdRulesOverview> {
    const [settings, hits, rows, fp] = await Promise.all([
      this.settings.adFilter(),
      this.proxy.hits7d(),
      this.db
        .select({ r: adRules, sourceName: sources.name })
        .from(adRules)
        .leftJoin(sources, eq(sources.id, adRules.sourceId))
        .orderBy(asc(adRules.id)),
      this.fingerprints.counts(),
    ]);
    return {
      settings,
      builtin: BUILTIN_AD_RULES.map((r) => ({ ...r, hits7d: hits.get(r.id) ?? 0 })),
      rules: rows.map(({ r, sourceName }) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        pattern: r.pattern,
        points: r.points,
        sourceId: r.sourceId,
        sourceName,
        enabled: r.enabled,
        hits7d: hits.get(`C${r.id}`) ?? 0,
      })),
      fingerprints: { active: fp.auto + fp.manual, candidates: fp.candidate },
    };
  }

  async updateSettings(patch: Partial<AdFilterSettings>) {
    const next = await this.settings.setAdFilter(patch);
    this.proxy.invalidate();
    if (patch.fingerprintMinVideos != null) await this.fingerprints.reapplyThreshold();
    return next;
  }

  async createRule(input: AdRuleInput) {
    const [row] = await this.db.insert(adRules).values(input).returning({ id: adRules.id });
    this.proxy.invalidate();
    return row!.id;
  }

  async updateRule(id: number, patch: Partial<AdRuleInput>) {
    const rows = await this.db.update(adRules).set(patch).where(eq(adRules.id, id)).returning({ id: adRules.id });
    this.proxy.invalidate();
    return rows.length > 0;
  }

  async deleteRule(id: number) {
    await this.db.delete(adRules).where(eq(adRules.id, id));
    this.proxy.invalidate();
  }
}
