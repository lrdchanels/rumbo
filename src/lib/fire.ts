// FIRE goal and its withdrawal rule: each year, a fixed share of what the portfolio is worth.
//
// One pot, in equity: the salary of a year is `rate` of the capital at its start, after taxes. It
// rises and falls with the portfolio, so the capital can never run out; the price is a salary that
// falls in bad years, so the fixed expenses must fit in the salary of the worst ones.
//
// Lots carry their FIFO cost (inherited through fund transfers, from taxReport().open), so the tax
// of a withdrawal comes from the real gain of the units that would leave, not from an assumed
// percentage.
//
//  - Accumulation runs month by month in nominal euros (tax is on nominal gains) at the configured
//    return; the goal and the contribution follow inflation, and results are also given in today's
//    euros.
//  - The goal is reached the first month in which `rate` × capital, minus its taxes (income tax on
//    the gain and, if configured, wealth tax), pays the net salary.
//  - The withdrawal phase runs year by year over a path of real returns: the configured one, or
//    every period of the US record since 1871 (lib/history.ts: the one the app ships with or a
//    newer download, read as a circle past its last year) with equity cut by `equityHaircut`.
//    Periods are ranked by their lowest real salary: that is what a bad period does to you.
//  - The simulation takes the oldest lots of all the funds; this year's real sale (`yearlySale`)
//    chooses: FIFO runs per fund, so it sells what is above its target and the funds with least gain.
// Orientative: no other income (so the personal allowance shelters the first euros of gain, raised at
// 65 and 75 when the age is known), the tax scale of the configuration, yearly steps.

import { type Day, yearOf } from './dates';
import type { HistoryData } from './history';
import { BUNDLED_HISTORY } from './history-data';
import { TOL } from './movements';
import { splitWithdrawal } from './plan';

/** One bracket of the savings tax scale: `rate` (%) up to `upTo` € (null: no limit). */
export interface Bracket {
  upTo: number | null;
  rate: number;
}

/** State savings scale (base del ahorro), in force since 2025 (Ley 7/2024). */
export const SAVINGS_BRACKETS: readonly Bracket[] = [
  { upTo: 6000, rate: 19 },
  { upTo: 50000, rate: 21 },
  { upTo: 200000, rate: 23 },
  { upTo: 300000, rate: 27 },
  { upTo: null, rate: 30 },
];

/** State personal allowance (art. 57 LIRPF) and what it rises to from 65 and from 75 years old. */
export const PERSONAL_ALLOWANCE = 5550;
const ALLOWANCE_65 = 1150;
const ALLOWANCE_75 = 1400;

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
  /** Share of the capital withdrawn each year, gross (%): it sets the goal and every salary. */
  rate: number;
  /** Net salary per month that cannot be cut (rent, bills); 0 = not given. */
  fixed: number;
  /** Contribution per month. */
  contribution: number;
  /** Yearly nominal return of the portfolio (%). */
  ret: number;
  inflation: number;
  /** 0 = unknown. */
  birthYear: number;
  /** Years of the withdrawal phase. */
  horizon: number;
  /** Points a year taken from the historical equity returns (the US beat the world). */
  equityHaircut: number;
  taxBrackets: Bracket[];
  /** Wealth tax: exempt amount and average rate (%) over the rest; 0 = not paid. */
  wealthExempt: number;
  wealthRate: number;
  /** Personal allowance (mínimo personal) in €: without other income it shelters the first euros of
   *  the savings base (art. 56.2 LIRPF). Raised by law at 65 and 75 when the year of birth is known. */
  allowance: number;
  /** Funds left out of the FIRE capital (an emergency fund, say). */
  excluded: string[];
  start: FireStart | null;
}

export const fireDefaults = (): FireConfig => ({
  net: 0,
  rate: 2,
  fixed: 0,
  contribution: 0,
  ret: 7,
  inflation: 2,
  birthYear: 0,
  horizon: 60,
  equityHaircut: 1.5,
  taxBrackets: SAVINGS_BRACKETS.map((b) => ({ ...b })),
  wealthExempt: 700_000,
  wealthRate: 0,
  allowance: PERSONAL_ALLOWANCE,
  excluded: [],
  start: null,
});

/** Settings the arrival depends on: changing one makes the pace start again. */
const PLAN_KEYS = [
  'net',
  'rate',
  'contribution',
  'ret',
  'inflation',
  'wealthExempt',
  'wealthRate',
  'allowance',
  // The age raises the personal allowance at 65 and 75.
  'birthYear',
] as const;

/** Whether `b` changes the plan the pace is measured against (not only how it is shown). */
export function planChanged(a: FireConfig, b: FireConfig): boolean {
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((i) => y.includes(i));
  return (
    PLAN_KEYS.some((k) => a[k] !== b[k]) ||
    JSON.stringify(a.taxBrackets) !== JSON.stringify(b.taxBrackets) ||
    !same(a.excluded, b.excluded)
  );
}

/** The configuration ready for calculations: fractions, € per year. */
export interface Params {
  net: number;
  rate: number;
  contribution: number;
  ret: number;
  inflation: number;
  horizon: number;
  equityHaircut: number;
  brackets: readonly Bracket[];
  wealthExempt: number;
  wealthRate: number;
  /** Personal allowance under 65, from 65 and from 75, in €. */
  allowance: readonly [number, number, number];
  /** Age at the start of the phase (today, or the goal after `atGoal`); null = unknown. */
  age: number | null;
  /** Record the historical simulation replays. */
  history: HistoryData;
}

/** Brackets by their limit, the one without limit last (a restored file may hold them unsorted). */
const sortBrackets = (bs: readonly Bracket[]) =>
  [...bs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));

export const paramsOf = (c: FireConfig, history: HistoryData = BUNDLED_HISTORY, today?: Day): Params => ({
  net: c.net * 12,
  rate: c.rate / 100,
  contribution: c.contribution,
  ret: c.ret / 100,
  inflation: c.inflation / 100,
  horizon: Math.round(c.horizon),
  equityHaircut: c.equityHaircut / 100,
  brackets: sortBrackets(c.taxBrackets),
  wealthExempt: c.wealthExempt,
  wealthRate: c.wealthRate / 100,
  allowance: [c.allowance, c.allowance + ALLOWANCE_65, c.allowance + ALLOWANCE_65 + ALLOWANCE_75],
  age: c.birthYear > 0 && today !== undefined ? yearOf(today) - c.birthYear : null,
  history,
});

/**
 * The parameters for the withdrawal phase, whose money is in today's euros: the tax limits (bracket
 * limits and wealth tax exemption) are fixed in euros, not indexed, so by the goal, `months` away,
 * they are worth less in today's euros.
 */
export function atGoal(p: Params, months: number): Params {
  const k = (1 + p.inflation) ** (-months / 12);
  return {
    ...p,
    brackets: p.brackets.map((b) => ({ ...b, upTo: b.upTo === null ? null : b.upTo * k })),
    wealthExempt: p.wealthExempt * k,
    allowance: p.allowance.map((a) => a * k) as unknown as Params['allowance'],
    age: p.age === null ? null : p.age + months / 12,
  };
}

/** The parameters `years` later in the same phase: only the age moves (and with it the allowance). */
export const later = <T extends Tax>(t: T, years: number): T =>
  t.age === null || t.age === undefined || years === 0 ? t : { ...t, age: t.age + years };

/* ---------- tax ---------- */

/** What the taxes of a year depend on. */
export type Tax = Pick<Params, 'brackets' | 'wealthExempt' | 'wealthRate'> &
  Partial<Pick<Params, 'allowance' | 'age'>>;

/** Personal allowance for the age of `t` (the one under 65 when the age is unknown). */
export const allowanceOf = (t: Tax): number => {
  if (!t.allowance) return 0;
  const age = t.age ?? null;
  return t.allowance[age === null || age < 65 ? 0 : age < 75 ? 1 : 2];
};

/**
 * Income tax of a yearly gain on the savings scale (a loss pays nothing). The personal allowance,
 * with no other income, is taxed at zero: the scale on the gain minus the scale on the allowance
 * (art. 56.2 and 63.2 LIRPF).
 */
export function savingsTax(gain: number, brackets: readonly Bracket[], allowance = 0): number {
  if (!(gain > 0) || !brackets.length) return 0;
  const sheltered = Math.min(Math.max(allowance, 0), gain);
  return scaleTax(gain, brackets) - (sheltered > 0 ? scaleTax(sheltered, brackets) : 0);
}

function scaleTax(gain: number, brackets: readonly Bracket[]): number {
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

/**
 * Wealth tax on `capital` after its joint limit with income tax (art. 31 LIP): both together cannot
 * exceed 60 % of the taxable income, leaving out gains on assets held over a year and their income
 * tax, and the cut is at most 80 %. Withdrawals sell the oldest lots (held over a year), the only
 * income here, so that base is 0 and 20 % of the tax is paid.
 */
export const wealthTax = (capital: number, t: Tax): number =>
  0.2 * t.wealthRate * Math.max(capital - t.wealthExempt, 0);

/* ---------- lots ---------- */

/** Units bought on `day` for `cost`, worth `value`. */
export interface Lot {
  day: number;
  cost: number;
  value: number;
}

/** Lots of the funds in the FIRE capital, valued at their last price, oldest first. A lot without
 *  cost (units that arrived without a purchase) counts as having no gain. */
export function lotsOf(
  open: readonly { isin: string; day: number; units: number; cost: number }[],
  nav: (isin: string) => number,
  included: (isin: string) => boolean,
): Lot[] {
  const lots: Lot[] = [];
  for (const l of open) {
    const value = l.units * nav(l.isin);
    if (!included(l.isin) || l.units <= TOL || !(value > TOL)) continue;
    lots.push({ day: l.day, cost: Number.isNaN(l.cost) ? value : l.cost, value });
  }
  return lots.sort((a, b) => a.day - b.day);
}

/** Gain of taking `amount` of value FIFO without touching the lots. What goes beyond them has no
 *  gain. */
export function gainFor(lots: readonly Lot[], amount: number): number {
  let left = amount;
  let gain = 0;
  for (const l of lots) {
    if (left <= TOL) return gain;
    if (l.value <= TOL) continue;
    const f = Math.min(left / l.value, 1);
    gain += f * (l.value - l.cost);
    left -= f * l.value;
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
    out.push({ ...l, cost: l.cost * f, value: left });
    l.cost *= 1 - f;
    l.value -= left;
    left = 0;
  }
  return out;
}

const worth = (lots: readonly Lot[]): number => lots.reduce((s, l) => s + l.value, 0);

/** Net that remains of a gross withdrawal after its taxes (`capital` = what the lots are worth). */
export function netFor(gross: number, lots: readonly Lot[], t: Tax, capital = worth(lots)): number {
  return gross - savingsTax(gainFor(lots, gross), t.brackets, allowanceOf(t)) - wealthTax(capital, t);
}

/**
 * Gross withdrawal that leaves `net` after taxes. The net grows with the gross and is linear between
 * the lots' and brackets' edges, so a bracketed regula falsi (Illinois) lands on it in a few steps;
 * it never leaves the bracket, so it cannot do worse than bisection. Returns a gross whose net is at
 * least `net` and within a thousandth of a cent of it.
 */
export function grossFor(net: number, lots: readonly Lot[], t: Tax, capital = worth(lots)): number {
  if (!(net > 0)) return 0;
  const top = Math.max(0, ...t.brackets.map((b) => b.rate)) / 100;
  const f = (g: number) => netFor(g, lots, t, capital) - net;
  let lo = net;
  let flo = f(lo);
  if (flo >= 0) return lo;
  let hi = (net + t.wealthRate * capital) / Math.max(1 - top, 0.05) + 1;
  let fhi = f(hi);
  // A scale near 100 % needs more: widen until the net is reached.
  for (let i = 0; i < 60 && fhi < 0; i++) {
    lo = hi;
    flo = fhi;
    hi *= 2;
    fhi = f(hi);
  }
  // wlo and whi weigh the interpolation (Illinois halves the end that stays); fhi is the real excess.
  let wlo = flo;
  let whi = fhi;
  let side = 0;
  for (let i = 0; i < 100 && hi - lo > 1e-9 * hi && fhi > 1e-5; i++) {
    const x = hi - (whi * (hi - lo)) / (whi - wlo);
    const mid = x > lo && x < hi ? x : (lo + hi) / 2;
    const fm = f(mid);
    if (fm < 0) {
      lo = mid;
      wlo = fm;
      if (side === -1) whi /= 2;
      side = -1;
    } else {
      hi = mid;
      fhi = whi = fm;
      if (side === 1) wlo /= 2;
      side = 1;
    }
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
  /** Taxes of the first year over the gross. */
  taxRate: number;
  /** Lots at the goal in today's euros (cost and value), oldest first. */
  lots: Lot[];
}

/**
 * Month by month: every lot grows at the return, then the contribution (indexed to inflation) comes
 * in as a new lot. `lots` are today's lots, oldest first; `day` is today.
 */
export function accumulate(
  lots: readonly Lot[],
  p: Params,
  day: number,
  { months = MAX_MONTHS, contribution = p.contribution }: { months?: number; contribution?: number } = {},
): Accumulation {
  const monthly = (1 + p.ret) ** (1 / 12);
  const queue = lots.filter((l) => l.value > TOL).map((l) => ({ ...l }));
  const real: number[] = [];
  let fire: Omit<Accumulation, 'real'> | null = null;
  let until = months;
  for (let m = 0; m <= until; m++) {
    const level = (1 + p.inflation) ** (m / 12);
    const capital = worth(queue);
    real.push(capital / level);
    const need = p.net * level;
    const tx = later(p, Math.floor(m / 12));
    if (!fire && p.net > 0 && p.rate > 0 && netFor(p.rate * capital, queue, tx, capital) >= need - 0.005) {
      const gross = grossFor(need, queue, tx, capital);
      fire = {
        fireMonth: m,
        target: gross / p.rate / level,
        gross: gross / level,
        taxRate: gross > 0 ? (gross - need) / gross : 0,
        lots: queue.map((l) => ({ ...l, cost: l.cost / level, value: l.value / level })),
      };
      until = Math.min(months, m + AFTER_GOAL);
    }
    if (m === until) break;
    for (const l of queue) l.value *= monthly;
    const amount = contribution * (1 + p.inflation) ** ((m + 1) / 12);
    if (amount > 0) queue.push({ day: day + (m + 1) * DAYS_PER_MONTH, cost: amount, value: amount });
  }
  if (fire) return { real, ...fire };
  const gross = grossFor(p.net, lots, p);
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

/** Capital the plan expected `months` after the start (nominal), at the return, and what it planned
 *  to contribute (one contribution per full month). */
export function expectedAt(
  start: FireStart,
  p: Params,
  months: number,
): { expected: number; planned: number } {
  const grow = (m: number) => (1 + p.ret) ** (m / 12);
  let expected = start.capital * grow(months);
  let planned = 0;
  for (let k = 1; k <= Math.floor(months + 1e-9); k++) {
    const c = p.contribution * (1 + p.inflation) ** (k / 12);
    planned += c;
    expected += c * grow(months - k);
  }
  return { expected, planned };
}

/** Money that came into the FIRE capital after `day`: buys and sales of its funds, transfers
 *  included (between two of its funds they cancel out; from or to a fund outside they do not). */
export const contributedSince = (
  mov: readonly { day: number; isin: string; amount: number }[],
  day: number,
  included: (isin: string) => boolean,
): number => mov.reduce((s, o) => (o.day > day && included(o.isin) ? s + o.amount : s), 0);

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

/* ---------- withdrawal phase ---------- */

/** Real yearly returns of the portfolio and the inflation of each year. */
export interface Path {
  equity: readonly number[];
  inflation: readonly number[];
}

/** The configured return, every year. */
export function objectivePath(p: Params, years: number): Path {
  const fill = (v: number) => Array<number>(years).fill(v);
  return { equity: fill((1 + p.ret) / (1 + p.inflation) - 1), inflation: fill(p.inflation) };
}

/**
 * The record from `year` on, equity cut by the haircut. Past its last year it goes on from its first
 * one (a circular record), so every period is made of real years with their ups and downs: filling it
 * with the mean would take the sequence risk out of the recent periods.
 */
export function historicalPath(p: Params, year: number, years: number): Path {
  const h = p.history;
  const n = h.equity.length;
  const from = year - h.from;
  const series = (key: 'equity' | 'inflation') =>
    Array.from({ length: years }, (_, i) => h[key][(((from + i) % n) + n) % n]!);
  return { equity: series('equity').map((r) => r - p.equityHaircut), inflation: series('inflation') };
}

/** Start years of the historical periods: every year of the record. */
export const historyStarts = (h: HistoryData): number[] =>
  Array.from({ length: h.equity.length }, (_, i) => h.from + i);

export interface WithdrawalYear {
  year: number;
  /** Capital at the start of the year, before the withdrawal, in euros of the start. */
  capital: number;
  /** Net salary paid and its taxes, in euros of the start. */
  salary: number;
  tax: number;
}

export interface Withdrawal {
  years: WithdrawalYear[];
  /** Lowest real yearly salary. */
  minSalary: number;
  /** Years with the salary below the goal's. */
  below: number;
  /** Capital in euros of the start after `y` years (the last one when beyond). */
  wealthAt(y: number): number;
  /** Taxes over everything withdrawn. */
  taxRate: number;
}

/**
 * Year by year from the goal over `path`: `rate` of the capital leaves at the start of each year
 * (FIFO, its tax from the gain of those lots) and the rest grows. `lots` are the lots at the goal in
 * today's euros.
 */
export function withdrawalPhase(
  lots: readonly Lot[],
  p: Params,
  path: Path = objectivePath(p, p.horizon),
): Withdrawal {
  const queue = lots.filter((l) => l.value > TOL).map((l) => ({ ...l }));
  const horizon = Math.min(p.horizon, path.equity.length);
  const years: WithdrawalYear[] = [];
  const wealth: number[] = [];
  let level = 1;
  for (let y = 0; y < horizon; y++) {
    const capital = worth(queue);
    const gross = p.rate * capital;
    const salary = netFor(gross, queue, later(p, y), capital);
    wealth.push(capital / level);
    years.push({ year: y, capital: capital / level, salary: salary / level, tax: (gross - salary) / level });
    take(queue, gross);
    const growth = (1 + path.equity[y]!) * (1 + path.inflation[y]!);
    for (const l of queue) l.value *= growth;
    level *= 1 + path.inflation[y]!;
  }
  wealth.push(worth(queue) / level);
  const gross = years.reduce((s, y) => s + y.salary + y.tax, 0);
  return {
    years,
    minSalary: Math.min(...years.map((y) => y.salary)),
    below: years.filter((y) => y.salary < p.net - 0.5).length,
    wealthAt: (y) => wealth[Math.min(Math.max(y, 0), wealth.length - 1)] ?? 0,
    taxRate: gross > 0 ? years.reduce((s, y) => s + y.tax, 0) / gross : 0,
  };
}

/** What happened over every historical period. */
export interface HistoryResult {
  periods: number;
  /** Lowest real yearly salary of the worst period, and the year it started. */
  minSalary: number;
  minYear: number;
  /** Lowest real yearly salary of the median period, and the year it started. */
  medianSalary: number;
  medianYear: number;
  /** Mean years per period with the salary below the goal's. */
  below: number;
  /** Real capital at the horizon: median over the periods, and that of the worst one. */
  medianEnd: number;
  worstEnd: number;
  /** Mean share of the withdrawals taken by taxes. */
  taxRate: number;
}

const middle = <T>(xs: readonly T[]) => xs[Math.floor((xs.length - 1) / 2)]!;

/** The withdrawal phase started in every year of the record, ranked by its lowest salary; periods
 *  whose salary never fell (they all tie at the first one) by the capital they end with. */
export function history(lots: readonly Lot[], p: Params): HistoryResult {
  const runs = historyStarts(p.history).map((year) => {
    const w = withdrawalPhase(lots, p, historicalPath(p, year, p.horizon));
    return { year, w, end: w.wealthAt(p.horizon) };
  });
  const bySalary = [...runs].sort((a, b) => a.w.minSalary - b.w.minSalary || a.end - b.end);
  const ends = runs.map((r) => r.end).sort((a, b) => a - b);
  const mean = (f: (w: Withdrawal) => number) => runs.reduce((s, r) => s + f(r.w), 0) / runs.length;
  return {
    periods: runs.length,
    minSalary: bySalary[0]!.w.minSalary,
    minYear: bySalary[0]!.year,
    medianSalary: middle(bySalary).w.minSalary,
    medianYear: middle(bySalary).year,
    below: mean((w) => w.below),
    medianEnd: middle(ends),
    worstEnd: bySalary[0]!.end,
    taxRate: mean((w) => w.taxRate),
  };
}

/**
 * The salary goal whose worst historical period still pays `floor` a year: what the fixed expenses
 * need. The worst salary grows almost in proportion to the goal, so a few fixed-point rounds on the
 * net land on it. `at` gives the parameters of the withdrawal phase for a goal `months` away. null
 * when that goal is not reached within the projection.
 */
export function goalForFloor(
  lots: readonly Lot[],
  p: Params,
  day: number,
  floor: number,
  at: (months: number) => Params,
): Accumulation | null {
  let net = p.net;
  let acc: Accumulation | null = null;
  for (let i = 0; i < 8; i++) {
    acc = accumulate(lots, { ...p, net }, day);
    if (acc.fireMonth === null || !acc.lots.length) return null;
    const worst = history(acc.lots, at(acc.fireMonth)).minSalary;
    if (Math.abs(worst - floor) <= 0.005 * floor) break;
    net *= worst > 0 ? floor / worst : 2;
  }
  return acc;
}

/* ---------- this year's withdrawal ---------- */

export interface SaleRow {
  isin: string;
  /** Class it belongs to. */
  group: string;
  amount: number;
  /** Gain of the units sold (FIFO inside the fund). */
  gain: number;
}

export interface YearlySale {
  rows: SaleRow[];
  gross: number;
  tax: number;
  net: number;
  /** Tax of taking the same amount from the oldest lots of all the funds, as the simulation does. */
  taxFifo: number;
}

/**
 * This year's withdrawal of `amount`: split among the classes by `splitWithdrawal` (what is above its
 * target first, so selling rebalances) and, inside a class, taken first from the funds whose FIFO
 * lots carry the least gain per euro. FIFO runs per fund, so choosing the fund is choosing the tax.
 * A class with no target (fixed and tactical ones) gives its proportional share, without rebalancing.
 * `lots` are the lots of every fund in the FIRE capital, by ISIN, oldest first; `capital` is what
 * that capital is worth (for the wealth tax).
 */
export function yearlySale(
  classes: readonly { name: string; value: number; target: number | null; isins: readonly string[] }[],
  lots: ReadonlyMap<string, readonly Lot[]>,
  amount: number,
  capital: number,
  t: Tax,
): YearlySale {
  const total = classes.reduce((s, c) => s + c.value, 0);
  const share = (c: { value: number }) => (total > 0 ? (amount * c.value) / total : 0);
  // The plan classes split their part among themselves; the others give their share as it is.
  const inPlan = classes.flatMap((c) => (c.target === null ? [] : [{ value: c.value, target: c.target }]));
  const planSplit = splitWithdrawal(
    inPlan,
    inPlan.reduce((s, c) => s + share(c), 0),
  );
  let k = 0;
  const split = classes.map((c) => (c.target === null ? share(c) : planSplit[k++]!));
  const rows: SaleRow[] = [];
  classes.forEach((c, i) => {
    let left = split[i]!;
    const funds = c.isins
      .map((isin) => {
        const l = lots.get(isin) ?? [];
        const value = worth(l);
        const part = Math.min(left, value);
        return { isin, l, value, perEuro: part > TOL ? gainFor(l, part) / part : 0 };
      })
      .filter((f) => f.value > TOL)
      .sort((a, b) => a.perEuro - b.perEuro);
    for (const f of funds) {
      if (left <= TOL) break;
      const sold = Math.min(left, f.value);
      rows.push({ isin: f.isin, group: c.name, amount: sold, gain: gainFor(f.l, sold) });
      left -= sold;
    }
  });
  const gross = rows.reduce((s, r) => s + r.amount, 0);
  const gain = rows.reduce((s, r) => s + r.gain, 0);
  const tax = savingsTax(gain, t.brackets, allowanceOf(t)) + wealthTax(capital, t);
  const all = [...lots.values()].flat().sort((a, b) => a.day - b.day);
  return { rows, gross, tax, net: gross - tax, taxFifo: gross - netFor(gross, all, t, capital) };
}
