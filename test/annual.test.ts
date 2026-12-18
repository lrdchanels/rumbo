import { describe, expect, it } from 'vitest';
import { annualReport, reportYears } from '../src/lib/annual';
import { day } from '../src/lib/dates';
import { SAVINGS_BRACKETS } from '../src/lib/fire';
import type { Movement } from '../src/lib/movements';
import * as S from '../src/lib/series';
import { taxReport } from '../src/lib/tax';

// Fund A goes from 10 to 20 over 2025–2026; B stays at 50. Buys in both years and a sale in 2026.
const d0 = day('2025-01-01');
const n = day('2026-06-30') - d0 + 1;
const prices: S.Prices = {
  d0,
  n,
  cols: new Map([
    ['A', Float64Array.from({ length: n }, (_, i) => 10 + (10 * i) / (n - 1))],
    ['B', new Float64Array(n).fill(50)],
  ]),
};
const op = (d: string, isin: string, units: number, amount: number): Movement => ({
  day: day(d),
  isin,
  name: `Fund ${isin}`,
  units,
  amount,
  transfer: false,
});
const mov = [
  op('2025-01-02', 'A', 100, 1000),
  op('2025-06-02', 'B', 10, 500),
  op('2026-02-02', 'A', 10, 170),
  op('2026-03-02', 'B', -4, -200),
];

function source() {
  const cal = { d0, n };
  const value = S.valueSeries(mov, prices);
  const flows = S.flowSeries(mov, cal);
  const daily = S.dailyReturns(value, flows);
  const monthly = S.monthlyReturns(daily, cal);
  return {
    mov,
    cal,
    prices,
    value,
    flows,
    daily,
    monthly,
    yearly: S.yearlyReturns(monthly),
    monthlyContributions: S.byMonth(S.contributionSeries(mov, cal), cal),
    bench: null,
    pos: [],
    profiles: new Map(),
    tax: taxReport(mov),
  };
}

describe('annualReport', () => {
  it('adds up: start + contributed + gain = end, and the gain is what the funds earned', () => {
    const s = source();
    for (const year of reportYears(s.cal)) {
      const r = annualReport(s, year, { brackets: SAVINGS_BRACKETS, monthlyTarget: 100 });
      expect(r.startValue + r.contributed + r.gain).toBeCloseTo(r.endValue, 6);
      expect(r.funds.reduce((a, f) => a + f.gain, 0)).toBeCloseTo(r.gain, 6);
    }
  });

  it('reads the year: values, months, the best fund and nothing realised on a sale at cost', () => {
    const s = source();
    const r = annualReport(s, 2025, { brackets: SAVINGS_BRACKETS, monthlyTarget: 100 });
    expect(r.startValue).toBe(0);
    expect(r.contributed).toBe(1500);
    expect(r.endValue).toBeCloseTo(s.value[day('2025-12-31') - d0]!, 6);
    expect(r.months).toHaveLength(12);
    expect(r.funds[0]!.isin).toBe('A');
    expect(r.twr).toBeGreaterThan(0);
    expect(Number.isNaN(r.benchTwr)).toBe(true);
    expect(r.pace.contributed).toBe(1500);
    expect(r.pace.expected).toBe(1200);

    const r26 = annualReport(s, 2026, { brackets: SAVINGS_BRACKETS, monthlyTarget: 100 });
    expect(r26.to).toBe(day('2026-06-30'));
    expect(Number.isNaN(r26.months[11]!)).toBe(true);
    expect(r26.realised.net).toBeCloseTo(0, 6);
    expect(r26.realised.tax).toBe(0);
  });

  it('lists the years of the calendar, the latest first', () => {
    expect(reportYears({ d0, n })).toEqual([2026, 2025]);
  });
});
