import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayService } from '../models/gateway.service.js';

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export const COMPLEXITIES = ['simple', 'moderate', 'complex'] as const;
export const TIERS = ['fast', 'balanced', 'strong'] as const;
export type Tier = (typeof TIERS)[number];

/** Routing gives up on the model after this long and uses keyword rules, so a task never waits on routing. */
const ROUTER_TIMEOUT_MS = 15_000;

export interface RoutableAgent {
  id: string;
  name: string;
  role: string;
  description: string | null;
}

export interface RouteDecision {
  agentId: string;
  title: string;
  priority: (typeof PRIORITIES)[number];
  complexity: (typeof COMPLEXITIES)[number];
  tier: Tier;
  reason: string;
  /** Set when the task needs several specialists in order (a team plan). */
  plan?: { agentId: string; agentName: string; goal: string }[];
}

// ---------- Keyword rules: instant, free, always available ----------

/** Words that point at a specialist, matched against agent names (first rule that fits wins). */
const SPECIALIST_RULES: [RegExp, RegExp][] = [
  [/\bimage|screenshot|photo|picture|logo|banner|icon design|illustration|ocr\b|read (the|this) (text|chart)|thumbnail/i, /image/i],
  [/shopify|liquid|storefront|theme app|metafield|checkout extension|hydrogen/i, /shopify/i],
  [/\bphp\b|laravel|wordpress|woocommerce|symfony|composer|codeigniter|xampp/i, /php|laravel/i],
  [/node(\.js|js)?\b|express|nest(js)?\b|npm\b|typescript backend|bun\b|deno/i, /node/i],
  [/react native|flutter|android|\bios\b|mobile app|expo\b|swift\b|kotlin/i, /mobile/i],
  [/python|django|flask|fastapi|pandas|machine learning|\bml\b|\bllm\b|rag\b|langchain|chatbot/i, /python|ai dev/i],
  [/react|next\.?js|vue|angular|svelte|tailwind|css|html|frontend|ui\b|ux\b|component/i, /front|full/i],
  [/docker|kubernetes|k8s|ci\/cd|github actions|deploy|aws|azure|gcp|nginx|server setup|devops|linux/i, /devops|cloud/i],
  [/sql|mysql|postgres|mongodb|database|schema|query|index(es|ing)?\b|migration|prisma|redis/i, /database|data/i],
  [/test(s|ing)?\b|qa\b|unit test|e2e|playwright|cypress|jest|vitest|bug report/i, /qa|test/i],
  [/security|vulnerab|xss|csrf|sql injection|owasp|pentest|auth(entication)? flaw|secrets?/i, /security/i],
  [/api\b|rest|graphql|full[- ]?stack|end[- ]to[- ]end app|saas|crud app/i, /full/i],
  [/research|news|latest|compare|market|trend|competitor|what is|who is/i, /research/i],
  [/documentation|readme|docs\b|write[- ]?up|blog|article|copy\b/i, /writer|doc/i],
  [/plan|roadmap|estimate|timeline|sprint|requirements|user stor(y|ies)|scope/i, /project|plan|manager/i],
];

export function keywordRoute(description: string, agents: RoutableAgent[]): RouteDecision {
  const text = description.toLowerCase();
  let agent: RoutableAgent | undefined;
  for (const [taskWords, agentName] of SPECIALIST_RULES) {
    if (!taskWords.test(text)) continue;
    agent = agents.find((a) => agentName.test(a.name));
    if (agent) break;
  }
  agent ??= agents.find((a) => /full/i.test(a.name)) ?? agents[0];

  const priority: RouteDecision['priority'] =
    /production (is )?down|site (is )?down|outage|data loss|security breach|hacked|critical/i.test(text) ? 'critical'
    : /urgent|asap|immediately|today|blocker|broken|crash|not working|error/i.test(text) ? 'high'
    : /whenever|someday|nice to have|low priority|idea/i.test(text) ? 'low'
    : 'medium';
  const complexity: RouteDecision['complexity'] =
    /architect|design (a|the) system|migrat|refactor (the )?(whole|entire)|from scratch|multi-?tenant|scal(e|ing)|microservice|full app/i.test(text) || text.length > 900
      ? 'complex'
      : text.length < 160 && !/build|implement|create (an? )?(app|system|platform)/i.test(text)
        ? 'simple'
        : 'moderate';
  const tier: Tier = complexity === 'complex' || priority === 'critical' ? 'strong' : complexity === 'simple' ? 'fast' : 'balanced';

  return {
    agentId: agent.id,
    title: description.replace(/\s+/g, ' ').trim().slice(0, 70),
    priority,
    complexity,
    tier,
    reason: `Matched by keyword rules to ${agent.name}.`,
  };
}

// ---------- Model router: one quick call to a fast model, answer as JSON ----------

const decisionSchema = z.object({
  agent: z.string(),
  title: z.string().min(2).max(120),
  priority: z.enum(PRIORITIES),
  complexity: z.enum(COMPLEXITIES),
  tier: z.enum(TIERS),
  reason: z.string().max(400),
  plan: z.array(z.object({ agent: z.string(), goal: z.string().min(3).max(600) })).max(5).optional().nullable(),
});

function routerPrompt(agents: RoutableAgent[]) {
  return [
    'You route work to the right AI specialist. Read the task and answer with ONE JSON object and nothing else:',
    '{"agent":"<exact agent name from the list>","title":"<short task title, max 8 words>",' +
      '"priority":"low|medium|high|critical","complexity":"simple|moderate|complex",' +
      '"tier":"fast|balanced|strong","reason":"<one short sentence>"}',
    'priority: critical = production down, data loss or security incident; high = blocking or urgent; low = nice to have.',
    'tier: fast = quick answers and small edits; balanced = normal development work; strong = architecture, debugging hard problems, long or risky work.',
    'plan: ONLY when the task clearly needs 2-4 different specialists working in order (for example design, then build, then test or review), ' +
      'add "plan":[{"agent":"<exact agent name>","goal":"<what this specialist does>"}, ...] in working order. The last step must deliver the final result. ' +
      'For normal single-specialist work leave "plan" out. "agent" is then the specialist who leads.',
    'Agents:',
    ...agents.map((a) => `- ${a.name}: ${a.role}${a.description ? ` (${a.description})` : ''}`),
  ].join('\n');
}

function findAgent(agents: RoutableAgent[], name: string) {
  const wanted = name.trim().toLowerCase();
  return (
    agents.find((a) => a.name.toLowerCase() === wanted) ??
    agents.find((a) => wanted.includes(a.name.toLowerCase()) || a.name.toLowerCase().includes(wanted))
  );
}

export function parseDecision(raw: string, agents: RoutableAgent[]): RouteDecision | null {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let parsed: z.infer<typeof decisionSchema>;
  try {
    parsed = decisionSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
  const agent = findAgent(agents, parsed.agent);
  if (!agent) return null;
  const plan = (parsed.plan ?? [])
    .map((p) => ({ agent: findAgent(agents, p.agent), goal: p.goal }))
    .filter((p): p is { agent: RoutableAgent; goal: string } => !!p.agent)
    .map((p) => ({ agentId: p.agent.id, agentName: p.agent.name, goal: p.goal }));
  return {
    agentId: agent.id, title: parsed.title, priority: parsed.priority, complexity: parsed.complexity, tier: parsed.tier, reason: parsed.reason,
    // A plan only counts if at least two steps matched real agents.
    ...(plan.length >= 2 && { plan }),
  };
}

@Injectable()
export class TaskRouter {
  private readonly log = new Logger('TaskRouter');

  constructor(
    private readonly db: PrismaService,
    private readonly gateway: GatewayService,
  ) {}

  /** Agents that can take work: active, or still in draft. */
  routableAgents(organizationId: string) {
    return this.db.agent.findMany({
      where: { organizationId, status: { in: ['ACTIVE', 'DRAFT'] } },
      select: { id: true, name: true, role: true, description: true, status: true },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
  }

  /** Enabled real (non-mock) models, grouped by speed tier. */
  async modelsByTier(organizationId: string) {
    const models = await this.db.aiModel.findMany({
      where: { organizationId, enabled: true, provider: { enabled: true, type: { not: 'mock' } } },
      include: { provider: { select: { name: true } } },
      orderBy: { displayName: 'asc' },
    });
    return {
      models,
      byTier: (tier: Tier) => models.filter((m) => m.tier === tier),
    };
  }

  async route(organizationId: string, userId: string, description: string) {
    const started = Date.now();
    const agents = await this.routableAgents(organizationId);
    if (!agents.length) throw new Error('No active agents to route to. Create or activate an agent first.');
    const { byTier } = await this.modelsByTier(organizationId);
    const routerModels = byTier('fast');

    let decision: RouteDecision | null = null;
    let routedBy = 'keyword rules';
    if (routerModels.length) {
      try {
        const res = await Promise.race([
          this.gateway.generate({
            organizationId,
            aiModelId: routerModels[0].id,
            fallbackModelIds: routerModels.slice(1, 3).map((m) => m.id),
            system: routerPrompt(agents),
            messages: [{ role: 'user', content: description.slice(0, 6000) }],
            temperature: 0,
            maxOutputTokens: 1200,
            reasoning: 'low',
            userId,
            source: 'router',
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('router timed out')), ROUTER_TIMEOUT_MS)),
        ]);
        decision = parseDecision(res.text, agents);
        if (decision) routedBy = res.model;
        else this.log.warn(`Router answer was not usable JSON: ${res.text.slice(0, 200)}`);
      } catch (e) {
        this.log.warn(`Router model failed, using keyword rules: ${(e as Error).message.slice(0, 200)}`);
      }
    }
    decision ??= keywordRoute(description, agents);
    return { ...decision, routedBy, routingMs: Date.now() - started };
  }
}
