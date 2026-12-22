/**
 * Smart model routing: among the models that fit a task (its speed tier), prefer the one that is best
 * for what the company cares about, judged on what actually happened: failures, speed, price and
 * evaluation scores. Pure functions, so every decision can be explained and tested.
 */

export const ROUTING_MODES = [
  'fixed',
  'balanced',
  'cheapest',
  'fastest',
  'quality',
] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];

export const MODE_LABEL: Record<RoutingMode, string> = {
  fixed: 'Fixed: always the first model of the tier',
  balanced: 'Balanced: quality, cost and speed together',
  cheapest: 'Cheapest that is good enough',
  fastest: 'Fastest that is good enough',
  quality: 'Best quality',
};

/** Importance of quality, cost and speed for each mode. */
const WEIGHTS: Record<
  Exclude<RoutingMode, 'fixed'>,
  { quality: number; cost: number; speed: number }
> = {
  balanced: { quality: 0.4, cost: 0.3, speed: 0.3 },
  cheapest: { quality: 0.3, cost: 0.6, speed: 0.1 },
  fastest: { quality: 0.3, cost: 0.1, speed: 0.6 },
  quality: { quality: 0.7, cost: 0.1, speed: 0.2 },
};

/** What a tier promises when there are no scores yet. */
const TIER_QUALITY_PRIOR: Record<string, number> = {
  fast: 0.6,
  balanced: 0.75,
  strong: 0.9,
};

/** Below this reliability a model is left out (when there is enough history and an alternative). */
export const MIN_RELIABILITY = 0.7;
export const MIN_CALLS_FOR_EXCLUSION = 5;
export const MIN_EVAL_CASES = 3;

export interface ModelFacts {
  id: string;
  name: string;
  tier: string | null;
  inputPricePerM: number;
  outputPricePerM: number;
}

export interface ModelStats {
  calls: number;
  errors: number;
  /** Average time of successful calls, ms; null when none. */
  avgLatencyMs: number | null;
  /** Evaluation: how many answered questions and their average judge score (1-5). */
  evalCases: number;
  evalAvgScore: number | null;
}

export interface Ranked {
  id: string;
  name: string;
  score: number;
  excluded: boolean;
  reliability: number;
  quality: number;
  qualitySource: 'evaluations' | 'tier';
  estCostPerCallUsd: number;
  avgLatencyMs: number | null;
  calls: number;
  why: string;
}

/** Typical request: about 1,000 tokens in and 500 out, so models can be compared by price. */
export const estimateCost = (
  m: Pick<ModelFacts, 'inputPricePerM' | 'outputPricePerM'>,
) => (m.inputPricePerM * 1000 + m.outputPricePerM * 500) / 1e6;

/** 1 = best, 0 = worst, among the candidates; everyone is 0.5 when they are all equal. */
function normalise(values: number[], lowerIsBetter: boolean): number[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return values.map(() => 0.5);
  return values.map((v) =>
    lowerIsBetter ? (max - v) / (max - min) : (v - min) / (max - min),
  );
}

export function rankModels(
  models: ModelFacts[],
  stats: Map<string, ModelStats>,
  mode: RoutingMode,
): Ranked[] {
  const rows = models.map((m) => {
    const s = stats.get(m.id);
    const calls = s?.calls ?? 0;
    const reliability = (calls - (s?.errors ?? 0) + 1) / (calls + 2); // a model with no history starts near 0.5, rising with proof
    const hasEval =
      !!s && s.evalCases >= MIN_EVAL_CASES && s.evalAvgScore !== null;
    return {
      m,
      calls,
      reliability: calls ? reliability : 1,
      measuredReliability: reliability,
      quality: hasEval
        ? s.evalAvgScore! / 5
        : (TIER_QUALITY_PRIOR[m.tier ?? ''] ?? 0.7),
      qualitySource: (hasEval
        ? 'evaluations'
        : 'tier') as Ranked['qualitySource'],
      cost: estimateCost(m),
      latency: s?.avgLatencyMs ?? null,
    };
  });

  // Models that keep failing are left out, but never all of them.
  const flaky = (r: (typeof rows)[number]) =>
    r.calls >= MIN_CALLS_FOR_EXCLUSION &&
    r.measuredReliability < MIN_RELIABILITY;
  const anyGood = rows.some((r) => !flaky(r));

  const knownLatencies = rows
    .map((r) => r.latency)
    .filter((l): l is number => l !== null);
  const fallbackLatency = knownLatencies.length
    ? knownLatencies.reduce((a, b) => a + b, 0) / knownLatencies.length
    : 0;
  const q = normalise(
    rows.map((r) => r.quality),
    false,
  );
  const c = normalise(
    rows.map((r) => r.cost),
    true,
  );
  const sp = normalise(
    rows.map((r) => r.latency ?? fallbackLatency),
    true,
  );
  const w = mode === 'fixed' ? WEIGHTS.balanced : WEIGHTS[mode];

  const ranked = rows.map((r, i): Ranked => {
    const excluded = anyGood && flaky(r);
    const score =
      (w.quality * q[i] + w.cost * c[i] + w.speed * sp[i]) * r.reliability;
    const parts = [
      r.qualitySource === 'evaluations'
        ? `judge score ${(r.quality * 5).toFixed(1)}/5`
        : `${r.m.tier ?? 'untiered'} tier`,
      r.cost > 0 ? `~$${r.cost.toFixed(4)} per call` : 'free',
      r.latency !== null
        ? `${(r.latency / 1000).toFixed(1)}s average`
        : 'speed unknown',
      r.calls
        ? `${Math.round(r.measuredReliability * 100)}% reliable over ${r.calls} calls`
        : 'no history',
    ];
    return {
      id: r.m.id,
      name: r.m.name,
      score: Math.round(score * 1000) / 1000,
      excluded,
      reliability: Math.round(r.reliability * 100) / 100,
      quality: Math.round(r.quality * 100) / 100,
      qualitySource: r.qualitySource,
      estCostPerCallUsd: r.cost,
      avgLatencyMs: r.latency === null ? null : Math.round(r.latency),
      calls: r.calls,
      why: excluded ? `Left out: ${parts[3]}` : parts.join(', '),
    };
  });

  // Fixed mode keeps the order the models were given in; otherwise best first, left-out models last.
  if (mode === 'fixed')
    return ranked.map((r, i) => ({
      ...r,
      excluded: false,
      score: ranked.length - i,
    }));
  return ranked.sort(
    (a, b) =>
      Number(a.excluded) - Number(b.excluded) ||
      b.score - a.score ||
      a.name.localeCompare(b.name),
  );
}
