import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MODE_LABEL,
  ROUTING_MODES,
  rankModels,
  type ModelStats,
  type Ranked,
  type RoutingMode,
} from './ranking.js';

export type Tier = 'fast' | 'balanced' | 'strong';
export const TIERS: Tier[] = ['fast', 'balanced', 'strong'];
/** Which tiers to try, in order, for each tier a task asks for. */
export const TIER_ORDER: Record<Tier, Tier[]> = {
  strong: ['strong', 'balanced', 'fast'],
  balanced: ['balanced', 'strong', 'fast'],
  fast: ['fast', 'balanced', 'strong'],
};
const WINDOW_DAYS = 30;

@Injectable()
export class RoutingService {
  constructor(private readonly db: PrismaService) {}

  async mode(organizationId: string): Promise<RoutingMode> {
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { routingMode: true },
    });
    return (ROUTING_MODES as readonly string[]).includes(org.routingMode)
      ? (org.routingMode as RoutingMode)
      : 'balanced';
  }

  async setMode(organizationId: string, mode: RoutingMode) {
    await this.db.organization.update({
      where: { id: organizationId },
      data: { routingMode: mode },
    });
  }

  /** What really happened with each model over the last 30 days. */
  async stats(organizationId: string): Promise<Map<string, ModelStats>> {
    const since = new Date(Date.now() - WINDOW_DAYS * 864e5);
    const [byStatus, evals] = await Promise.all([
      this.db.modelCall.groupBy({
        by: ['aiModelId', 'status'],
        where: { organizationId, createdAt: { gte: since } },
        _count: true,
        _avg: { latencyMs: true },
      }),
      this.db.evalResult.findMany({
        where: {
          score: { not: null },
          run: {
            organizationId,
            agentModelId: { not: null },
            startedAt: { gte: since },
          },
        },
        select: { score: true, run: { select: { agentModelId: true } } },
      }),
    ]);
    const out = new Map<string, ModelStats>();
    const get = (id: string) =>
      out.get(id) ??
      out
        .set(id, {
          calls: 0,
          errors: 0,
          avgLatencyMs: null,
          evalCases: 0,
          evalAvgScore: null,
        })
        .get(id)!;
    for (const g of byStatus) {
      const s = get(g.aiModelId);
      s.calls += g._count;
      if (g.status === 'error') s.errors += g._count;
      else s.avgLatencyMs = g._avg.latencyMs;
    }
    const sums = new Map<string, number>();
    for (const e of evals) {
      const id = e.run.agentModelId!;
      get(id).evalCases++;
      sums.set(id, (sums.get(id) ?? 0) + (e.score ?? 0));
    }
    for (const [id, sum] of sums)
      get(id).evalAvgScore = sum / get(id).evalCases;
    return out;
  }

  /** Enabled real (non-test) models of the workspace. */
  private models(organizationId: string) {
    return this.db.aiModel.findMany({
      where: {
        organizationId,
        enabled: true,
        provider: { enabled: true, type: { not: 'mock' } },
      },
      orderBy: { displayName: 'asc' },
    });
  }

  private facts = (
    m: Awaited<ReturnType<RoutingService['models']>>[number],
  ) => ({
    id: m.id,
    name: m.displayName,
    tier: m.tier,
    inputPricePerM: m.inputPricePerM,
    outputPricePerM: m.outputPricePerM,
  });

  /** The ranking for a tier: the first tier (in fallback order) that has any model. */
  private rankTier(
    models: Awaited<ReturnType<RoutingService['models']>>,
    tier: Tier,
    stats: Map<string, ModelStats>,
    mode: RoutingMode,
  ) {
    for (const t of TIER_ORDER[tier]) {
      const inTier = models.filter((m) => m.tier === t);
      if (inTier.length)
        return {
          usedTier: t,
          ranking: rankModels(inTier.map(this.facts), stats, mode),
        };
    }
    return { usedTier: null, ranking: [] as Ranked[] };
  }

  /** The model a task of this tier should use; null = use the agent's own model. */
  async pick(organizationId: string, tier: Tier) {
    const [models, mode] = await Promise.all([
      this.models(organizationId),
      this.mode(organizationId),
    ]);
    const stats =
      mode === 'fixed'
        ? new Map<string, ModelStats>()
        : await this.stats(organizationId);
    const { ranking } = this.rankTier(models, tier, stats, mode);
    return ranking[0]
      ? { id: ranking[0].id, name: ranking[0].name, why: ranking[0].why, mode }
      : null;
  }

  /** Everything the Routing panel shows: the mode and, for each tier, who would be chosen and why. */
  async overview(organizationId: string) {
    const [models, mode, stats] = await Promise.all([
      this.models(organizationId),
      this.mode(organizationId),
      this.stats(organizationId),
    ]);
    return {
      mode,
      modes: ROUTING_MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })),
      untiered: models.filter((m) => !m.tier).map((m) => m.displayName),
      tiers: TIERS.map((tier) => {
        const { usedTier, ranking } = this.rankTier(models, tier, stats, mode);
        return { tier, usedTier, ranking };
      }),
    };
  }
}
