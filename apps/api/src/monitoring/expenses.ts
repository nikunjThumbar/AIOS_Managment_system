export const PERIODS = ['monthly', 'yearly', 'one_time'] as const;
export type Period = (typeof PERIODS)[number];

export interface ExpenseLike {
  amountUsd: number;
  period: string;
  startedAt: Date;
  active: boolean;
}

/** What an expense costs per month on average (a one-off counts as nothing recurring). */
export function monthlyEquivalent(e: ExpenseLike): number {
  if (!e.active) return 0;
  return e.period === 'monthly'
    ? e.amountUsd
    : e.period === 'yearly'
      ? e.amountUsd / 12
      : 0;
}

/** What falls into the given calendar month (UTC): recurring ones from their start month on, one-offs in their month only. */
export function costInMonth(e: ExpenseLike, now: Date): number {
  if (!e.active) return 0;
  const startKey =
    e.startedAt.getUTCFullYear() * 12 + e.startedAt.getUTCMonth();
  const nowKey = now.getUTCFullYear() * 12 + now.getUTCMonth();
  if (nowKey < startKey) return 0;
  if (e.period === 'one_time') return nowKey === startKey ? e.amountUsd : 0;
  if (e.period === 'monthly') return e.amountUsd;
  // yearly: charged in the start month and every 12 months after
  return (nowKey - startKey) % 12 === 0 ? e.amountUsd : 0;
}
