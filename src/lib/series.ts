// Daily series on a continuous calendar { d0, n } (days d0 .. d0 + n − 1).
// Prices are { d0, n, cols: Map<isin, Float64Array> } in EUR on that calendar.

import { type Day, monthKey, yearOf, yearOfMonth } from './dates';
import { type Movement, TOL } from './movements';

export interface Calendar {
  d0: Day;
  n: number;
}

export interface Prices extends Calendar {
  cols: Map<string, Float64Array>;
}

/** A value per month: month keys (see dates.monthKey) and their values. */
export interface Monthly {
  months: number[];
  v: number[];
}

/** A value per calendar year. */
export interface Yearly {
  years: number[];
  v: number[];
}

type Flow = Pick<Movement, 'day' | 'amount'>;

export const calendar = (from: Day, to: Day): Calendar => ({ d0: from, n: Math.max(to - from + 1, 0) });

/** Accumulated units of each ISIN on each day (anything before the calendar is carried in). */
export function dailyUnits(mov: readonly Movement[], cal: Calendar): Map<string, Float64Array> {
  const delta = new Map<string, Float64Array>();
  for (const op of mov) {
    let a = delta.get(op.isin);
    if (!a) {
      a = new Float64Array(cal.n);
      delta.set(op.isin, a);
    }
    const i = op.day - cal.d0;
    if (i >= cal.n) continue;
    a[Math.max(i, 0)]! += op.units;
  }
  for (const a of delta.values()) for (let i = 1; i < a.length; i++) a[i]! += a[i - 1]!;
  return delta;
}

/** Portfolio value day by day. */
export function valueSeries(mov: readonly Movement[], prices: Prices): Float64Array {
  const out = new Float64Array(prices.n);
  for (const [isin, units] of dailyUnits(mov, prices)) {
    const p = prices.cols.get(isin);
    if (!p) continue;
    for (let i = 0; i < out.length; i++) if (units[i]) out[i]! += units[i]! * p[i]!;
  }
  return out;
}

/** Net money in each day (0 on days without operations; outside the calendar it does not count). */
export function flowSeries(mov: readonly Flow[], cal: Calendar): Float64Array {
  const out = new Float64Array(cal.n);
  for (const op of mov) {
    const i = op.day - cal.d0;
    if (i >= 0 && i < cal.n) out[i]! += op.amount;
  }
  return out;
}

/** Money that really comes in or goes out: without transfers between funds, which take days to
 *  arrive and, across a month boundary, would inflate one month and sink the next. */
export const contributionSeries = (mov: readonly Movement[], cal: Calendar): Float64Array =>
  flowSeries(
    mov.filter((o) => !o.transfer),
    cal,
  );

export function cumulative(a: ArrayLike<number>): Float64Array {
  const out = new Float64Array(a.length);
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i]!;
    out[i] = s;
  }
  return out;
}

/** Accumulated net money contributed. */
export const contributedSeries = (mov: readonly Movement[], cal: Calendar): Float64Array =>
  cumulative(flowSeries(mov, cal));

/**
 * Accumulated gain (realised + unrealised) of each ISIN, day by day: value of the position minus
 * net money put into that fund. Adding them all gives the total gain.
 */
export function gainByFund(mov: readonly Movement[], prices: Prices): Map<string, Float64Array> {
  const units = dailyUnits(mov, prices);
  const out = new Map<string, Float64Array>();
  for (const [isin, pa] of units) {
    const p = prices.cols.get(isin);
    const flow = new Float64Array(prices.n);
    for (const op of mov) {
      if (op.isin !== isin) continue;
      const i = op.day - prices.d0;
      if (i < prices.n) flow[Math.max(i, 0)]! += op.amount;
    }
    const putIn = cumulative(flow);
    const g = new Float64Array(prices.n);
    for (let i = 0; i < g.length; i++) g[i] = (p ? pa[i]! * p[i]! : 0) - putIn[i]!;
    out.set(isin, g);
  }
  return out;
}

/**
 * Value the portfolio would have if every contribution had been made in `price`. Only real
 * contributions: internal transfers are money already inside, and replaying them would make the
 * benchmark sell and buy back at different prices.
 */
export function benchmark(mov: readonly Movement[], price: ArrayLike<number>, cal: Calendar): Float64Array {
  const flows = contributionSeries(mov, cal);
  const out = new Float64Array(cal.n);
  let units = 0;
  for (let i = 0; i < cal.n; i++) {
    units += flows[i]! / price[i]!;
    out[i] = units * price[i]!;
  }
  return out;
}

/**
 * Daily time-weighted return (TWR). The day's flow enters at that day's NAV, so it counts as
 * capital from the open: r = (Vf − Vi − F) / (Vi + F).
 */
export function dailyReturns(value: ArrayLike<number>, flows: ArrayLike<number>): Float64Array {
  const out = new Float64Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const open = i ? value[i - 1]! : 0;
    const base = open + flows[i]!;
    out[i] = base > TOL ? (value[i]! - open - flows[i]!) / base : 0;
  }
  return out;
}

/** Groups a daily series by month, with every month of the range. */
export function byMonth(series: ArrayLike<number>, cal: Calendar, f: 'sum' | 'product' = 'sum'): Monthly {
  if (!cal.n) return { months: [], v: [] };
  const k0 = monthKey(cal.d0);
  const n = monthKey(cal.d0 + cal.n - 1) - k0 + 1;
  const v: number[] = new Array(n).fill(f === 'product' ? 1 : 0);
  for (let i = 0; i < cal.n; i++) {
    const k = monthKey(cal.d0 + i) - k0;
    if (f === 'product') v[k]! *= 1 + series[i]!;
    else v[k]! += series[i]!;
  }
  return {
    months: Array.from({ length: n }, (_, i) => k0 + i),
    v: f === 'product' ? v.map((x) => x - 1) : v,
  };
}

/** Chains the daily returns within each month. */
export const monthlyReturns = (daily: ArrayLike<number>, cal: Calendar): Monthly =>
  byMonth(daily, cal, 'product');

/** Chains the monthly returns by year. */
export function yearlyReturns(monthly: Monthly): Yearly {
  const years: number[] = [];
  const v: number[] = [];
  monthly.months.forEach((k, i) => {
    const y = yearOfMonth(k);
    if (years[years.length - 1] !== y) {
      years.push(y);
      v.push(1);
    }
    v[v.length - 1]! *= 1 + monthly.v[i]!;
  });
  return { years, v: v.map((x) => x - 1) };
}

/** Base-100 index from daily returns. */
export function index(daily: ArrayLike<number>): Float64Array {
  const out = new Float64Array(daily.length);
  let x = 100;
  for (let i = 0; i < daily.length; i++) {
    x *= 1 + daily[i]!;
    out[i] = x;
  }
  return out;
}

/** Fall from the previous maximum, as a fraction (≤ 0). */
export function drawdown(idx: ArrayLike<number>): Float64Array {
  const out = new Float64Array(idx.length);
  let max = -Infinity;
  for (let i = 0; i < idx.length; i++) {
    max = Math.max(max, idx[i]!);
    out[i] = idx[i]! / max - 1;
  }
  return out;
}

export interface DrawdownStats {
  /** The worst fall (≤ 0) and the index of its day. */
  worst: number;
  worstAt: number;
  /** Index of the maximum the worst fall is measured from. */
  peakAt: number;
  /** First index after the worst fall back at a new maximum; null if it has not recovered. */
  recoveredAt: number | null;
  /** Index of the last maximum when the series ends below it; null if it ends at a maximum. */
  underSince: number | null;
}

/** The worst fall of a drawdown series, how long it took to recover and whether it is still under
 *  a maximum at the end. */
export function drawdownStats(dd: ArrayLike<number>): DrawdownStats {
  let worstAt = 0;
  for (let i = 1; i < dd.length; i++) if (dd[i]! < dd[worstAt]!) worstAt = i;
  let peakAt = worstAt;
  while (peakAt > 0 && dd[peakAt]! < 0) peakAt--;
  let recoveredAt: number | null = null;
  for (let i = worstAt + 1; i < dd.length; i++)
    if (dd[i]! >= 0) {
      recoveredAt = i;
      break;
    }
  let underSince: number | null = null;
  const last = dd.length - 1;
  if (last >= 0 && dd[last]! < 0) {
    let i = last;
    while (i > 0 && dd[i]! < 0) i--;
    underSince = i;
  }
  return { worst: dd.length ? dd[worstAt]! : 0, worstAt, peakAt, recoveredAt, underSince };
}

/** Euros the market made each month, without what was contributed or withdrawn. Adding every
 *  month gives final value minus net contributed. */
export function monthlyMarketGain(
  value: ArrayLike<number>,
  flows: ArrayLike<number>,
  cal: Calendar,
): Monthly {
  const change = new Float64Array(value.length);
  for (let i = 0; i < value.length; i++) change[i] = value[i]! - (i ? value[i - 1]! : 0) - flows[i]!;
  return byMonth(change, cal);
}

/** Change of each ISIN's NAV from the close before `from` (as `contribution` and `rebase` measure;
 *  the first data when the calendar starts later) to the last day. */
export function periodReturns(prices: Prices, from: Day, isins: Iterable<string>): Map<string, number> {
  const i0 = Math.max(from - 1 - prices.d0, 0);
  const out = new Map<string, number>();
  for (const isin of isins) {
    const p = prices.cols.get(isin);
    if (!p) continue;
    const base = i0 < prices.n ? p[i0]! : p[prices.n - 1]!;
    out.set(isin, p[prices.n - 1]! / base - 1);
  }
  return out;
}

export interface Contribution {
  startValue: number;
  contributed: number;
  byFund: Map<string, number>;
}

/**
 * What moved the portfolio value from `from` to `to` (default: the last day), with
 * startValue + contributed + Σ byFund = value on `to`.
 */
export function contribution(mov: readonly Movement[], prices: Prices, from: Day, to?: Day): Contribution {
  const gain = gainByFund(mov, prices);
  const base = from - 1 - prices.d0; // last day before `from`
  const last = to === undefined ? prices.n - 1 : Math.min(Math.max(to - prices.d0, 0), prices.n - 1);
  const flows = flowSeries(mov, prices);
  let startValue = 0;
  let contributed = 0;
  const byFund = new Map<string, number>();
  if (base >= 0) {
    const ib = Math.min(base, last);
    startValue = valueSeries(mov, prices)[ib]!;
    for (let i = ib + 1; i <= last; i++) contributed += flows[i]!;
    for (const [isin, g] of gain) byFund.set(isin, g[last]! - g[ib]!);
  } else {
    for (let i = 0; i <= last; i++) contributed += flows[i]!;
    for (const [isin, g] of gain) byFund.set(isin, g[last]!);
  }
  return { startValue, contributed, byFund };
}

/** Sum per year of a monthly series. */
export function sumByYear(monthly: Monthly): Yearly {
  const years: number[] = [];
  const v: number[] = [];
  monthly.months.forEach((k, i) => {
    const y = yearOfMonth(k);
    if (years[years.length - 1] !== y) {
      years.push(y);
      v.push(0);
    }
    v[v.length - 1]! += monthly.v[i]!;
  });
  return { years, v };
}

/** Sum of a daily series within a calendar year. */
export function sumInYear(series: ArrayLike<number>, cal: Calendar, year: number): number {
  let s = 0;
  for (let i = 0; i < cal.n; i++) if (yearOf(cal.d0 + i) === year) s += series[i]!;
  return s;
}

/** Moving average of the last `window` values, NaN with fewer than `min`. */
export function movingAverage(v: readonly number[], window: number, min: number): number[] {
  return v.map((_, i) => {
    const part = v.slice(Math.max(0, i - window + 1), i + 1);
    return part.length < min ? NaN : part.reduce((s, x) => s + x, 0) / part.length;
  });
}

/** Base-100 index from day `i0`: every value divided by the one of the day before `i0` (or `i0`
 *  itself when it is the first), so the period starts at 100. */
export function rebase(idx: Float64Array, i0: number): Float64Array {
  const ib = Math.max(i0 - 1, 0);
  const base = idx[ib]!;
  return Float64Array.from(idx.subarray(ib), (x) => (x / base) * 100);
}

export interface MonthlyTableRow {
  year: number;
  /** 12 months, NaN when the month is not in the series. */
  months: number[];
  total: number;
}

/** Monthly series → rows per year (most recent first) with the 12 months and the year total from
 *  `perYear`. */
export function monthlyTable(monthly: Monthly, perYear: Yearly): MonthlyTableRow[] {
  const rows = new Map<number, MonthlyTableRow>();
  monthly.months.forEach((k, i) => {
    const y = yearOfMonth(k);
    let row = rows.get(y);
    if (!row) {
      const yi = perYear.years.indexOf(y);
      row = { year: y, months: new Array(12).fill(NaN), total: yi >= 0 ? perYear.v[yi]! : NaN };
      rows.set(y, row);
    }
    row.months[k % 12] = monthly.v[i]!;
  });
  return [...rows.values()].sort((a, b) => b.year - a.year);
}

export interface SavingsPace {
  year: number;
  /** Contributed so far this year (net of withdrawals, without transfers). */
  contributed: number;
  /** What the monthly target adds up to by the end of this month, and over the whole year. */
  expected: number;
  target: number;
  /** Contributed in each earlier year, most recent first. */
  previous: { year: number; total: number }[];
}

/** This year's contributions against a monthly target (0 = none) and the earlier years. */
export function savingsPace(monthly: Monthly, today: Day, monthlyTarget: number): SavingsPace {
  const year = yearOf(today);
  const byYear = sumByYear(monthly);
  const total = (y: number) => byYear.v[byYear.years.indexOf(y)] ?? 0;
  const monthsSoFar = (monthKey(today) % 12) + 1;
  return {
    year,
    contributed: total(year),
    expected: monthlyTarget * monthsSoFar,
    target: monthlyTarget * 12,
    previous: byYear.years
      .filter((y) => y < year)
      .reverse()
      .map((y) => ({ year: y, total: total(y) })),
  };
}
