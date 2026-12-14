// FIRE goal and the three-bucket strategy: 1 cash, 2 quality bonds, 3 growth equity.
//
// Lots carry their FIFO cost (inherited through fund transfers, from taxReport().open), so the tax
// of a withdrawal comes from the real gain of the units that would leave, not from an assumed
// percentage. A transfer between funds is not taxed in Spain (art. 94 LIRPF): when bucket 3 fills
// buckets 1 and 2, its oldest lots move with their cost, and the cash bucket later realises them.
//
//  - Accumulation runs month by month in nominal euros (tax is on nominal gains); each lot grows at
//    the return of its bucket, the goal and the contribution follow inflation, and results are also
//    given in today's euros.
//  - The goal is reached the first month in which `rate` × capital, minus its taxes (income tax on
//    the gain and, if configured, wealth tax), pays the net salary.
//  - The withdrawal phase runs year by year over a path of real returns: the configured ones, or
//    every period of the US record since 1871 (lib/history.ts: the one the app ships with or a
//    newer download, read as a circle past its last year) with equity cut by `equityHaircut`.
//    Spending leaves bucket 1, bucket 2 refills 1 and bucket 3 refills 2 only while it is not in a
//    deep drawdown, unless bucket 2 is spent (then only bucket 1 is kept full). The salary keeps
//    its real value while it fits in the ceiling rate; when it does not, it rises only as far as the
//    ceiling allows and does not go down in euros, unless it would take more than `maxRate` of what
//    is left: then it is cut to that. A share of what is left never empties it, so with the cap the
//    capital cannot run out; the cost is a lower salary in the worst years.
// Orientative: no other income (so the personal allowance shelters the first euros of gain, raised at
// 65 and 75 when the age is known), the tax scale of the configuration, yearly steps.

import { type Day, yearOf } from './dates';
import type { HistoryData } from './history';
import { BUNDLED_HISTORY } from './history-data';
import { TOL } from './movements';

/** 0 = outside the FIRE capital. */
export type Bucket = 0 | 1 | 2 | 3;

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
  /** Capital in buckets 1, 2 and 3 (a start saved before this existed: all in 3). */
  values?: [number, number, number];
}

/** The FIRE plan as the user configures it (percentages as %, money in today's euros). */
export interface FireConfig {
  /** Net salary per month; 0 = not configured. */
  net: number;
  /** Withdrawal rate per year that sets the goal (%). */
  rate: number;
  /** Highest rate taken in bad years to keep the real salary; above it the salary freezes (%). */
  ceiling: number;
  /** Most that is ever withdrawn of the capital left in a year: above it the salary is cut, so the
   *  capital never runs out (%); 0 = no cap (the salary never falls in euros, and can run out). */
  maxRate: number;
  /** Contribution per month. */
  contribution: number;
  /** Yearly nominal return of bucket 3 (%). */
  ret: number;
  inflation: number;
  /** 0 = unknown. */
  birthYear: number;
  cashYears: number;
  bondYears: number;
  /** Drawdown of bucket 3 (%) from which it no longer refills bucket 2. */
  drawdownLimit: number;
  /** Yearly nominal returns of buckets 1 and 2 (%). */
  cashReturn: number;
  bondReturn: number;
  /** Years of the withdrawal phase. */
  horizon: number;
  /** Points a year taken from the historical equity returns (the US beat the world). */
  equityHaircut: number;
  /** Total defensive years compared. */
  compareYears: number[];
  taxBrackets: Bracket[];
  /** Wealth tax: exempt amount and average rate (%) over the rest; 0 = not paid. */
  wealthExempt: number;
  wealthRate: number;
  /** Personal allowance (mínimo personal) in €: without other income it shelters the first euros of
   *  the savings base (art. 56.2 LIRPF). Raised by law at 65 and 75 when the year of birth is known. */
  allowance: number;
  /** Bucket of each ISIN; missing = 3. */
  buckets: Record<string, Bucket>;
  start: FireStart | null;
}

export const fireDefaults = (): FireConfig => ({
  net: 0,
  rate: 3,
  ceiling: 3,
  maxRate: 4.5,
  contribution: 0,
  ret: 7,
  inflation: 2,
  birthYear: 0,
  cashYears: 1,
  bondYears: 5,
  drawdownLimit: 15,
  cashReturn: 2,
  bondReturn: 3,
  horizon: 60,
  equityHaircut: 1.5,
  compareYears: [4, 5, 6, 7, 8, 10],
  taxBrackets: SAVINGS_BRACKETS.map((b) => ({ ...b })),
  wealthExempt: 700_000,
  wealthRate: 0,
  allowance: PERSONAL_ALLOWANCE,
  buckets: {},
  start: null,
});

export const bucketOf = (c: Pick<FireConfig, 'buckets'>, isin: string): Bucket => c.buckets[isin] ?? 3;

/** Settings the arrival depends on: changing one makes the pace start again. */
const PLAN_KEYS = [
  'net',
  'rate',
  'contribution',
  'ret',
  'inflation',
  'cashReturn',
  'bondReturn',
  'wealthExempt',
  'wealthRate',
  'allowance',
  // The age raises the personal allowance at 65 and 75.
  'birthYear',
] as const;

/** Whether `b` changes the plan the pace is measured against (not only how it is shown). */
export function planChanged(a: FireConfig, b: FireConfig): boolean {
  const sameBuckets = (x: FireConfig, y: FireConfig) =>
    Object.keys({ ...x.buckets, ...y.buckets }).every((i) => bucketOf(x, i) === bucketOf(y, i));
  return (
    PLAN_KEYS.some((k) => a[k] !== b[k]) ||
    JSON.stringify(a.taxBrackets) !== JSON.stringify(b.taxBrackets) ||
    !sameBuckets(a, b)
  );
}

/** The configuration ready for calculations: fractions, € per year. */
export interface Params {
  net: number;
  rate: number;
  ceiling: number;
  /** 0 = no cap. */
  maxRate: number;
  contribution: number;
  ret: number;
  inflation: number;
  cashYears: number;
  bondYears: number;
  drawdownLimit: number;
  cashReturn: number;
  bondReturn: number;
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
  ceiling: Math.max(c.ceiling, c.rate) / 100,
  maxRate: c.maxRate > 0 ? Math.min(Math.max(c.maxRate, c.ceiling, c.rate), 99) / 100 : 0,
  contribution: c.contribution,
  ret: c.ret / 100,
  inflation: c.inflation / 100,
  cashYears: c.cashYears,
  bondYears: c.bondYears,
  drawdownLimit: c.drawdownLimit / 100,
  cashReturn: c.cashReturn / 100,
  bondReturn: c.bondReturn / 100,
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

/** Units bought on `day` for `cost`, worth `value`, in a bucket. */
export interface Lot {
  day: number;
  cost: number;
  value: number;
  bucket: 1 | 2 | 3;
}

/** Lots of the funds in a bucket, valued at their last price, oldest first. A lot without cost
 *  (units that arrived without a purchase) counts as having no gain. */
export function lotsOf(
  open: readonly { isin: string; day: number; units: number; cost: number }[],
  nav: (isin: string) => number,
  bucket: (isin: string) => Bucket,
): Lot[] {
  const lots: Lot[] = [];
  for (const l of open) {
    const b = bucket(l.isin);
    const value = l.units * nav(l.isin);
    if (b === 0 || l.units <= TOL || !(value > TOL)) continue;
    lots.push({ day: l.day, cost: Number.isNaN(l.cost) ? value : l.cost, value, bucket: b });
  }
  return lots.sort((a, b) => a.day - b.day);
}

/** Several queues read one after the other as one queue, without copying them (the withdrawal
 *  phase spends bucket 1, then 2, then 3). */
export class Chain {
  constructor(readonly parts: readonly (readonly Lot[])[]) {}
}

/** Lots in FIFO order: one queue or a chain of them. */
export type Lots = readonly Lot[] | Chain;

/** Gain of taking `amount` of value FIFO (in the order of `lots`) without touching them. What goes
 *  beyond the lots has no gain. */
export function gainFor(lots: Lots, amount: number): number {
  let left = amount;
  let gain = 0;
  for (const part of lots instanceof Chain ? lots.parts : [lots]) {
    for (const l of part) {
      if (left <= TOL) return gain;
      if (l.value <= TOL) continue;
      const f = Math.min(left / l.value, 1);
      gain += f * (l.value - l.cost);
      left -= f * l.value;
    }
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

/** Adds lots to a bucket keeping its queue in acquisition order (a fund keeps the original dates). */
function put(queue: Lot[], pieces: readonly Lot[], bucket: 1 | 2 | 3): void {
  for (const p of pieces) {
    let i = queue.length;
    while (i > 0 && queue[i - 1]!.day > p.day) i--;
    queue.splice(i, 0, { ...p, bucket });
  }
}

const worth = (lots: Lots): number => {
  let s = 0;
  for (const part of lots instanceof Chain ? lots.parts : [lots]) for (const l of part) s += l.value;
  return s;
};

/** Net that remains of a gross withdrawal after its taxes (`capital` = what the lots are worth). */
export function netFor(gross: number, lots: Lots, t: Tax, capital = worth(lots)): number {
  return gross - savingsTax(gainFor(lots, gross), t.brackets, allowanceOf(t)) - wealthTax(capital, t);
}

/**
 * Gross withdrawal that leaves `net` after taxes. The net grows with the gross and is linear between
 * the lots' and brackets' edges, so a bracketed regula falsi (Illinois) lands on it in a few steps;
 * it never leaves the bracket, so it cannot do worse than bisection. Returns a gross whose net is at
 * least `net` and within a thousandth of a cent of it.
 */
export function grossFor(net: number, lots: Lots, t: Tax, capital = worth(lots)): number {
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
 * Month by month: every lot grows at the return of its bucket, then the contribution (indexed to
 * inflation) comes into bucket 3 as a new lot. `lots` are today's lots, oldest first; `day` is today.
 */
export function accumulate(
  lots: readonly Lot[],
  p: Params,
  day: number,
  { months = MAX_MONTHS, contribution = p.contribution }: { months?: number; contribution?: number } = {},
): Accumulation {
  const monthly = [0, p.cashReturn, p.bondReturn, p.ret].map((r) => (1 + r) ** (1 / 12));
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
    for (const l of queue) l.value *= monthly[l.bucket]!;
    const amount = contribution * (1 + p.inflation) ** ((m + 1) / 12);
    if (amount > 0)
      queue.push({ day: day + (m + 1) * DAYS_PER_MONTH, cost: amount, value: amount, bucket: 3 });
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

/** Yearly return of bucket 3 that reaches the goal in `months` (null if not even 50 % does). */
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

/** Capital the plan expected `months` after the start (nominal), each bucket at its return, and
 *  what it planned to contribute (one contribution per full month, into bucket 3). */
export function expectedAt(
  start: FireStart,
  p: Params,
  months: number,
): { expected: number; planned: number } {
  const grow = (r: number, m: number) => (1 + r) ** (m / 12);
  const [v1, v2, v3] = start.values ?? [0, 0, start.capital];
  let expected = v1 * grow(p.cashReturn, months) + v2 * grow(p.bondReturn, months) + v3 * grow(p.ret, months);
  let planned = 0;
  for (let k = 1; k <= Math.floor(months + 1e-9); k++) {
    const c = p.contribution * (1 + p.inflation) ** (k / 12);
    planned += c;
    expected += c * grow(p.ret, months - k);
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
 * How much leaves each fund of bucket 3 to take out `amount`, so that building the buckets also
 * rebalances bucket 3: funds outside the plan (weight 0) go first, in proportion to value; then each
 * class keeps min(its value, weight × S), with S such that what is kept is what remains, so the most
 * overweight classes give until they are back at their weight and none falls below it while another
 * is over (the closest to the plan without buying). Within a class, in proportion to value. Without
 * weights, in proportion to value.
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
  const groups = new Map<string, SourceFund[]>();
  for (const f of funds) {
    const k = f.cls !== null && weights.has(f.cls) ? f.cls : `\0${f.isin}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const weightSum = [...groups.keys()].reduce((s, k) => s + Math.max(weights.get(k) ?? 0, 0), 0);
  const all = [...groups].map(([k, fs]) => ({
    fs,
    v: fs.reduce((s, f) => s + f.value, 0),
    // Without weights every fund weighs its value: the same share leaves each one.
    w: weightSum > 0 ? Math.max(weights.get(k) ?? 0, 0) / weightSum : 0,
    give: 0,
  }));
  const zero = all.filter((g) => g.w === 0);
  const plan = all.filter((g) => g.w > 0);
  const zeroSum = zero.reduce((s, g) => s + g.v, 0);
  const first = plan.length ? Math.min(taken, zeroSum) : taken;
  for (const g of zero) g.give = zeroSum > 0 ? (g.v / zeroSum) * first : 0;
  const rest = taken - first;
  if (rest > TOL) {
    // What each class keeps grows with S; bisect S until the kept sum is what must remain.
    const keep = plan.reduce((s, g) => s + g.v, 0) - rest;
    const kept = (S: number) => plan.reduce((s, g) => s + Math.min(g.v, g.w * S), 0);
    let lo = 0;
    let hi = Math.max(...plan.map((g) => g.v / g.w));
    for (let i = 0; i < 100 && hi - lo > 1e-12 * hi; i++) {
      const mid = (lo + hi) / 2;
      if (kept(mid) < keep) lo = mid;
      else hi = mid;
    }
    const S = (lo + hi) / 2;
    for (const g of plan) g.give = g.v - Math.min(g.v, g.w * S);
    // Rounding of S: scale so that exactly `rest` leaves.
    const given = plan.reduce((s, g) => s + g.give, 0);
    if (given > 0) for (const g of plan) g.give *= rest / given;
  }
  for (const g of all) for (const f of g.fs) if (g.v > 0) out.set(f.isin, (g.give * f.value) / g.v);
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

type Destinations = {
  1: readonly { isin: string; value: number }[];
  2: readonly { isin: string; value: number }[];
};

/** Transfers from bucket 3 to fill buckets 1 and 2 with `toCash` and `toBonds`. Destinations share
 *  in proportion to their value (equally when empty). */
export function bucketMoves(
  funds: readonly SourceFund[],
  weights: ReadonlyMap<string, number>,
  toCash: number,
  toBonds: number,
  dest: Destinations,
): Move[] {
  const total = Math.max(toCash, 0) + Math.max(toBonds, 0);
  return splitMoves(funds, sourceSplit(funds, weights, total), toCash, toBonds, dest);
}

/** The transfers of `split` (amount out of each source fund) into buckets 1 and 2. */
export function splitMoves(
  funds: readonly SourceFund[],
  split: ReadonlyMap<string, number>,
  toCash: number,
  toBonds: number,
  dest: Destinations,
): Move[] {
  const total = Math.max(toCash, 0) + Math.max(toBonds, 0);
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

/** What the yearly refill moves along each route, in euros. */
export interface Refill {
  /** Bucket 2 → bucket 1. */
  fromBonds: number;
  /** Bucket 3 → bucket 1: what bucket 2 could not cover. */
  cashFromEquity: number;
  /** Bucket 3 → bucket 2. */
  bondsFromEquity: number;
}

/**
 * The refill of the strategy, as in the withdrawal phase: bucket 1 gets what it lacks (`toCash`)
 * from bucket 2 as far as bucket 2 has (`bonds`), and from bucket 3 the rest; bucket 2 gets from
 * bucket 3 what it lacks after giving, unless bucket 3 is deep in a drawdown. `toBonds` is what
 * bucket 2 lacks of its target before giving: negative when it holds more, and then that excess
 * pays bucket 1 before bucket 3 is touched.
 */
export function refillAmounts(toCash: number, toBonds: number, bonds: number, deep: boolean): Refill {
  const fromBonds = Math.min(Math.max(toCash, 0), Math.max(bonds, 0));
  return {
    fromBonds,
    cashFromEquity: Math.max(toCash, 0) - fromBonds,
    bondsFromEquity: deep ? 0 : Math.max(toBonds + fromBonds, 0),
  };
}

/**
 * How much leaves each fund of bucket 2 to take out `amount`: first the fund whose oldest lots (the
 * ones a transfer moves) carry the least gain per euro, emptying it before the next one.
 */
export function lowGainSplit(
  funds: readonly { isin: string; lots: readonly Lot[] }[],
  amount: number,
): Map<string, number> {
  const out = new Map<string, number>();
  const ranked = funds
    .map((f) => {
      const value = f.lots.reduce((s, l) => s + l.value, 0);
      const take = Math.min(amount, value);
      return { isin: f.isin, value, gain: take > 0 ? gainFor(f.lots, take) / take : 0 };
    })
    .filter((f) => f.value > TOL)
    .sort((a, b) => a.gain - b.gain);
  let left = amount;
  for (const f of ranked) {
    if (left <= TOL) break;
    const take = Math.min(left, f.value);
    out.set(f.isin, take);
    left -= take;
  }
  return out;
}

/**
 * Drawdown of a set of holdings from its peak over the price record: today's units at each day's
 * price, counting only days that price every fund. 0 when nothing can be measured.
 */
export function holdingsDrawdown(
  prices: { n: number; cols: ReadonlyMap<string, Float64Array> },
  holdings: readonly { isin: string; units: number }[],
): number {
  const cols = holdings.map((h) => ({ units: h.units, col: prices.cols.get(h.isin) }));
  if (!cols.length || cols.some((c) => !c.col)) return 0;
  let peak = 0;
  let last = Number.NaN;
  for (let d = 0; d < prices.n; d++) {
    let v = 0;
    for (const c of cols) v += c.units * c.col![d]!;
    if (!Number.isFinite(v)) continue;
    peak = Math.max(peak, v);
    last = v;
  }
  return peak > 0 && Number.isFinite(last) ? last / peak - 1 : 0;
}

/* ---------- withdrawal phase ---------- */

/** Real yearly returns of each bucket and the inflation of each year. */
export interface Path {
  equity: readonly number[];
  bonds: readonly number[];
  cash: readonly number[];
  inflation: readonly number[];
}

const real = (nominal: number, inflation: number) => (1 + nominal) / (1 + inflation) - 1;

/** The configured returns, every year. */
export function objectivePath(p: Params, years: number): Path {
  const fill = (v: number) => Array<number>(years).fill(v);
  return {
    equity: fill(real(p.ret, p.inflation)),
    bonds: fill(real(p.bondReturn, p.inflation)),
    cash: fill(real(p.cashReturn, p.inflation)),
    inflation: fill(p.inflation),
  };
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
  const series = (key: 'equity' | 'bonds' | 'cash' | 'inflation') =>
    Array.from({ length: years }, (_, i) => h[key][(((from + i) % n) + n) % n]!);
  return {
    equity: series('equity').map((r) => r - p.equityHaircut),
    bonds: series('bonds'),
    cash: series('cash'),
    inflation: series('inflation'),
  };
}

/** Start years of the historical periods: every year of the record. */
export const historyStarts = (h: HistoryData): number[] =>
  Array.from({ length: h.equity.length }, (_, i) => h.from + i);

export interface WithdrawalYear {
  year: number;
  /** Values at the start of the year, before spending, in euros of the start. */
  cash: number;
  bonds: number;
  equity: number;
  /** Net salary paid and its taxes, in euros of the start. */
  salary: number;
  tax: number;
  /** Gross withdrawal over the capital. */
  rate: number;
  /** Years of gross covered by buckets 1 and 2. */
  covered: number;
  /** The salary was below its real value (not fully raised with inflation). */
  frozen: boolean;
  /** Bucket 3 was sold in a drawdown deeper than the limit (the floor forced it). */
  soldLow: boolean;
  /** The salary was cut in euros to stay within the cap on the capital left. */
  cut: boolean;
}

export interface Withdrawal {
  years: WithdrawalYear[];
  /** First year in which the capital no longer paid the salary, or null. */
  depleted: number | null;
  minCovered: number;
  soldLow: number;
  frozen: number;
  /** Years with the salary cut by the cap. */
  cut: number;
  /** Lowest real yearly salary. */
  minSalary: number;
  /** Capital in euros of the start after `y` years (the last one when beyond). */
  wealthAt(y: number): number;
  meanTax: number;
}

/** Sizes of buckets 1 and 2 in years of gross; `fixed` replaces the buckets by a portfolio with the
 *  same parts at the goal, rebalanced every year (the baseline the buckets are compared with). */
export interface Sizes {
  cash?: number;
  bonds?: number;
  fixed?: boolean;
}

/** Moves value between buckets until each holds `share` of the total, oldest lots first (transfers).
 *  Returns what left bucket 3. */
function rebalance(qs: readonly [Lot[], Lot[], Lot[]], share: readonly [number, number, number]): number {
  const total = qs.reduce((s, q) => s + worth(q), 0);
  const over = qs.map((q, i) => worth(q) - share[i]! * total);
  const moved: Lot[] = [];
  let out3 = 0;
  qs.forEach((q, i) => {
    if (over[i]! > TOL) {
      const pieces = take(q, over[i]!);
      if (i === 2) out3 = worth(pieces);
      moved.push(...pieces);
    }
  });
  qs.forEach((q, i) => {
    if (over[i]! < -TOL) put(q, take(moved, -over[i]!), (i + 1) as 1 | 2 | 3);
  });
  return out3;
}

/**
 * Year by year from the goal over `path`. `lots` are the lots at the goal in today's euros; what
 * buckets 1 and 2 lack of `cash` and `bonds` years of gross comes from the oldest lots of bucket 3,
 * as a transfer would move them.
 */
export function withdrawalPhase(
  lots: readonly Lot[],
  p: Params,
  path: Path = objectivePath(p, p.horizon),
  { cash = p.cashYears, bonds = p.bondYears, fixed = false }: Sizes = {},
): Withdrawal {
  const of = (b: 1 | 2 | 3) => lots.filter((l) => l.bucket === b && l.value > TOL).map((l) => ({ ...l }));
  const [q1, q2, q3] = [of(1), of(2), of(3)];
  const g0 = grossFor(p.net, new Chain([q1, q2, q3]), p);
  // As the transfers table does it (refillAmounts): bucket 2 pays bucket 1 first, bucket 3 covers
  // what bucket 2 could not and then refills bucket 2.
  put(q1, take(q2, cash * g0 - worth(q1)), 1);
  put(q1, take(q3, cash * g0 - worth(q1)), 1);
  put(q2, take(q3, bonds * g0 - worth(q2)), 2);
  const t0 = worth(q1) + worth(q2) + worth(q3);
  const share: [number, number, number] =
    t0 > 0 ? [worth(q1) / t0, worth(q2) / t0, worth(q3) / t0] : [0, 0, 1];

  const horizon = Math.min(p.horizon, path.equity.length);
  const years: WithdrawalYear[] = [];
  const wealth: number[] = [];
  let level = 1;
  let salary = p.net;
  let index = 1;
  let peak = 1;
  let depleted: number | null = null;
  for (let y = 0; y < horizon; y++) {
    const v1 = worth(q1);
    const v2 = worth(q2);
    const v3 = worth(q3);
    const total = v1 + v2 + v3;
    wealth.push(total / level);
    const chain = new Chain([q1, q2, q3]);
    // The salary keeps its real value while that fits in the ceiling rate; when it does not, it
    // rises only as far as the ceiling allows, and it never goes down in euros.
    const target = p.net * level;
    const tx = later(p, y);
    if (y === 0) salary = target;
    else salary = Math.max(salary, Math.min(target, netFor(p.ceiling * total, chain, tx, total)));
    // The cap: never more than `maxRate` of what is left, even if the salary must fall in euros.
    let cut = false;
    if (p.maxRate > 0) {
      const most = Math.max(netFor(p.maxRate * total, chain, tx, total), 0);
      if (salary > most) {
        cut = salary > most + 0.005;
        salary = most;
      }
    }
    const gross = grossFor(salary, chain, tx, total);
    const row: WithdrawalYear = {
      year: y,
      cash: v1 / level,
      bonds: v2 / level,
      equity: v3 / level,
      salary: salary / level,
      tax: (gross - salary) / level,
      rate: total > 0 ? gross / total : Infinity,
      covered: gross > 0 ? (v1 + v2) / gross : Infinity,
      frozen: salary < target - 0.5,
      soldLow: false,
      cut,
    };
    years.push(row);
    if (total + TOL < gross) {
      depleted = y;
      break;
    }
    // Bucket 3 deep in a drawdown (by the returns so far) should not be sold.
    const deep = index / peak - 1 < -p.drawdownLimit;
    let left = gross;
    for (const q of [q1, q2, q3]) {
      const taken = worth(take(q, left));
      left -= taken;
      if (q === q3 && taken > TOL && deep) row.soldLow = true;
    }

    // A year of returns, nominal: the real return of each bucket and the year's inflation.
    const infl = path.inflation[y]!;
    const grow = (q: Lot[], r: number) => {
      for (const l of q) l.value *= (1 + r) * (1 + infl);
    };
    grow(q1, path.cash[y]!);
    grow(q2, path.bonds[y]!);
    grow(q3, path.equity[y]!);
    index *= 1 + path.equity[y]!;
    peak = Math.max(peak, index);
    level *= 1 + infl;

    // The baseline: back to the parts it had at the goal, whatever the market did.
    if (fixed) {
      if (rebalance([q1, q2, q3], share) > TOL && index / peak - 1 < -p.drawdownLimit) row.soldLow = true;
      continue;
    }
    // Refill for next year: bucket 2 from 3 while 3 is not deep in a drawdown; in one, only what
    // keeps bucket 1 full once bucket 2 is spent (the floor); then bucket 1 from 2.
    const next = gross * (1 + infl);
    const defensive = worth(q1) + worth(q2);
    const want2 = (cash + bonds) * next - defensive;
    if (want2 > TOL) {
      if (index / peak - 1 >= -p.drawdownLimit) put(q2, take(q3, want2), 2);
      else if (defensive < cash * next) {
        const moved = take(q3, cash * next - defensive);
        if (moved.length) {
          put(q2, moved, 2);
          row.soldLow = true;
        }
      }
    }
    put(q1, take(q2, cash * next - worth(q1)), 1);
  }
  if (depleted === null) wealth.push(worth(new Chain([q1, q2, q3])) / level);
  else while (wealth.length <= horizon) wealth.push(0);

  return {
    years,
    depleted,
    minCovered: Math.min(...years.map((y) => y.covered)),
    soldLow: years.filter((y) => y.soldLow).length,
    frozen: years.filter((y) => y.frozen).length,
    cut: years.filter((y) => y.cut).length,
    // A period that runs out does not pay its last salary.
    minSalary: depleted === null ? Math.min(...years.map((y) => y.salary)) : 0,
    wealthAt: (y) => wealth[Math.min(Math.max(y, 0), wealth.length - 1)] ?? 0,
    meanTax: years.length ? years.reduce((s, y) => s + y.tax, 0) / years.length : 0,
  };
}

/** What happened over every historical period. */
export interface HistoryResult {
  periods: number;
  depleted: number;
  /** Mean years per period selling bucket 3 deep in a drawdown. */
  soldLow: number;
  /** Mean years with a frozen salary per period. */
  frozen: number;
  /** Mean years per period with the salary cut by the cap. */
  cut: number;
  /** Lowest real yearly salary in any period. */
  minSalary: number;
  /** Real capital at the horizon: median and worst, with the start year of each. */
  median: number;
  medianYear: number;
  worst: number;
  worstYear: number;
  meanTax: number;
}

const middle = <T>(xs: readonly T[]) => xs[Math.floor((xs.length - 1) / 2)]!;

/** The withdrawal phase started in every year of the record. */
export function history(lots: readonly Lot[], p: Params, sizes: Sizes = {}): HistoryResult {
  const runs = historyStarts(p.history).map((year) => {
    const w = withdrawalPhase(lots, p, historicalPath(p, year, p.horizon), sizes);
    return { year, w, end: w.wealthAt(p.horizon) };
  });
  const byEnd = [...runs].sort((a, b) => a.end - b.end);
  const mean = (f: (w: Withdrawal) => number) => runs.reduce((s, r) => s + f(r.w), 0) / runs.length;
  return {
    periods: runs.length,
    depleted: runs.filter((r) => r.w.depleted !== null).length,
    soldLow: mean((w) => w.soldLow),
    frozen: mean((w) => w.frozen),
    cut: mean((w) => w.cut),
    minSalary: Math.min(...runs.map((r) => r.w.minSalary)),
    median: middle(byEnd).end,
    medianYear: middle(byEnd).year,
    worst: byEnd[0]!.end,
    worstYear: byEnd[0]!.year,
    meanTax: mean((w) => w.meanTax),
  };
}

export interface SizeComparison extends HistoryResult {
  total: number;
  cash: number;
  bonds: number;
  /** Defensive part of the capital at the goal. */
  defensive: number;
  /** The baseline without buckets: the same parts, rebalanced every year. */
  fixed?: boolean;
}

/** The historical record with `total` defensive years: the configured cash years and the rest in
 *  bonds; with `fixed`, as a portfolio rebalanced every year instead of buckets. */
function sizeRow(lots: readonly Lot[], p: Params, total: number, fixed = false): SizeComparison {
  const capital = worth(lots);
  const gross = grossFor(p.net, lots, p);
  const cash = Math.min(p.cashYears, total);
  const sizes = { cash, bonds: total - cash };
  return {
    total,
    ...sizes,
    defensive: capital > 0 ? Math.min((total * gross) / capital, 1) : 0,
    ...history(lots, p, { ...sizes, fixed }),
    ...(fixed ? { fixed } : {}),
  };
}

/** The historical record with each total of defensive years. */
export const compareSizes = (lots: readonly Lot[], p: Params, totals: readonly number[]): SizeComparison[] =>
  [...totals].sort((a, b) => a - b).map((total) => sizeRow(lots, p, total));

/** The baseline for the configured sizes: no buckets, the same parts rebalanced every year. */
export const fixedMix = (lots: readonly Lot[], p: Params): SizeComparison =>
  sizeRow(lots, p, p.cashYears + p.bondYears, true);

/** Order of preference between two sizes: negative when `a` is better. */
const prefer = (a: SizeComparison, b: SizeComparison): number =>
  a.depleted - b.depleted ||
  // A salary that falls hurts more than an inheritance that is smaller. Under 1 % apart the lowest
  // salaries are a tie: over a century of returns that is noise, not worth a tenth of the capital.
  (Math.abs(a.minSalary - b.minSalary) > 0.01 * Math.max(a.minSalary, b.minSalary)
    ? b.minSalary - a.minSalary
    : 0) ||
  (Math.abs(a.frozen - b.frozen) > 0.05 ? a.frozen - b.frozen : 0) ||
  (Math.abs(a.worst - b.worst) > 0.5 ? b.worst - a.worst : 0);

/** The size that runs out in the fewest periods; then the highest lowest salary, the fewest years
 *  with it frozen and the most real capital in the worst period: fewer defensive years sell more
 *  equity in crashes, more years give up growth. The smallest one on a tie. The baseline is not a
 *  size. */
export const recommendedSize = (rows: readonly SizeComparison[]): number | null =>
  rows
    .filter((r) => !r.fixed)
    .reduce<SizeComparison | null>((best, r) => (!best || prefer(r, best) < 0 ? r : best), null)?.total ??
  null;
