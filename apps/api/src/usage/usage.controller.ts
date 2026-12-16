import { Controller, Get, Query } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Auth, type AuthContext } from '../common/auth.decorators.js';

@Controller('usage')
export class UsageController {
  constructor(private readonly db: PrismaService) {}

  @Get('summary')
  async summary(@Auth() auth: AuthContext, @Query('days') days = '30') {
    const since = new Date(Date.now() - Math.min(Number(days) || 30, 365) * 864e5);
    const where = { organizationId: auth.organizationId, createdAt: { gte: since } };
    const sum = { inputTokens: true, outputTokens: true, costUsd: true, latencyMs: true } as const;

    const [totals, errors, byModel, byAgent, models, agents] = await Promise.all([
      this.db.modelCall.aggregate({ where, _count: true, _sum: sum, _avg: { latencyMs: true } }),
      this.db.modelCall.count({ where: { ...where, status: 'error' } }),
      this.db.modelCall.groupBy({ by: ['aiModelId'], where, _count: true, _sum: sum }),
      this.db.modelCall.groupBy({ by: ['agentId'], where, _count: true, _sum: sum }),
      this.db.aiModel.findMany({ where: { organizationId: auth.organizationId }, select: { id: true, displayName: true } }),
      this.db.agent.findMany({ where: { organizationId: auth.organizationId }, select: { id: true, name: true } }),
    ]);
    const modelName = new Map(models.map((m) => [m.id, m.displayName]));
    const agentName = new Map(agents.map((a) => [a.id, a.name]));
    const row = (name: string, g: { _count: number; _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } }) => ({
      name,
      calls: g._count,
      tokens: (g._sum.inputTokens ?? 0) + (g._sum.outputTokens ?? 0),
      costUsd: g._sum.costUsd ?? 0,
    });

    return {
      days: Number(days) || 30,
      calls: totals._count,
      errors,
      inputTokens: totals._sum.inputTokens ?? 0,
      outputTokens: totals._sum.outputTokens ?? 0,
      costUsd: totals._sum.costUsd ?? 0,
      avgLatencyMs: Math.round(totals._avg.latencyMs ?? 0),
      byModel: byModel.map((g) => row(modelName.get(g.aiModelId) ?? 'Deleted model', g)),
      byAgent: byAgent.map((g) => row(g.agentId ? agentName.get(g.agentId) ?? 'Deleted agent' : 'Direct model tests', g)),
    };
  }

  @Get('calls')
  calls(@Auth() auth: AuthContext) {
    return this.db.modelCall.findMany({
      where: { organizationId: auth.organizationId },
      include: { aiModel: { select: { displayName: true } }, agent: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}
