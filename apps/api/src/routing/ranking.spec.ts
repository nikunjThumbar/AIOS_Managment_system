import {
  estimateCost,
  rankModels,
  type ModelFacts,
  type ModelStats,
} from './ranking.js';

const model = (
  id: string,
  tier: string | null,
  inP: number,
  outP: number,
): ModelFacts => ({
  id,
  name: id,
  tier,
  inputPricePerM: inP,
  outputPricePerM: outP,
});
const stat = (
  calls: number,
  errors: number,
  avgLatencyMs: number | null,
  evalCases = 0,
  evalAvgScore: number | null = null,
): ModelStats => ({ calls, errors, avgLatencyMs, evalCases, evalAvgScore });

const cheap = model('cheap', 'balanced', 0.1, 0.4);
const pricey = model('pricey', 'balanced', 5, 15);
const quick = model('quick', 'balanced', 1, 3);

describe('smart model routing', () => {
  it('estimates the price of a typical call', () => {
    expect(estimateCost({ inputPricePerM: 1, outputPricePerM: 2 })).toBeCloseTo(
      0.002,
    );
  });

  it('fixed mode keeps the given order', () => {
    expect(
      rankModels([pricey, cheap], new Map(), 'fixed').map((r) => r.id),
    ).toEqual(['pricey', 'cheap']);
  });

  it('cheapest prefers the low price, quality prefers the best judged model', () => {
    const stats = new Map([
      ['cheap', stat(10, 0, 3000, 5, 3)],
      ['pricey', stat(10, 0, 3000, 5, 4.8)],
    ]);
    expect(rankModels([pricey, cheap], stats, 'cheapest')[0].id).toBe('cheap');
    expect(rankModels([pricey, cheap], stats, 'quality')[0].id).toBe('pricey');
  });

  it('fastest prefers the model that answered quicker', () => {
    const stats = new Map([
      ['cheap', stat(10, 0, 6000)],
      ['quick', stat(10, 0, 900)],
    ]);
    expect(rankModels([cheap, quick], stats, 'fastest')[0].id).toBe('quick');
  });

  it('leaves out a model that keeps failing, but not when it is the only one', () => {
    const stats = new Map([
      ['cheap', stat(10, 6, 1000)],
      ['pricey', stat(10, 0, 1000)],
    ]);
    const r = rankModels([cheap, pricey], stats, 'cheapest');
    expect(r.map((x) => [x.id, x.excluded])).toEqual([
      ['pricey', false],
      ['cheap', true],
    ]);
    expect(r[1].why).toMatch(/Left out/);
    const alone = rankModels([cheap], stats, 'cheapest');
    expect(alone[0].excluded).toBe(false);
  });

  it('does not judge a model on too few calls', () => {
    const r = rankModels(
      [cheap, pricey],
      new Map([['cheap', stat(3, 3, 1000)]]),
      'cheapest',
    );
    expect(r.every((x) => !x.excluded)).toBe(true);
  });

  it('uses evaluation scores only with enough cases, and says where quality came from', () => {
    const few = rankModels(
      [cheap],
      new Map([['cheap', stat(5, 0, 1000, 2, 5)]]),
      'balanced',
    )[0];
    expect(few.qualitySource).toBe('tier');
    const many = rankModels(
      [cheap],
      new Map([['cheap', stat(5, 0, 1000, 3, 4)]]),
      'balanced',
    )[0];
    expect(many).toMatchObject({ qualitySource: 'evaluations', quality: 0.8 });
    expect(many.why).toContain('judge score 4.0/5');
  });

  it('ties are broken by name so the choice is stable, and one model is always chosen', () => {
    const a = model('a', 'fast', 1, 1);
    const b = model('b', 'fast', 1, 1);
    expect(rankModels([b, a], new Map(), 'balanced').map((r) => r.id)).toEqual([
      'a',
      'b',
    ]);
    expect(rankModels([a], new Map(), 'quality')).toHaveLength(1);
  });

  it('free models are labelled free and an unknown speed does not break scoring', () => {
    const free = model('free', 'fast', 0, 0);
    const r = rankModels(
      [free, cheap],
      new Map([['cheap', stat(5, 0, 2000)]]),
      'balanced',
    );
    expect(r.find((x) => x.id === 'free')?.why).toMatch(/free.*speed unknown/);
    expect(r.every((x) => Number.isFinite(x.score))).toBe(true);
  });
});
