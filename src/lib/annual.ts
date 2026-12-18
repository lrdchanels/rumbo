// The year in figures, for the PDF summary: value at the start and the end, what was contributed and
// earned, the return against the benchmark, the worst fall, month by month, the best and worst funds,
// realised gains with an orientative tax, the savings pace, and (today) the cost and the sectors.

import { type Day, day, monthKey, yearOfMonth } from './dates';
import { type Bracket, savingsTax } from './fire';
import { type Movement, names } from './movements';
import {
  type FundProfile,
  type PortfolioCost,
  portfolioCost,
  type SectorExposure,
  sectorExposure,
} from './profiles';
import {
  type Calendar,
  contribution,
  drawdown,
  index,
  type Monthly,
  type Prices,
  type SavingsPace,
  savingsPace,
  type Yearly,
} from './series';
import { type TaxReport, yearSummary } from './tax';

/** What the report reads from the model (src/model.ts satisfies it). */
export interface AnnualSource {
  mov: Movement[];
  cal: Calendar;
  prices: Prices;
  value: Float64Array;
  flows: Float64Array;
  daily: Float64Array;
  monthly: Monthly;
  yearly: Yearly;
  monthlyContributions: Monthly;
  bench: { monthly: Monthly; yearly: Yearly } | null;
  pos: { isin: string; value: number }[];
  profiles: Map<string, FundProfile>;
  tax: TaxReport;
}

export interface AnnualReport {
  year: number;
  /** First day the figures cover: 1 January, or the first day of the portfolio. */
  from: Day;
  /** Last day the figures reach: 31 December, or the last price of the current year. */
  to: Day;
  startValue: number;
  endValue: number;
  /** Net of withdrawals; transfers cancel out. */
  contributed: number;
  /** endValue − startValue − contributed. */
  gain: number;
  /** Time-weighted return of the year and the benchmark's (NaN when unknown). */
  twr: number;
  benchTwr: number;
  /** Worst fall within the year, from the year's own maximum (≤ 0). */
  maxDrawdown: number;
  /** Return of each month, January first; NaN for months without data. */
  months: number[];
  benchMonths: number[];
  /** Euros each fund earned in the year, best first. */
  funds: { isin: string; name: string; gain: number }[];
  realised: { gains: number; losses: number; net: number; tax: number };
  pace: SavingsPace;
  /** Today's cost and sectors (only meaningful for the current year). */
  cost: PortfolioCost;
  sectors: SectorExposure;
}

/** Years with any day in the calendar, most recent first. */
export function reportYears(cal: Calendar): number[] {
  const first = yearOfMonth(monthKey(cal.d0));
  const last = yearOfMonth(monthKey(cal.d0 + cal.n - 1));
  return Array.from({ length: last - first + 1 }, (_, i) => last - i);
}

const ofYear = (monthly: Monthly, year: number): number[] =>
  Array.from({ length: 12 }, (_, m) => {
    const i = monthly.months.indexOf(year * 12 + m);
    return i < 0 ? NaN : monthly.v[i]!;
  });

const yearValue = (y: Yearly | undefined, year: number): number => {
  const i = y ? y.years.indexOf(year) : -1;
  return i < 0 ? NaN : y!.v[i]!;
};

export function annualReport(
  s: AnnualSource,
  year: number,
  { brackets, monthlyTarget }: { brackets: readonly Bracket[]; monthlyTarget: number },
): AnnualReport {
  const lastDay = s.cal.d0 + s.cal.n - 1;
  const from = Math.max(day(`${year}-01-01`), s.cal.d0);
  const to = Math.min(day(`${year}-12-31`), lastDay);
  const i0 = from - s.cal.d0;
  const i1 = to - s.cal.d0;
  const moved = contribution(s.mov, s.prices, from, to);
  const endValue = s.value[i1] ?? 0;
  const dd = drawdown(index(s.daily.subarray(i0, i1 + 1)));
  const nm = names(s.mov);
  const funds = [...moved.byFund]
    .filter(([, g]) => Math.abs(g) >= 0.005)
    .map(([isin, gain]) => ({ isin, name: nm.get(isin) ?? isin, gain }))
    .sort((a, b) => b.gain - a.gain);
  const realised = yearSummary(s.tax, year);
  return {
    year,
    from,
    to,
    startValue: moved.startValue,
    endValue,
    contributed: moved.contributed,
    gain: endValue - moved.startValue - moved.contributed,
    twr: yearValue(s.yearly, year),
    benchTwr: yearValue(s.bench?.yearly, year),
    maxDrawdown: dd.reduce((m, x) => Math.min(m, x), 0),
    months: ofYear(s.monthly, year),
    benchMonths: s.bench ? ofYear(s.bench.monthly, year) : Array(12).fill(NaN),
    funds,
    realised: {
      gains: realised.gains,
      losses: realised.losses,
      net: realised.net,
      tax: savingsTax(Math.max(realised.net, 0), brackets),
    },
    pace: savingsPace(s.monthlyContributions, to, monthlyTarget),
    cost: portfolioCost(s.pos, s.profiles),
    sectors: sectorExposure(s.pos, s.profiles),
  };
}
