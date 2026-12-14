import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import {
  accumulate,
  bucketMoves,
  compareSizes,
  fireDefaults,
  gainFor,
  grossFor,
  HISTORY_YEARS,
  historicalPath,
  history,
  type Lot,
  lotsOf,
  netFor,
  objectivePath,
  type Params,
  pace,
  paramsOf,
  recommendedSize,
  requiredReturn,
  SAVINGS_BRACKETS,
  savingsTax,
  sourceSplit,
  type Tax,
  wealthTax,
  withdrawalPhase,
} from '../src/lib/fire';
import { HISTORY } from '../src/lib/history';
import { normalise } from '../src/lib/movements';
import { OUTSIDE_PLAN, planClasses, weightsByClass } from '../src/lib/plan';
import { taxReport } from '../src/lib/tax';

const B = SAVINGS_BRACKETS;
const T: Tax = { brackets: B, wealthExempt: 700_000, wealthRate: 0 };
const params = (over: Partial<Parameters<typeof paramsOf>[0]> = {}): Params =>
  paramsOf({ ...fireDefaults(), net: 1500, rate: 2, ceiling: 3, contribution: 1500, ret: 10, ...over });
const lot = (cost: number, value: number, bucket: Lot['bucket'] = 3, day = 0): Lot => ({
  day,
  cost,
  value,
  bucket,
});

describe('FIRE: tax of withdrawals', () => {
  it('applies the savings scale by brackets', () => {
    expect(savingsTax(-100, B)).toBe(0);
    expect(savingsTax(6000, B)).toBeCloseTo(1140);
    expect(savingsTax(10000, B)).toBeCloseTo(1140 + 840);
    expect(savingsTax(400000, B)).toBeCloseTo(1140 + 9240 + 34500 + 27000 + 30000);
  });

  it('solves the gross that pays a net salary with half of it being gain', () => {
    // 18 000 € net, every lot doubled (50 % of what is sold is gain).
    const lots = [lot(500_000, 1_000_000)];
    const gross = grossFor(18_000, lots, T);
    expect(netFor(gross, lots, T)).toBeCloseTo(18_000, 2);
    expect(gross).toBeCloseTo(19_978, 0);
    expect(gross / 0.02).toBeCloseTo(998_900, -2);
  });

  it('takes the oldest lots first, with the cost a transfer carries', () => {
    const m = normalise(
      (
        [
          ['2015-01-10', 'A', 10, 1000, false],
          ['2020-03-02', 'A', -10, -3000, true],
          ['2020-03-05', 'M', 3000, 3000, true], // money market: inherits 1000 € of cost from 2015
          ['2021-01-10', 'M', 1000, 1000, false],
        ] as [string, string, number, number, boolean][]
      ).map(([d, isin, units, amount, transfer]) => ({ day: d, isin, name: isin, units, amount, transfer })),
    );
    const lots = lotsOf(
      taxReport(m).open,
      () => 1,
      () => 3,
    );
    expect(lots.map((l) => l.cost)).toEqual([1000, 1000]);
    expect(lots[0]!.day).toBe(day('2015-01-10'));
    // 1500 € out of the old lot: half of its value, half of its cost.
    expect(gainFor(lots, 1500)).toBeCloseTo(1000);
  });

  it('wealth tax: exemption, joint limit with income tax and its 20 % minimum', () => {
    const w: Tax = { ...T, wealthRate: 0.01 };
    expect(wealthTax(600_000, 10_000, 1980, w)).toBe(0);
    // 1 % of 300 000 = 3000; the limit is 60 % of the gain minus income tax.
    expect(wealthTax(1_000_000, 100_000, 21_000, w)).toBeCloseTo(3000);
    expect(wealthTax(1_000_000, 5000, 950, w)).toBeCloseTo(3000 - 950);
    expect(wealthTax(1_000_000, 1000, 190, w)).toBeCloseTo(600);
    // Paying it takes a larger gross, so a larger goal.
    const lots = [lot(500_000, 1_000_000)];
    expect(grossFor(18_000, lots, w)).toBeGreaterThan(grossFor(18_000, lots, T) + 1000);
  });
});

describe('FIRE: accumulation', () => {
  const lots = [lot(100_000, 150_000)];

  it('reaches the goal sooner with a higher return and later without contributions', () => {
    const p = params();
    const at10 = accumulate(lots, p, 0);
    const at7 = accumulate(lots, { ...p, ret: 0.07 }, 0);
    const coast = accumulate(lots, p, 0, { contribution: 0 });
    expect(at10.fireMonth).not.toBeNull();
    expect(at7.fireMonth!).toBeGreaterThan(at10.fireMonth!);
    expect(coast.fireMonth!).toBeGreaterThan(at10.fireMonth!);
    // The goal pays the salary: around 50 times the gross, in today's euros.
    expect(at10.target).toBeGreaterThan(900_000);
    expect(at10.target).toBeLessThan(1_200_000);
    expect(at10.real[at10.fireMonth!]! + 1).toBeGreaterThan(at10.target);
  });

  it('finds the return needed for a date', () => {
    const p = params();
    const goal = accumulate(lots, p, 0).fireMonth!;
    const r = requiredReturn(lots, p, 0, goal)!;
    expect(r).toBeLessThanOrEqual(0.1 + 1e-6);
    expect(r).toBeGreaterThan(0.08);
  });

  it('measures the pace against the expected path', () => {
    const p = params({ inflation: 0 });
    const start = { day: 0, capital: 100_000, fireMonth: 200 };
    const ahead = pace(start, 365, 130_000, 18_000, 186, p);
    expect(ahead.expected).toBeGreaterThan(100_000 * 1.09);
    expect(ahead.gap).toBeCloseTo(130_000 - ahead.expected);
    expect(ahead.byContributions).toBeCloseTo(0);
    expect(ahead.monthsAhead).toBe(2);
  });

  it('a fund already in bucket 1 grows at the cash return, not the equity one', () => {
    const p = params({ contribution: 0 });
    const cash = accumulate([lot(100_000, 100_000, 1)], p, 0, { months: 12 });
    expect(cash.real[12]! * 1.02).toBeCloseTo(102_000, 0);
  });
});

describe('FIRE: buckets', () => {
  const funds = [
    { isin: 'W', value: 700, cls: 'World', etf: false },
    { isin: 'E', value: 300, cls: 'Emerging', etf: false },
    { isin: 'G', value: 100, cls: null, etf: true },
  ];

  it('takes first from what is over its plan weight', () => {
    const s = sourceSplit(
      funds,
      new Map([
        ['World', 0.8],
        ['Emerging', 0.2],
      ]),
      200,
    );
    // After: 900, World 720 (has 700), Emerging 180 (has 300), gold 0 (has 100).
    expect(s.get('W') ?? 0).toBeCloseTo(0);
    expect(s.get('E')!).toBeCloseTo((120 / 220) * 200);
    expect(s.get('G')!).toBeCloseTo((100 / 220) * 200);
  });

  it('without a plan takes in proportion, and an ETF is a sale', () => {
    const s = sourceSplit(funds, new Map(), 110);
    expect(s.get('W')!).toBeCloseTo(70);
    const moves = bucketMoves(funds, new Map(), 60, 50, { 1: [{ isin: 'M', value: 0 }], 2: [] });
    expect(moves.filter((m) => m.bucket === 1).every((m) => m.to === 'M')).toBe(true);
    expect(moves.filter((m) => m.bucket === 2).every((m) => m.to === null)).toBe(true);
    expect(moves.find((m) => m.from === 'G')!.sale).toBe(true);
    expect(moves.reduce((a, m) => a + m.amount, 0)).toBeCloseTo(110);
  });
});

describe('FIRE: the historical record', () => {
  it('has every year from 1871 with the known long-run returns', () => {
    expect(HISTORY.from).toBe(1871);
    expect(HISTORY_YEARS).toBeGreaterThanOrEqual(155);
    for (const k of ['equity', 'bonds', 'cash', 'inflation'] as const)
      expect(HISTORY[k].length).toBe(HISTORY_YEARS);
    const geo = (xs: readonly number[]) =>
      Math.exp(xs.reduce((s, x) => s + Math.log(1 + x), 0) / xs.length) - 1;
    expect(geo(HISTORY.equity)).toBeGreaterThan(0.06);
    expect(geo(HISTORY.equity)).toBeLessThan(0.075);
    expect(geo(HISTORY.bonds)).toBeGreaterThan(0.015);
    expect(geo(HISTORY.bonds)).toBeLessThan(0.03);
    // 1931 and 1974: the deepest real falls of equity.
    expect(HISTORY.equity[1931 - 1871]!).toBeLessThan(-0.3);
    expect(HISTORY.equity[1974 - 1871]!).toBeLessThan(-0.25);
  });

  it('cuts equity by the haircut and fills the future with the historical mean', () => {
    const p = params();
    const path = historicalPath(p, 2020, 30);
    expect(path.equity[0]!).toBeCloseTo(HISTORY.equity[2020 - 1871]! - 0.015);
    expect(path.equity[29]!).toBeCloseTo(path.equity[28]!);
  });
});

describe('FIRE: withdrawal phase', () => {
  // A capital that pays 18 000 € net at 2 %, half of it gain.
  const lots = [lot(500_000, 1_000_000)];
  const p = params({ ret: 7, cashYears: 2, bondYears: 6 });

  it('at 2 % with the configured returns the real capital grows and nothing is frozen', () => {
    const w = withdrawalPhase(lots, p);
    expect(w.depleted).toBeNull();
    expect(w.frozen).toBe(0);
    expect(w.soldLow).toBe(0);
    expect(w.wealthAt(60)).toBeGreaterThan(1_000_000);
    expect(w.years[0]!.covered).toBeCloseTo(8, 5);
  });

  it('only fills what buckets 1 and 2 lack', () => {
    const w = withdrawalPhase([lot(20_000, 20_000, 1), lot(480_000, 980_000)], p, objectivePath(p, 1));
    const g = w.years[0]!.salary + w.years[0]!.tax;
    expect(w.years[0]!.cash).toBeCloseTo(2 * g, 0);
    expect(w.years[0]!.cash + w.years[0]!.bonds + w.years[0]!.equity).toBeCloseTo(1_000_000, 0);
  });

  it('does not sell equity in the 1929 crash while bucket 2 lasts', () => {
    const w = withdrawalPhase(lots, p, historicalPath(p, 1929, 60));
    const firstSale = w.years.findIndex((y) => y.soldLow);
    expect(firstSale).toBeGreaterThan(2);
    expect(w.years.slice(0, firstSale).every((y) => y.covered >= 2 - 1e-6)).toBe(true);
    expect(w.depleted).toBeNull();
  });

  it('at 2 % no historical period runs out', () => {
    const h = history(lots, p);
    expect(h.periods).toBeGreaterThan(140);
    expect(h.depleted).toBe(0);
    expect(h.worst).toBeGreaterThan(1_000_000);
    expect(h.median).toBeGreaterThan(h.worst);
  });

  it('more defensive years: fewer sales in drawdowns, less capital in the median', () => {
    const rows = compareSizes(lots, p, [12, 4, 8]);
    expect(rows.map((r) => r.total)).toEqual([4, 8, 12]);
    expect(rows[2]!.soldLow).toBeLessThan(rows[0]!.soldLow);
    expect(rows[2]!.median).toBeLessThan(rows[0]!.median);
    expect(rows[0]!.cash).toBe(2);
    expect(rows[0]!.defensive).toBeCloseTo((4 * grossFor(18_000, lots, T)) / 1_000_000);
    const best = recommendedSize(rows)!;
    expect(rows.find((r) => r.total === best)!.worst).toBe(Math.max(...rows.map((r) => r.worst)));
  });
});

describe('FIRE: the plan measures bucket 3', () => {
  it('funds in buckets 1 and 2 do not count in the plan weights', () => {
    const classes = planClasses([
      { group: '', name: 'World', kind: 'plan', target: 80, asset: 'fund', isins: ['W'], currency: null },
      { group: '', name: 'EM', kind: 'plan', target: 20, asset: 'fund', isins: ['E'], currency: null },
    ]);
    const pos = [
      { isin: 'W', value: 800 },
      { isin: 'E', value: 200 },
      { isin: 'M', value: 500 }, // money market, bucket 1
    ];
    const withCash = weightsByClass(pos, classes, undefined, new Set(['M']));
    expect(withCash.map((c) => c.name)).toEqual(['World', 'EM']);
    expect(withCash[0]!.weight).toBeCloseTo(0.8);
    expect(weightsByClass(pos, classes).some((c) => c.name === OUTSIDE_PLAN)).toBe(true);
  });
});
