import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import {
  accumulate,
  bucketMoves,
  compareSizes,
  fireDefaults,
  gainFor,
  grossFor,
  type Lot,
  lotsOf,
  netFor,
  type Params,
  pace,
  paramsOf,
  requiredReturn,
  SAVINGS_BRACKETS_2026,
  savingsTax,
  sourceSplit,
  withdrawalPhase,
} from '../src/lib/fire';
import { normalise } from '../src/lib/movements';
import { OUTSIDE_PLAN, planClasses, weightsByClass } from '../src/lib/plan';
import { taxReport } from '../src/lib/tax';

const B = SAVINGS_BRACKETS_2026;
const params = (over: Partial<Parameters<typeof paramsOf>[0]> = {}): Params =>
  paramsOf({ ...fireDefaults(), net: 1500, rate: 2, contribution: 1500, ret: 10, ...over });

describe('FIRE: tax of withdrawals', () => {
  it('applies the savings scale by brackets', () => {
    expect(savingsTax(-100, B)).toBe(0);
    expect(savingsTax(6000, B)).toBeCloseTo(1140);
    expect(savingsTax(10000, B)).toBeCloseTo(1140 + 840);
    expect(savingsTax(400000, B)).toBeCloseTo(1140 + 9240 + 34500 + 27000 + 30000);
  });

  it('solves the gross that pays a net salary with half of it being gain', () => {
    // 18 000 € net, every lot doubled (50 % of what is sold is gain).
    const lots: Lot[] = [{ day: 0, cost: 500_000, value: 1_000_000 }];
    const gross = grossFor(18_000, lots, B);
    expect(netFor(gross, lots, B)).toBeCloseTo(18_000, 2);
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
      () => true,
    );
    expect(lots.map((l) => l.cost)).toEqual([1000, 1000]);
    expect(lots[0]!.day).toBe(day('2015-01-10'));
    // 1500 € out of the old lot: half of its value, half of its cost.
    expect(gainFor(lots, 1500)).toBeCloseTo(1000);
  });
});

describe('FIRE: accumulation', () => {
  const lots: Lot[] = [{ day: 0, cost: 100_000, value: 150_000 }];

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

describe('FIRE: withdrawal phase', () => {
  // A capital that pays 18 000 € net at 2 %, half of it gain.
  const lots: Lot[] = [{ day: 0, cost: 500_000, value: 1_000_000 }];
  const p = params({ ret: 7 });

  it('at 2 % the real capital grows over 60 years and nothing is frozen', () => {
    const w = withdrawalPhase(lots, p);
    expect(w.depleted).toBeNull();
    expect(w.frozen).toBe(0);
    expect(w.soldLow).toBe(0);
    expect(w.wealthAt(60)).toBeGreaterThan(1_000_000);
    expect(w.years[0]!.covered).toBeCloseTo(8, 5);
  });

  it('does not sell equity in a crash while the defensive years last', () => {
    const w = withdrawalPhase(lots, p, 'crash2008');
    expect(w.soldLow).toBe(0);
    expect(w.frozen).toBeGreaterThan(0); // the rate goes over 2 % after the fall
    expect(w.minCovered).toBeGreaterThanOrEqual(p.floorYears - 1e-6);
  });

  it('sells at the floor in a long drawdown with small buckets', () => {
    const w = withdrawalPhase(lots, p, 'lostDecade2000', { cash: 1, bonds: 3 });
    expect(w.soldLow).toBeGreaterThan(0);
    expect(w.depleted).toBeNull();
  });

  it('more defensive years: fewer sales in drawdowns, less capital at the end', () => {
    const [small, , , big] = compareSizes(lots, p, [6, 8, 10, 12], 0.25);
    expect(big!.soldLow).toBeLessThanOrEqual(small!.soldLow);
    expect(big!.wealthEnd).toBeLessThan(small!.wealthEnd);
    expect(small!.defensive).toBeCloseTo((6 * grossFor(18_000, lots, B)) / 1_000_000);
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
