// FIRE goal and the three-bucket strategy: 1 cash, 2 quality bonds, 3 growth equity.
//
// Lots carry their FIFO cost (inherited through fund transfers, from taxReport().open), so the tax
// of a withdrawal comes from the real gain of the units that would leave, not from an assumed
// percentage. A transfer between funds is not taxed in Spain (art. 94 LIRPF): when bucket 3 fills
// buckets 1 and 2, its oldest lots move with their cost, and the cash bucket later realises them.
//
//  - Accumulation runs month by month in nominal euros (tax is on nominal gains); the goal and the
//    contribution follow inflation, and results are also given in today's euros.
//  - The goal is reached the first month in which `rate` × capital, minus its income tax, pays the
//    net salary.
//  - The withdrawal phase runs year by year: spending leaves bucket 1, bucket 2 refills 1 and
//    bucket 3 refills 2 only while it is not in a deep drawdown, unless the defensive years fall
//    under the floor. The salary keeps its real value while it fits in the maximum withdrawal
//    rate; when it does not, it rises only as far as the rate allows and never goes down in euros.
// Orientative: no other income, the savings scale of the configuration, yearly steps.

import { TOL } from './movements';

/** 0 = outside the FIRE capital. */
export type Bucket = 0 | 1 | 2 | 3;

/** One bracket of the savings tax scale: `rate` (%) up to `upTo` € (null: no limit). */
export interface Bracket {
  upTo: number | null;
  rate: number;
}

/** State savings scale (base del ahorro) from 2026. */
export const SAVINGS_BRACKETS_2026: readonly Bracket[] = [
  { upTo: 6000, rate: 19 },
  { upTo: 50000, rate: 21 },
  { upTo: 200000, rate: 23 },
  { upTo: 300000, rate: 27 },
  { upTo: null, rate: 30 },
];

/** Where the plan started measuring: capital and expected months to the goal on that day. */
export interface FireStart {
  day: number;
  capital: number;
  fireMonth: number | null;
}

/** The FIRE plan as the user configures it (percentages as %, money in today's euros). */
export interface FireConfig {
  /** Net salary per month; 0 = not configured. */
  net: number;
  /** Maximum withdrawal rate per year (%). */
  rate: number;
  /** Contribution per month. */
  contribution: number;
  /** Yearly nominal return of bucket 3 until the goal (%). */
  ret: number;
  inflation: number;
  /** 0 = unknown. */
  birthYear: number;
  cashYears: number;
  bondYears: number;
  /** Below these defensive years bucket 3 is sold even in a drawdown. */
  floorYears: number;
  /** Drawdown of bucket 3 (%) from which it no longer refills bucket 2. */
  drawdownLimit: number;
  /** Withdrawal rate (%) from which the plan warns. */
  alertRate: number;
  cashReturn: number;
  bondReturn: number;
  /** Years of the withdrawal phase. */
  horizon: number;
  /** Total defensive years compared. */
  compareYears: number[];
  /** Part of the defensive years in bucket 1 when comparing (%). */
  cashShare: number;
  taxBrackets: Bracket[];
  /** Bucket of each ISIN; missing = 3. */
  buckets: Record<string, Bucket>;
  start: FireStart | null;
}

export const fireDefaults = (): FireConfig => ({
  net: 0,
  rate: 3,
  contribution: 0,
  ret: 7,
  inflation: 2,
  birthYear: 0,
  cashYears: 2,
  bondYears: 6,
  floorYears: 3,
  drawdownLimit: 15,
  alertRate: 3,
  cashReturn: 2,
  bondReturn: 3,
  horizon: 60,
  compareYears: [6, 8, 10, 12],
  cashShare: 25,
  taxBrackets: SAVINGS_BRACKETS_2026.map((b) => ({ ...b })),
  buckets: {},
  start: null,
});

export const bucketOf = (c: Pick<FireConfig, 'buckets'>, isin: string): Bucket => c.buckets[isin] ?? 3;

/** The configuration ready for calculations: fractions, € per year. */
export interface Params {
  net: number;
  rate: number;
  contribution: number;
  ret: number;
  inflation: number;
  cashYears: number;
  bondYears: number;
  floorYears: number;
  drawdownLimit: number;
  alertRate: number;
  cashReturn: number;
  bondReturn: number;
  horizon: number;
  brackets: readonly Bracket[];
}

export const paramsOf = (c: FireConfig): Params => ({
  net: c.net * 12,
  rate: c.rate / 100,
  contribution: c.contribution,
  ret: c.ret / 100,
  inflation: c.inflation / 100,
  cashYears: c.cashYears,
  bondYears: c.bondYears,
  floorYears: c.floorYears,
  drawdownLimit: c.drawdownLimit / 100,
  alertRate: c.alertRate / 100,
  cashReturn: c.cashReturn / 100,
  bondReturn: c.bondReturn / 100,
  horizon: Math.round(c.horizon),
  brackets: c.taxBrackets,
});

/* ---------- tax ---------- */

/** Income tax of a yearly gain on the savings scale (a loss pays nothing). */
export function savingsTax(gain: number, brackets: readonly Bracket[]): number {
  if (!(gain > 0) || !brackets.length) return 0;
  let tax = 0;
  let from = 0;
  for (const b of brackets) {
    const to = b.upTo ?? Infinity;
    tax += ((Math.min(gain, to) - from) * b.rate) / 100;
    if (gain <= to) return tax;
    from = to;
  }
  return tax + ((gain - from) * brackets[brackets.length - 1]!.rate) / 100;
}

/* ---------- lots ---------- */

/** Units bought on `day` for `cost`, worth `value` (times the scale where one is given). */
export interface Lot {
  day: number;
  cost: number;
  value: number;
}

/** Lots of the funds that `include` accepts, valued at their last price, oldest first. A lot without
 *  cost (units that arrived without a purchase) counts as having no gain. */
export function lotsOf(
  open: readonly { isin: string; day: number; units: number; cost: number }[],
  nav: (isin: string) => number,
  include: (isin: string) => boolean,
): Lot[] {
  return open
    .filter((l) => include(l.isin) && l.units > TOL)
    .map((l) => {
      const value = l.units * nav(l.isin);
      return { day: l.day, cost: Number.isNaN(l.cost) ? value : l.cost, value };
    })
    .filter((l) => l.value > TOL)
    .sort((a, b) => a.day - b.day);
}

/** Gain of taking `amount` of value FIFO (oldest first) without touching the lots. What goes beyond
 *  the lots has no gain. */
export function gainFor(lots: readonly Lot[], amount: number, scale = 1): number {
  let left = amount;
  let gain = 0;
  for (const l of lots) {
    if (left <= TOL) break;
    const value = l.value * scale;
    if (value <= TOL) continue;
    const f = Math.min(left / value, 1);
    gain += f * (value - l.cost);
    left -= f * value;
  }
  return gain;
}

/** Takes `amount` of value FIFO, removing it from `lots`; returns the pieces taken. */
export function take(lots: Lot[], amount: number): Lot[] {
  const out: Lot[] = [];
  let left = amount;
  while (left > TOL && lots.length) {
    const l = lots[0]!;
    if (l.value <= left + TOL) {
      out.push(lots.shift()!);
      left -= l.value;
      continue;
    }
    const f = left / l.value;
    out.push({ day: l.day, cost: l.cost * f, value: left });
    l.cost *= 1 - f;
    l.value -= left;
    left = 0;
  }
  return out;
}

/** Adds lots keeping the queue in acquisition order (a fund's FIFO keeps the original dates). */
function put(queue: Lot[], pieces: readonly Lot[]): void {
  for (const p of pieces) {
    let i = queue.length;
    while (i > 0 && queue[i - 1]!.day > p.day) i--;
    queue.splice(i, 0, p);
  }
}

const worth = (lots: readonly Lot[], scale = 1) => lots.reduce((s, l) => s + l.value, 0) * scale;

/** Net that remains of a gross withdrawal after the tax of its FIFO gain. */
export const netFor = (
  gross: number,
  lots: readonly Lot[],
  brackets: readonly Bracket[],
  scale = 1,
): number => gross - savingsTax(gainFor(lots, gross, scale), brackets);

/** Gross withdrawal that leaves `net` after tax (bisection: the net grows with the gross). */
export function grossFor(net: number, lots: readonly Lot[], brackets: readonly Bracket[], scale = 1): number {
  if (!(net > 0)) return 0;
  const top = Math.max(0, ...brackets.map((b) => b.rate)) / 100;
  let lo = net;
  let hi = net / Math.max(1 - top, 0.05) + 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (netFor(mid, lots, brackets, scale) < net) lo = mid;
    else hi = mid;
  }
  return hi;
}

/* ---------- accumulation ---------- */

/** Longest projection: 50 years. */
export const MAX_MONTHS = 600;
/** Months drawn after the goal. */
const AFTER_GOAL = 24;
const DAYS_PER_MONTH = 30.4375;

export interface Accumulation {
  /** Capital at the start of each month in today's euros (index 0 = today). */
  real: number[];
  /** Months until the goal; null if it is not reached within the projection. */
  fireMonth: number | null;
  /** Capital needed at the goal (or today, when it is not reached), in today's euros. */
  target: number;
  /** Gross yearly withdrawal that pays the salary, in today's euros. */
  gross: number;
  /** Tax of the first year over the gross. */
  taxRate: number;
  /** Lots at the goal in today's euros (cost and value), oldest first. */
  lots: Lot[];
}

/**
 * Month by month: every lot grows at `ret`, then the contribution (indexed to inflation) comes in
 * as a new lot. `lots` are today's lots, oldest first; `day` is today.
 */
export function accumulate(
  lots: readonly Lot[],
  p: Params,
  day: number,
  { months = MAX_MONTHS, contribution = p.contribution }: { months?: number; contribution?: number } = {},
): Accumulation {
  const monthly = (1 + p.ret) ** (1 / 12) - 1;
  const queue = lots.filter((l) => l.value > TOL).map((l) => ({ ...l }));
  let growth = 1;
  const real: number[] = [];
  let fire: Omit<Accumulation, 'real'> | null = null;
  let until = months;
  for (let m = 0; m <= until; m++) {
    const level = (1 + p.inflation) ** (m / 12);
    const capital = worth(queue, growth);
    real.push(capital / level);
    const need = p.net * level;
    if (
      !fire &&
      p.net > 0 &&
      p.rate > 0 &&
      netFor(p.rate * capital, queue, p.brackets, growth) >= need - 0.005
    ) {
      const gross = grossFor(need, queue, p.brackets, growth);
      fire = {
        fireMonth: m,
        target: gross / p.rate / level,
        gross: gross / level,
        taxRate: gross > 0 ? (gross - need) / gross : 0,
        lots: queue.map((l) => ({ day: l.day, cost: l.cost / level, value: (l.value * growth) / level })),
      };
      until = Math.min(months, m + AFTER_GOAL);
    }
    if (m === until) break;
    growth *= 1 + monthly;
    const amount = contribution * (1 + p.inflation) ** ((m + 1) / 12);
    if (amount > 0) queue.push({ day: day + (m + 1) * DAYS_PER_MONTH, cost: amount, value: amount / growth });
  }
  if (fire) return { real, ...fire };
  const gross = grossFor(p.net, lots, p.brackets);
  return {
    real,
    fireMonth: null,
    target: p.rate > 0 ? gross / p.rate : Infinity,
    gross,
    taxRate: gross > 0 ? (gross - p.net) / gross : 0,
    lots: [],
  };
}

/** Yearly return that reaches the goal in `months` (null if not even 50 % does). */
export function requiredReturn(lots: readonly Lot[], p: Params, day: number, months: number): number | null {
  const reaches = (r: number) => accumulate(lots, { ...p, ret: r }, day, { months }).fireMonth !== null;
  let lo = -0.2;
  let hi = 0.5;
  if (!reaches(hi)) return null;
  if (reaches(lo)) return lo;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (reaches(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

export interface Pace {
  /** Capital the plan expected today (nominal). */
  expected: number;
  /** Capital minus expected: positive = ahead. */
  gap: number;
  /** Part of the gap from contributing more (+) or less (−) than planned. */
  byContributions: number;
  /** The rest: the market. */
  byMarket: number;
  /** Months ahead (+) or behind (−) of the date expected at the start. */
  monthsAhead: number | null;
}

/** Capital the plan expected `months` after the start (nominal) and what it planned to contribute. */
export function expectedAt(
  start: FireStart,
  p: Params,
  months: number,
): { expected: number; planned: number } {
  const monthly = (1 + p.ret) ** (1 / 12) - 1;
  let expected = start.capital * (1 + monthly) ** months;
  let planned = 0;
  for (let k = 1; k <= Math.round(months); k++) {
    const c = p.contribution * (1 + p.inflation) ** (k / 12);
    planned += c;
    expected += c * (1 + monthly) ** (months - k);
  }
  return { expected, planned };
}

/** Months between two days, as accumulate counts them. */
export const monthsBetween = (from: number, to: number): number => Math.max((to - from) / DAYS_PER_MONTH, 0);

/** Today against the path expected from the starting point. */
export function pace(
  start: FireStart,
  day: number,
  capital: number,
  contributed: number,
  fireMonthNow: number | null,
  p: Params,
): Pace {
  const elapsed = monthsBetween(start.day, day);
  const { expected, planned } = expectedAt(start, p, elapsed);
  const gap = capital - expected;
  const byContributions = contributed - planned;
  return {
    expected,
    gap,
    byContributions,
    byMarket: gap - byContributions,
    monthsAhead:
      start.fireMonth !== null && fireMonthNow !== null
        ? Math.round(start.fireMonth - elapsed - fireMonthNow)
        : null,
  };
}

/* ---------- buckets and transfers ---------- */

/** Target of each bucket for a capital and a yearly gross: years of gross in 1 and 2, the rest in 3. */
export function bucketTargets(capital: number, gross: number, p: Pick<Params, 'cashYears' | 'bondYears'>) {
  const cash = Math.min(p.cashYears * gross, capital);
  const bonds = Math.min(p.bondYears * gross, capital - cash);
  return [cash, bonds, capital - cash - bonds] as const;
}

export interface SourceFund {
  isin: string;
  value: number;
  /** Plan class, or null outside the plan. */
  cls: string | null;
  etf: boolean;
}

/**
 * How much leaves each fund of bucket 3 to take out `amount`: from each class its excess over its
 * plan weight in what remains (so building the buckets also rebalances bucket 3), within a class in
 * proportion to value. Funds outside the plan weigh 0 and go first. Without weights, in proportion.
 */
export function sourceSplit(
  funds: readonly SourceFund[],
  weights: ReadonlyMap<string, number>,
  amount: number,
): Map<string, number> {
  const total = funds.reduce((s, f) => s + f.value, 0);
  const out = new Map<string, number>();
  if (!(total > 0) || !(amount > 0)) return out;
  const taken = Math.min(amount, total);
  const after = total - taken;
  const groups = new Map<string, SourceFund[]>();
  for (const f of funds) {
    const k = f.cls !== null && weights.has(f.cls) ? f.cls : `\0${f.isin}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const weightSum = [...groups.keys()].reduce((s, k) => s + (weights.get(k) ?? 0), 0);
  const excess = [...groups].map(([k, fs]) => {
    const v = fs.reduce((s, f) => s + f.value, 0);
    const w = weightSum > 0 ? (weights.get(k) ?? 0) / weightSum : v / total;
    return { fs, v, x: Math.max(v - w * after, 0) };
  });
  const xSum = excess.reduce((s, g) => s + g.x, 0);
  for (const g of excess) {
    const part = xSum > 0 ? (g.x / xSum) * taken : 0;
    for (const f of g.fs) if (g.v > 0) out.set(f.isin, (part * f.value) / g.v);
  }
  return out;
}

export interface Move {
  from: string;
  bucket: 1 | 2;
  /** Destination fund, or null when the bucket has none yet. */
  to: string | null;
  amount: number;
  /** An ETF cannot be transferred: it is a sale (taxed). */
  sale: boolean;
}

/** Transfers from bucket 3 to fill buckets 1 and 2 with `toCash` and `toBonds`. Destinations share
 *  in proportion to their value (equally when empty). */
export function bucketMoves(
  funds: readonly SourceFund[],
  weights: ReadonlyMap<string, number>,
  toCash: number,
  toBonds: number,
  dest: { 1: readonly { isin: string; value: number }[]; 2: readonly { isin: string; value: number }[] },
): Move[] {
  const total = Math.max(toCash, 0) + Math.max(toBonds, 0);
  const split = sourceSplit(funds, weights, total);
  const moves: Move[] = [];
  for (const f of funds) {
    const s = split.get(f.isin) ?? 0;
    if (s <= TOL) continue;
    for (const [bucket, amount] of [
      [1, toCash],
      [2, toBonds],
    ] as const) {
      const part = (s / total) * Math.max(amount, 0);
      if (part <= TOL) continue;
      const ds = dest[bucket];
      const dv = ds.reduce((a, d) => a + d.value, 0);
      if (!ds.length) moves.push({ from: f.isin, bucket, to: null, amount: part, sale: f.etf });
      for (const d of ds) {
        const w = dv > 0 ? d.value / dv : 1 / ds.length;
        if (w > 0) moves.push({ from: f.isin, bucket, to: d.isin, amount: part * w, sale: f.etf });
      }
    }
  }
  return moves;
}

/* ---------- withdrawal phase ---------- */

export type Sequence = 'reference' | 'crash2008' | 'lostDecade2000' | 'stagflation1973';
export const SEQUENCES: readonly Sequence[] = ['reference', 'crash2008', 'lostDecade2000', 'stagflation1973'];

/**
 * Stylised real yearly returns of equity at the start of the withdrawal phase, shaped after those
 * crises for a euro investor (and inflation where it matters): models for a stress test, not
 * historical data. After them, the configured return.
 */
const STRESS: Record<Exclude<Sequence, 'reference'>, { equity: number[]; inflation?: number[] }> = {
  // −40 % and back in about five years.
  crash2008: { equity: [-0.4, 0.25, 0.1, 0, 0.15] },
  // −45 % in three years and a decade almost flat, with a second fall.
  lostDecade2000: {
    equity: [-0.15, -0.17, -0.25, 0.12, 0.08, 0.1, 0.08, -0.05, -0.38, 0.25, 0.06, -0.06, 0.12, 0.15],
  },
  // −45 % in real terms with high inflation for years.
  stagflation1973: {
    equity: [-0.2, -0.35, 0.25, 0.1, -0.1, 0, 0.05, 0.15],
    inflation: [0.08, 0.12, 0.1, 0.08, 0.08, 0.1, 0.12, 0.08],
  },
};

export interface WithdrawalYear {
  year: number;
  /** Values at the start of the year, before spending, in euros of the start. */
  cash: number;
  bonds: number;
  equity: number;
  /** Net salary paid and its tax, in euros of the start. */
  salary: number;
  tax: number;
  /** Gross withdrawal over the capital. */
  rate: number;
  /** Years of gross covered by buckets 1 and 2. */
  covered: number;
  /** The salary was below its real value (not fully raised with inflation). */
  frozen: boolean;
  /** The rate was over the alert threshold. */
  alert: boolean;
  /** Bucket 3 was sold in a drawdown deeper than the limit (the floor forced it). */
  soldLow: boolean;
}

export interface Withdrawal {
  years: WithdrawalYear[];
  /** First year in which the capital no longer paid the salary, or null. */
  depleted: number | null;
  minCovered: number;
  soldLow: number;
  frozen: number;
  alerts: number;
  /** Capital in euros of the start after `y` years (the last one when beyond). */
  wealthAt(y: number): number;
  meanTax: number;
}

/**
 * Year by year from the goal. `lots` are the lots at the goal in today's euros; the first `cash` and
 * `bonds` years of gross go to buckets 1 and 2 (the oldest lots, as a transfer would move them).
 */
export function withdrawalPhase(
  lots: readonly Lot[],
  p: Params,
  seq: Sequence = 'reference',
  { cash = p.cashYears, bonds = p.bondYears }: { cash?: number; bonds?: number } = {},
): Withdrawal {
  const q3 = lots.filter((l) => l.value > TOL).map((l) => ({ ...l }));
  const g0 = grossFor(p.net, q3, p.brackets);
  const q1 = take(q3, cash * g0);
  const q2 = take(q3, bonds * g0);
  const stress = seq === 'reference' ? null : STRESS[seq];
  const refReal = (1 + p.ret) / (1 + p.inflation) - 1;

  const years: WithdrawalYear[] = [];
  const wealth: number[] = [];
  let level = 1;
  let salary = p.net;
  let index = 1;
  let peak = 1;
  let depleted: number | null = null;
  for (let y = 0; y < p.horizon; y++) {
    const v1 = worth(q1);
    const v2 = worth(q2);
    const v3 = worth(q3);
    const total = v1 + v2 + v3;
    wealth.push(total / level);
    const chain = [...q1, ...q2, ...q3];
    // The salary keeps its real value while that fits in the maximum rate; when it does not, it
    // rises only as far as the rate allows, and it never goes down in euros.
    const target = p.net * level;
    if (y === 0) salary = target;
    else salary = Math.max(salary, Math.min(target, netFor(p.rate * total, chain, p.brackets)));
    const frozen = salary < target - 0.5;
    const gross = grossFor(salary, chain, p.brackets);
    const rate = total > 0 ? gross / total : Infinity;
    const row: WithdrawalYear = {
      year: y,
      cash: v1 / level,
      bonds: v2 / level,
      equity: v3 / level,
      salary: salary / level,
      tax: (gross - salary) / level,
      rate,
      covered: gross > 0 ? (v1 + v2) / gross : Infinity,
      frozen,
      alert: rate > p.alertRate + 1e-9,
      soldLow: false,
    };
    years.push(row);
    if (total + TOL < gross) {
      depleted = y;
      break;
    }
    let left = gross;
    for (const q of [q1, q2, q3]) left -= worth(take(q, left));

    // A year of returns: equity from the sequence, cash and bonds at their nominal return.
    const k = y;
    const infl = stress?.inflation?.[k] ?? p.inflation;
    const eqReal = stress?.equity[k] ?? refReal;
    const grow = (q: Lot[], r: number) => {
      for (const l of q) l.value *= 1 + r;
    };
    grow(q1, p.cashReturn);
    grow(q2, p.bondReturn);
    grow(q3, (1 + eqReal) * (1 + infl) - 1);
    index *= 1 + eqReal;
    peak = Math.max(peak, index);
    level *= 1 + infl;

    // Refill for next year: bucket 2 from 3 while 3 is not deep in a drawdown, or up to the floor if
    // the defensive years fall under it; then bucket 1 from 2.
    const next = gross * (1 + infl);
    const defensive = worth(q1) + worth(q2);
    const want2 = cash * next + bonds * next - defensive;
    if (want2 > TOL) {
      if (index / peak - 1 > -p.drawdownLimit) put(q2, take(q3, want2));
      else if (defensive < p.floorYears * next) {
        const moved = take(q3, p.floorYears * next - defensive);
        if (moved.length) {
          put(q2, moved);
          row.soldLow = true;
        }
      }
    }
    const want1 = cash * next - worth(q1);
    if (want1 > TOL) put(q1, take(q2, want1));
  }
  if (depleted === null) wealth.push(worth([...q1, ...q2, ...q3]) / level);
  else while (wealth.length <= p.horizon) wealth.push(0);

  return {
    years,
    depleted,
    minCovered: Math.min(...years.map((y) => y.covered)),
    soldLow: years.filter((y) => y.soldLow).length,
    frozen: years.filter((y) => y.frozen).length,
    alerts: years.filter((y) => y.alert).length,
    wealthAt: (y) => wealth[Math.min(Math.max(y, 0), wealth.length - 1)] ?? 0,
    meanTax: years.length ? years.reduce((s, y) => s + y.tax, 0) / years.length : 0,
  };
}

export interface SizeComparison {
  total: number;
  cash: number;
  bonds: number;
  /** Defensive part of the capital at the goal. */
  defensive: number;
  /** Years selling bucket 3 deep in a drawdown, over every stress sequence. */
  soldLow: number;
  /** Years with a frozen salary, over every stress sequence. */
  frozen: number;
  /** Lowest defensive years left in any stress sequence. */
  minCovered: number;
  /** Real capital after 30 years and at the horizon, reference sequence. */
  wealth30: number;
  wealthEnd: number;
  /** Lowest real capital at the horizon among the stress sequences. */
  worstEnd: number;
  depleted: boolean;
}

/** The withdrawal phase with each total of defensive years (split by `cashShare`, a fraction). */
export function compareSizes(
  lots: readonly Lot[],
  p: Params,
  totals: readonly number[],
  cashShare: number,
): SizeComparison[] {
  const capital = worth(lots);
  const gross = grossFor(p.net, lots, p.brackets);
  return totals.map((total) => {
    const sizes = { cash: total * cashShare, bonds: total * (1 - cashShare) };
    const ref = withdrawalPhase(lots, p, 'reference', sizes);
    const stress = SEQUENCES.filter((s) => s !== 'reference').map((s) => withdrawalPhase(lots, p, s, sizes));
    return {
      total,
      ...sizes,
      defensive: capital > 0 ? Math.min((total * gross) / capital, 1) : 0,
      soldLow: stress.reduce((s, w) => s + w.soldLow, 0),
      frozen: stress.reduce((s, w) => s + w.frozen, 0),
      minCovered: Math.min(...stress.map((w) => w.minCovered)),
      wealth30: ref.wealthAt(30),
      wealthEnd: ref.wealthAt(p.horizon),
      worstEnd: Math.min(...stress.map((w) => w.wealthAt(p.horizon))),
      depleted: [ref, ...stress].some((w) => w.depleted !== null),
    };
  });
}
