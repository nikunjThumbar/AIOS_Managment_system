import {
  costInMonth,
  monthlyEquivalent,
  type ExpenseLike,
} from './expenses.js';

const e = (
  period: string,
  amountUsd: number,
  startedAt = '2026-03-15',
  active = true,
): ExpenseLike => ({
  period,
  amountUsd,
  startedAt: new Date(startedAt),
  active,
});
const at = (iso: string) => new Date(iso);

describe('expenses', () => {
  it('turns every kind into a monthly figure', () => {
    expect(monthlyEquivalent(e('monthly', 20))).toBe(20);
    expect(monthlyEquivalent(e('yearly', 120))).toBe(10);
    expect(monthlyEquivalent(e('one_time', 500))).toBe(0);
    expect(monthlyEquivalent(e('monthly', 20, '2026-03-15', false))).toBe(0);
  });
  it('charges a monthly cost from its start month on', () => {
    expect(costInMonth(e('monthly', 20), at('2026-02-10'))).toBe(0);
    expect(costInMonth(e('monthly', 20), at('2026-03-01'))).toBe(20);
    expect(costInMonth(e('monthly', 20), at('2027-01-31'))).toBe(20);
  });
  it('charges a one-off only in its month, and a yearly cost once a year', () => {
    expect(costInMonth(e('one_time', 500), at('2026-03-31'))).toBe(500);
    expect(costInMonth(e('one_time', 500), at('2026-04-01'))).toBe(0);
    expect(costInMonth(e('yearly', 120), at('2026-03-20'))).toBe(120);
    expect(costInMonth(e('yearly', 120), at('2026-09-20'))).toBe(0);
    expect(costInMonth(e('yearly', 120), at('2027-03-02'))).toBe(120);
  });
  it('ignores inactive expenses', () => {
    expect(
      costInMonth(e('monthly', 20, '2026-03-15', false), at('2026-05-01')),
    ).toBe(0);
  });
});
