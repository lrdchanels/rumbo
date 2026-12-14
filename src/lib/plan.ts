// Contribution plan: weights per class, bands, split of the monthly contribution, ETFs bought in
// whole units, rebalancing transfers, projection and the currency rule.

import { TOL } from './movements';

/** Currency rule of a class: with a weak euro contribute to the hedged fund, with a strong one to
 *  the unhedged; at the extremes move everything from one to the other. */
export interface CurrencyRule {
  hedged: string;
  unhedged: string;
  /** Yahoo ticker of the exchange rate, e.g. 'EURUSD=X'. */
  pair: string;
  cutoff: number;
  toHedged: number;
  toUnhedged: number;
}

export type ClassKind = 'plan' | 'fixed' | 'tactical';

/** A class of the plan as the user configures it. */
export interface PlanClassConfig {
  group: string;
  name: string;
  kind: ClassKind;
  /** Percentage for plan classes, €/month for fixed ones; ignored for tactical ones. */
  target: number;
  asset: 'fund' | 'etf';
  isins: string[];
  currency: CurrencyRule | null;
}

/** A class ready for calculations: target as a fraction (€/month when fixed), tactical at 0. */
export interface PlanClass {
  group: string;
  name: string;
  isins: string[];
  fixed: boolean;
  tactical: boolean;
  etf: boolean;
  currency: CurrencyRule | null;
  target: number;
}

export interface Orders {
  /** ETF trade fee: 0.12 %... */
  etfFee: number;
  /** ...with a minimum of 1 € per order. */
  etfMinFee: number;
  /** Extra cash an ETF market order holds (orientative). */
  etfOrderMargin: number;
  /** Minimum order proposed in the plan for funds... */
  fundMinimum: number;
  /** ...and for ETFs (what does not reach it accumulates). */
  etfMinimum: number;
  /** Deviation in points (fraction) that takes a class out of band. */
  absoluteBand: number;
  /** Same, relative to the target, for small weights. */
  relativeBand: number;
}

/** Name of the row that groups open funds outside every class. */
export const OUTSIDE_PLAN = '__outside__';

/** Default order settings (MyInvestor's). */
export const ORDERS: Orders = {
  etfFee: 0.0012,
  etfMinFee: 1,
  etfOrderMargin: 50,
  fundMinimum: 10,
  etfMinimum: 300,
  absoluteBand: 0.05,
  relativeBand: 0.25,
};

/** Example currency rule. */
export const DEFAULT_CURRENCY: Omit<CurrencyRule, 'hedged' | 'unhedged'> = {
  pair: 'EURUSD=X',
  cutoff: 1.1,
  toHedged: 1.05,
  toUnhedged: 1.15,
};

/** Configuration → calculation form. */
export function planClasses(config: readonly PlanClassConfig[] | undefined): PlanClass[] {
  return (config ?? []).map((c) => {
    const fixed = c.kind === 'fixed';
    const tactical = c.kind === 'tactical';
    const target = Number(c.target) || 0;
    return {
      group: c.group || '',
      name: c.name,
      isins: c.isins ?? [],
      fixed,
      tactical,
      etf: c.asset === 'etf',
      currency: c.currency ?? null,
      target: tactical ? 0 : fixed ? target : target / 100,
    };
  });
}

export type PlanError =
  | { code: 'unnamed' }
  | { code: 'repeated'; name: string }
  | { code: 'noIsin'; name: string }
  | { code: 'badTarget'; name: string }
  | { code: 'currencyIsins'; name: string }
  | { code: 'isinTwice'; isin: string }
  | { code: 'notHundred'; sum: number };

/** Error of the plan, or null when valid. Plan classes (neither fixed nor tactical) add up to 100 %. */
export function validatePlan(config: readonly PlanClassConfig[] | undefined): PlanError | null {
  const classes = config ?? [];
  if (!classes.length) return null;
  const seen = new Set<string>();
  for (const c of classes) {
    if (!String(c.name ?? '').trim()) return { code: 'unnamed' };
    if (seen.has(c.name)) return { code: 'repeated', name: c.name };
    seen.add(c.name);
    if (!(c.isins ?? []).length) return { code: 'noIsin', name: c.name };
    if (c.kind !== 'tactical' && !(Number(c.target) >= 0)) return { code: 'badTarget', name: c.name };
    if (c.currency && !(c.currency.hedged && c.currency.unhedged))
      return { code: 'currencyIsins', name: c.name };
  }
  const isins = classes.flatMap((c) => c.isins);
  const repeated = isins.find((i, k) => isins.indexOf(i) !== k);
  if (repeated) return { code: 'isinTwice', isin: repeated };
  const plan = classes.filter((c) => c.kind === 'plan');
  if (!plan.length) return null;
  const sum = plan.reduce((s, c) => s + (Number(c.target) || 0), 0);
  if (Math.abs(sum - 100) > 1e-4) return { code: 'notHundred', sum };
  return null;
}

export interface ClassValue {
  group: string;
  name: string;
  target: number;
  etf: boolean;
  isins: string[];
  currency: CurrencyRule | null;
  value: number;
}

export interface ClassWeight extends ClassValue {
  weight: number;
  deviation: number;
  outOfBand: boolean;
  /** Euros missing (+) or over (−) to reach the target. */
  toTarget: number;
}

/** Half-width of the allowed band around a target (fractions): the stricter of the absolute and the
 *  relative band; only the absolute one when the target is 0. Same rule as `withBands`. */
export const bandWidth = (target: number, orders: Orders = ORDERS): number =>
  target > 0 ? Math.min(orders.absoluteBand, orders.relativeBand * target) : orders.absoluteBand;

/** Adds weight, deviation, whether it is out of band and what is missing (or over) to the target. */
export function withBands(classes: readonly ClassValue[], orders: Orders = ORDERS): ClassWeight[] {
  const total = classes.reduce((s, c) => s + c.value, 0);
  return classes.map((c) => {
    const weight = total ? c.value / total : 0;
    const deviation = weight - c.target;
    const relative = c.target > 0 ? Math.abs(deviation) / c.target : NaN;
    return {
      ...c,
      weight,
      deviation,
      outOfBand: Math.abs(deviation) > orders.absoluteBand || relative > orders.relativeBand,
      toTarget: c.target * total - c.value,
    };
  });
}

/**
 * Current value and weight of each plan class against its target. Fixed and tactical classes do
 * not count: weights are over the rest. Neither do the funds in `exclude` (the FIRE cash and bond
 * buckets); a class left with none of its funds goes too, and the targets of the others are scaled
 * back to 100 %. Open funds outside the plan come out as one more row (OUTSIDE_PLAN) with target 0.
 */
export function weightsByClass(
  pos: readonly { isin: string; value: number }[],
  classes: readonly PlanClass[],
  orders: Orders = ORDERS,
  exclude: ReadonlySet<string> = new Set(),
): ClassWeight[] {
  const apart = new Set([
    ...exclude,
    ...classes.filter((c) => c.fixed || c.tactical).flatMap((c) => c.isins),
  ]);
  // A class lives wholly outside when it has funds in `exclude`, none held outside it (the others
  // empty or sold) and the fund the plan would buy (the first, or either of a currency rule) is out
  // too: it leaves the plan, and the rest share its weight in proportion to their targets (else the
  // plan would keep buying it). A class still to be bought in bucket 3 stays.
  const all = classes.filter((c) => !c.fixed && !c.tactical);
  const held = new Set(pos.filter((p) => p.value > TOL).map((p) => p.isin));
  const out = (c: PlanClass) => {
    const buys = c.currency ? [c.currency.hedged, c.currency.unhedged] : c.isins.slice(0, 1);
    return (
      c.isins.some((i) => exclude.has(i)) &&
      !c.isins.some((i) => !exclude.has(i) && held.has(i)) &&
      buys.every((i) => exclude.has(i))
    );
  };
  const inPlan = all.filter((c) => !out(c));
  const kept = inPlan.reduce((s, c) => s + c.target, 0);
  const scale = inPlan.length < all.length && kept > 0 ? all.reduce((s, c) => s + c.target, 0) / kept : 1;
  const classOf = new Map(inPlan.flatMap((c) => c.isins.map((i) => [i, c.name] as const)));
  const value = new Map<string, number>();
  for (const p of pos) {
    if (apart.has(p.isin)) continue;
    const c = classOf.get(p.isin) ?? OUTSIDE_PLAN;
    value.set(c, (value.get(c) ?? 0) + p.value);
  }
  const rows: ClassValue[] = inPlan.map((c) => ({
    group: c.group,
    name: c.name,
    target: c.target * scale,
    etf: c.etf,
    isins: c.isins,
    currency: c.currency,
    value: value.get(c.name) ?? 0,
  }));
  const outside = value.get(OUTSIDE_PLAN);
  if (outside !== undefined) {
    rows.push({
      group: OUTSIDE_PLAN,
      name: OUTSIDE_PLAN,
      target: 0,
      etf: false,
      isins: [],
      currency: null,
      value: outside,
    });
  }
  return withBands(rows, orders);
}

/** What each fixed class receives each month: its euros. */
export const fixedContribution = (classes: readonly PlanClass[]) =>
  classes
    .filter((c) => c.fixed)
    .map((c) => ({ group: c.group, name: c.name, isins: c.isins, etf: c.etf, amount: c.target }));

export const optimalEtfOrder = (o: Orders = ORDERS): number => Math.ceil(o.etfMinFee / o.etfFee - 1e-9);
export const etfFee = (amount: number, o: Orders = ORDERS): number =>
  Math.max(o.etfMinFee, amount * o.etfFee);

/**
 * Splits the contribution among the classes below their target, in proportion to what they lack
 * with the enlarged portfolio; never sells. An order below its minimum (one amount or one per
 * class) is dropped (the smallest first) and the split is redone. If after dropping there is no
 * room for everything, each class reaches its target and the rest goes by target weight, so no
 * class overshoots.
 */
export function splitContribution(
  classes: readonly { value: number; target: number }[],
  contribution: number,
  minimum: number | readonly number[] = 0,
): number[] {
  const min = (i: number) => (typeof minimum === 'number' ? minimum : (minimum[i] ?? 0));
  const total = classes.reduce((s, c) => s + c.value, 0) + contribution;
  const gap = classes.map((c) => Math.max(c.target * total - c.value, 0));
  for (;;) {
    const gapSum = gap.reduce((s, x) => s + x, 0);
    const openTargets = classes.map((c, i) => (gap[i]! > 0 ? c.target : 0));
    const openSum = openTargets.reduce((s, x) => s + x, 0);
    let split: number[];
    if (gapSum >= contribution && gapSum > 0) split = gap.map((h) => (h / gapSum) * contribution);
    else if (openSum > 0)
      split = gap.map((h, i) => h + ((contribution - gapSum) * openTargets[i]!) / openSum);
    else split = gap.map(() => 0);

    let smallest = -1;
    split.forEach((r, i) => {
      if (r > 0 && r < min(i) && (smallest < 0 || r < split[smallest]!)) smallest = i;
    });
    if (smallest < 0 || split.filter((r) => r > 0).length === 1) return split;
    gap[smallest] = 0;
  }
}

/** Rounds to whole euros keeping the total (the loose euros go to the largest fractions). */
export function wholeEuros(split: readonly number[]): number[] {
  const whole = split.map((r) => Math.floor(r + TOL));
  const left = Math.round(split.reduce((s, x) => s + x, 0) - whole.reduce((s, x) => s + x, 0));
  const order = split.map((r, i) => [r - whole[i]!, i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; k < Math.max(left, 0) && k < order.length; k++) whole[order[k]![1]]! += 1;
  return whole;
}

/**
 * ETFs are bought in whole units: as many as fit in their share. What is left (the whole share if
 * not even one fits) goes to the funds in proportion to their order; without fund orders it stays
 * in cash. `units` is null for funds and for ETFs without a price (which keep their amount).
 */
export function toUnits(
  split: readonly number[],
  price: readonly number[],
  isEtf: readonly boolean[],
): { adjusted: number[]; units: (number | null)[] } {
  const etf = split.map((_, i) => isEtf[i]! && price[i]! > 0);
  const units = split.map((r, i) => (etf[i] ? Math.floor(r / price[i]! + TOL) : null));
  let adjusted = split.map((r, i) => (etf[i] ? units[i]! * price[i]! : r));
  const left = split.reduce((s, r, i) => s + r - adjusted[i]!, 0);
  const funds = adjusted.map((a, i) => (!isEtf[i] && a > 0 ? a : 0));
  const fundSum = funds.reduce((s, x) => s + x, 0);
  if (left > TOL && fundSum > 0) adjusted = adjusted.map((a, i) => a + (funds[i]! / fundSum) * left);
  return { adjusted, units };
}

export interface Transfer {
  from: string;
  to: string;
  amount: number;
}

/**
 * Transfers to rebalance: from what is out of band above target to what is below, pairing largest
 * with largest (few orders). ETFs do not allow transfers. No order below `minimum` (what a class
 * lacks under it is left to the contributions).
 */
export function transfers(classes: readonly ClassWeight[], minimum = 0): Transfer[] {
  const funds = classes.filter((c) => !c.etf);
  const floor = Math.max(minimum, TOL);
  const sort = (l: [string, number][]) => l.filter(([, v]) => v >= floor).sort((a, b) => a[1] - b[1]);
  let over = sort(funds.filter((c) => c.outOfBand && -c.toTarget > 0).map((c) => [c.name, -c.toTarget]));
  let under = sort(funds.filter((c) => c.toTarget > 0).map((c) => [c.name, c.toTarget]));
  const orders: Transfer[] = [];
  while (over.length && under.length) {
    const d = over[over.length - 1]!;
    const h = under[under.length - 1]!;
    const amount = Math.min(d[1], h[1]);
    orders.push({ from: d[0], to: h[0], amount });
    d[1] -= amount;
    h[1] -= amount;
    over = sort(over);
    under = sort(under);
  }
  return orders;
}

/** Months of contributions (split as in the plan) until nothing is out of band, without market
 *  growth. null if not reached in `cap` months. */
export function monthsToBand(
  classes: readonly ClassWeight[],
  contribution: number,
  minimum: number | readonly number[] = 0,
  cap = 120,
  orders: Orders = ORDERS,
): number | null {
  let c: readonly ClassWeight[] = classes;
  for (let months = 0; months <= cap; months++) {
    if (!c.some((x) => x.outOfBand)) return months;
    if (contribution <= 0) return null;
    const r = splitContribution(c, contribution, minimum);
    c = withBands(
      c.map((x, i) => ({ ...x, value: x.value + r[i]! })),
      orders,
    );
  }
  return null;
}

/** Value month by month (index 0 = today): each month grows at the equivalent monthly rate and
 *  then the contribution comes in. */
export function projection(start: number, monthly: number, yearlyReturn: number, months: number): number[] {
  const r = (1 + yearlyReturn) ** (1 / 12) - 1;
  const v = [start];
  for (let m = 0; m < months; m++) v.push(v[v.length - 1]! * (1 + r) + monthly);
  return v;
}

/** ISIN that receives the contribution of a class with a currency rule, given the exchange rate. */
export const isinForCurrency = (rule: CurrencyRule, rate: number): string =>
  rate < rule.cutoff ? rule.hedged : rule.unhedged;

/** { from, to } when everything should move from one fund to the other; null between thresholds. */
export function currencyTransfer(rule: CurrencyRule, rate: number): { from: string; to: string } | null {
  if (rate <= rule.toHedged) return { from: rule.unhedged, to: rule.hedged };
  if (rate >= rule.toUnhedged) return { from: rule.hedged, to: rule.unhedged };
  return null;
}
