import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY = 864e5;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const pct = (sorted: number[], p: number) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)]
    : 0;

export interface Alert {
  id: string;
  severity: 'warning' | 'critical';
  kind: 'budget' | 'forecast' | 'errors' | 'quality';
  title: string;
  detail: string;
  agentId?: string;
}

@Injectable()
export class MonitoringService {
  constructor(private readonly db: PrismaService) {}

  /** Spend this calendar month (UTC), the straight-line forecast for month end, and the budget. */
  async budget(organizationId: string, now = new Date()) {
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const daysInMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const [org, agg] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { monthlyBudgetUsd: true, hardBudgetStop: true },
      }),
      this.db.modelCall.aggregate({
        where: { organizationId, createdAt: { gte: start } },
        _sum: { costUsd: true },
      }),
    ]);
    const spent = agg._sum.costUsd ?? 0;
    const elapsed = Math.max((now.getTime() - start.getTime()) / DAY, 1);
    const forecast = (spent / elapsed) * daysInMonth;
    const budget = org.monthlyBudgetUsd;
    return {
      month: start.toISOString().slice(0, 7),
      budgetUsd: budget,
      hardStop: org.hardBudgetStop,
      spentUsd: spent,
      forecastUsd: forecast,
      usedPercent: budget ? (spent / budget) * 100 : null,
      daysLeft: Math.max(daysInMonth - Math.floor(elapsed), 0),
    };
  }

  async setBudget(
    organizationId: string,
    value: number | null,
    hardStop?: boolean,
  ) {
    await this.db.organization.update({
      where: { id: organizationId },
      data: {
        monthlyBudgetUsd: value,
        ...(hardStop !== undefined && {
          hardBudgetStop: hardStop && value !== null,
        }),
      },
    });
    return this.budget(organizationId);
  }

  async overview(organizationId: string, days: number, now = new Date()) {
    const since = new Date(now.getTime() - days * DAY);
    const [calls, agents, models, ratings] = await Promise.all([
      this.db.modelCall.findMany({
        where: { organizationId, createdAt: { gte: since } },
        select: {
          agentId: true,
          aiModelId: true,
          status: true,
          error: true,
          latencyMs: true,
          costUsd: true,
          inputTokens: true,
          outputTokens: true,
          createdAt: true,
        },
      }),
      this.db.agent.findMany({
        where: { organizationId },
        select: { id: true, name: true },
      }),
      this.db.aiModel.findMany({
        where: { organizationId },
        select: { id: true, displayName: true },
      }),
      this.db.conversationMessage.findMany({
        where: {
          role: 'assistant',
          rating: { not: null },
          ratedAt: { gte: since },
          conversation: { organizationId },
        },
        select: {
          rating: true,
          ratedAt: true,
          conversation: { select: { agentId: true } },
        },
      }),
    ]);
    const agentName = new Map(agents.map((a) => [a.id, a.name]));
    const modelName = new Map(models.map((m) => [m.id, m.displayName]));

    const daily = new Map<
      string,
      {
        calls: number;
        errors: number;
        costUsd: number;
        latencies: number[];
        up: number;
        down: number;
      }
    >();
    for (let i = days - 1; i >= 0; i--)
      daily.set(dayKey(new Date(now.getTime() - i * DAY)), {
        calls: 0,
        errors: 0,
        costUsd: 0,
        latencies: [],
        up: 0,
        down: 0,
      });
    const group = (key: (c: (typeof calls)[number]) => string) => {
      const m = new Map<
        string,
        {
          calls: number;
          errors: number;
          costUsd: number;
          tokens: number;
          latencies: number[];
        }
      >();
      for (const c of calls) {
        const k = key(c);
        const g = m.get(k) ?? {
          calls: 0,
          errors: 0,
          costUsd: 0,
          tokens: 0,
          latencies: [],
        };
        g.calls++;
        if (c.status === 'error') g.errors++;
        g.costUsd += c.costUsd;
        g.tokens += c.inputTokens + c.outputTokens;
        if (c.status === 'ok') g.latencies.push(c.latencyMs);
        m.set(k, g);
      }
      return m;
    };
    const errorCounts = new Map<string, number>();
    for (const c of calls) {
      const d = daily.get(dayKey(c.createdAt));
      if (d) {
        d.calls++;
        d.costUsd += c.costUsd;
        if (c.status === 'error') d.errors++;
        else d.latencies.push(c.latencyMs);
      }
      if (c.status === 'error') {
        const msg = (c.error ?? 'Unknown error')
          .replace(/\s+/g, ' ')
          .slice(0, 140);
        errorCounts.set(msg, (errorCounts.get(msg) ?? 0) + 1);
      }
    }
    const ratingByAgent = new Map<string, { up: number; down: number }>();
    for (const r of ratings) {
      const d = r.ratedAt ? daily.get(dayKey(r.ratedAt)) : undefined;
      if (d) r.rating === 1 ? d.up++ : d.down++;
      const g = ratingByAgent.get(r.conversation.agentId) ?? { up: 0, down: 0 };
      r.rating === 1 ? g.up++ : g.down++;
      ratingByAgent.set(r.conversation.agentId, g);
    }

    const stat = (g: {
      calls: number;
      errors: number;
      costUsd: number;
      tokens: number;
      latencies: number[];
    }) => {
      const l = [...g.latencies].sort((a, b) => a - b);
      return {
        calls: g.calls,
        errors: g.errors,
        successRate: g.calls ? 1 - g.errors / g.calls : 1,
        avgLatencyMs: l.length
          ? Math.round(l.reduce((s, x) => s + x, 0) / l.length)
          : 0,
        p95LatencyMs: pct(l, 0.95),
        costUsd: g.costUsd,
        tokens: g.tokens,
      };
    };
    const total = {
      calls: 0,
      errors: 0,
      costUsd: 0,
      tokens: 0,
      latencies: [] as number[],
    };
    for (const g of group(() => 'all').values()) Object.assign(total, g);

    return {
      days,
      totals: {
        ...stat(total),
        thumbsUp: ratings.filter((r) => r.rating === 1).length,
        thumbsDown: ratings.filter((r) => r.rating === -1).length,
      },
      daily: [...daily].map(([date, d]) => {
        const l = [...d.latencies].sort((a, b) => a - b);
        return {
          date,
          calls: d.calls,
          errors: d.errors,
          costUsd: d.costUsd,
          avgLatencyMs: l.length
            ? Math.round(l.reduce((s, x) => s + x, 0) / l.length)
            : 0,
          thumbsUp: d.up,
          thumbsDown: d.down,
        };
      }),
      byAgent: [...group((c) => c.agentId ?? '')]
        .map(([id, g]) => ({
          agentId: id || null,
          name: id
            ? (agentName.get(id) ?? 'Deleted agent')
            : 'Direct model tests',
          ...stat(g),
          thumbsUp: ratingByAgent.get(id)?.up ?? 0,
          thumbsDown: ratingByAgent.get(id)?.down ?? 0,
        }))
        .sort((a, b) => b.calls - a.calls),
      byModel: [...group((c) => c.aiModelId)]
        .map(([id, g]) => ({
          modelId: id,
          name: modelName.get(id) ?? 'Deleted model',
          ...stat(g),
        }))
        .sort((a, b) => b.calls - a.calls),
      topErrors: [...errorCounts]
        .map(([message, count]) => ({ message, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8),
    };
  }

  /** Alerts are worked out from the data each time they are asked for, so they are never stale. */
  async alerts(organizationId: string, now = new Date()): Promise<Alert[]> {
    const out: Alert[] = [];
    const b = await this.budget(organizationId, now);
    if (b.budgetUsd) {
      const used = b.usedPercent ?? 0;
      if (used >= 100)
        out.push({
          id: 'budget-over',
          severity: 'critical',
          kind: 'budget',
          title: 'Monthly budget used up',
          detail: `Spent $${b.spentUsd.toFixed(2)} of $${b.budgetUsd.toFixed(2)} this month (${used.toFixed(0)}%).`,
        });
      else if (used >= 80)
        out.push({
          id: 'budget-80',
          severity: 'warning',
          kind: 'budget',
          title: 'Budget almost used',
          detail: `${used.toFixed(0)}% of the $${b.budgetUsd.toFixed(2)} monthly budget is spent.`,
        });
      if (used < 100 && b.forecastUsd > b.budgetUsd)
        out.push({
          id: 'budget-forecast',
          severity: 'warning',
          kind: 'forecast',
          title: 'On track to exceed the budget',
          detail: `At the current pace the month will end at about $${b.forecastUsd.toFixed(2)}, over the $${b.budgetUsd.toFixed(2)} budget.`,
        });
    }

    const recentStart = new Date(now.getTime() - DAY);
    const baseStart = new Date(now.getTime() - 8 * DAY);
    const calls = await this.db.modelCall.findMany({
      where: {
        organizationId,
        agentId: { not: null },
        createdAt: { gte: baseStart },
      },
      select: { agentId: true, status: true, createdAt: true },
    });
    const agents = new Map(
      (
        await this.db.agent.findMany({
          where: { organizationId },
          select: { id: true, name: true },
        })
      ).map((a) => [a.id, a.name]),
    );
    const per = new Map<
      string,
      { rc: number; re: number; bc: number; be: number }
    >();
    for (const c of calls) {
      const g = per.get(c.agentId!) ?? { rc: 0, re: 0, bc: 0, be: 0 };
      if (c.createdAt >= recentStart) {
        g.rc++;
        if (c.status === 'error') g.re++;
      } else {
        g.bc++;
        if (c.status === 'error') g.be++;
      }
      per.set(c.agentId!, g);
    }
    for (const [agentId, g] of per) {
      if (g.rc < 5) continue;
      const rate = g.re / g.rc;
      const base = g.bc ? g.be / g.bc : 0;
      if (rate >= 0.25 && rate >= base * 2)
        out.push({
          id: `errors-${agentId}`,
          severity: rate >= 0.5 ? 'critical' : 'warning',
          kind: 'errors',
          agentId,
          title: `Error spike: ${agents.get(agentId) ?? 'agent'}`,
          detail: `${g.re} of ${g.rc} calls failed in the last 24 hours (${(rate * 100).toFixed(0)}%), usually ${(base * 100).toFixed(0)}%.`,
        });
    }

    const weekAgo = new Date(now.getTime() - 7 * DAY);
    const rated = await this.db.conversationMessage.findMany({
      where: {
        role: 'assistant',
        rating: { not: null },
        ratedAt: { gte: weekAgo },
        conversation: { organizationId },
      },
      select: { rating: true, conversation: { select: { agentId: true } } },
    });
    const rq = new Map<string, { up: number; down: number }>();
    for (const r of rated) {
      const g = rq.get(r.conversation.agentId) ?? { up: 0, down: 0 };
      r.rating === 1 ? g.up++ : g.down++;
      rq.set(r.conversation.agentId, g);
    }
    for (const [agentId, g] of rq) {
      const n = g.up + g.down;
      if (n >= 3 && g.up / n < 0.5)
        out.push({
          id: `quality-${agentId}`,
          severity: g.up / n < 0.25 ? 'critical' : 'warning',
          kind: 'quality',
          agentId,
          title: `Quality drop: ${agents.get(agentId) ?? 'agent'}`,
          detail: `Only ${g.up} of ${n} rated replies this week were marked good.`,
        });
    }
    return out.sort((a, b) =>
      a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1,
    );
  }
}
