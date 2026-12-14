import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import {
  accumulate,
  allowanceOf,
  atGoal,
  bucketMoves,
  compareSizes,
  contributedSince,
  expectedAt,
  fireDefaults,
  fixedMix,
  gainFor,
  grossFor,
  historicalPath,
  history,
  historyStarts,
  holdingsDrawdown,
  type Lot,
  later,
  lotsOf,
  lowGainSplit,
  netFor,
  objectivePath,
  type Params,
  pace,
  paramsOf,
  planChanged,
  recommendedSize,
  refillAmounts,
  requiredReturn,
  SAVINGS_BRACKETS,
  savingsTax,
  sourceSplit,
  type Tax,
  wealthTax,
  withdrawalPhase,
} from '../src/lib/fire';
import { checkHistory, HISTORY_URL, type HistoryData, newerHistory, parseShiller } from '../src/lib/history';
import { BUNDLED_HISTORY as HISTORY } from '../src/lib/history-data';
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

  it('wealth tax: exemption and the 20 % left by the joint limit', () => {
    const w: Tax = { ...T, wealthRate: 0.01 };
    expect(wealthTax(600_000, w)).toBe(0);
    // 1 % of 300 000 = 3000, cut by 80 %.
    expect(wealthTax(1_000_000, w)).toBeCloseTo(600);
    expect(wealthTax(1_000_000, T)).toBe(0);
    // Paying it takes a larger gross, so a larger goal: 600 € more net at a marginal 10.5 %.
    const lots = [lot(500_000, 1_000_000)];
    expect(grossFor(18_000, lots, w)).toBeCloseTo((17_880 + 600) / 0.895, 2);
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
    const ahead = pace(start, 366, 130_000, 18_000, 186, p);
    expect(ahead.expected).toBeGreaterThan(100_000 * 1.09);
    expect(ahead.gap).toBeCloseTo(130_000 - ahead.expected);
    expect(ahead.byContributions).toBeCloseTo(0);
    expect(ahead.monthsAhead).toBe(2);
  });

  it('expects each bucket at its own return, and only the contributions of full months', () => {
    const p = params({ inflation: 0, ret: 10, cashReturn: 2, contribution: 1000 });
    const mixed = {
      day: 0,
      capital: 100_000,
      fireMonth: 200,
      values: [50_000, 0, 50_000] as [number, number, number],
    };
    expect(expectedAt(mixed, { ...p, contribution: 0 }, 12).expected).toBeCloseTo(
      50_000 * 1.02 + 50_000 * 1.1,
      6,
    );
    // A start saved without the buckets: everything at the equity return, as before.
    const old = { day: 0, capital: 100_000, fireMonth: 200 };
    expect(expectedAt(old, { ...p, contribution: 0 }, 12).expected).toBeCloseTo(110_000, 6);
    expect(expectedAt(old, p, 1.6).planned).toBe(1000);
    expect(expectedAt(old, p, 2).planned).toBe(2000);
    expect(expectedAt(old, p, 0.9).planned).toBe(0);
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
    // Gold is outside the plan: it leaves first. Then World (700) is under 80 % of what remains and
    // Emerging over: Emerging gives the other 100, leaving 700/200, the closest to 80/20.
    expect(s.get('W') ?? 0).toBeCloseTo(0);
    expect(s.get('E')!).toBeCloseTo(100);
    expect(s.get('G')!).toBeCloseTo(100);
  });

  it('a fund outside the plan is emptied before any class gives', () => {
    const w = new Map([
      ['A', 0.6],
      ['B', 0.4],
    ]);
    const fs = [
      { isin: 'O', value: 10, cls: null, etf: false },
      { isin: 'A', value: 60, cls: 'A', etf: false },
      { isin: 'B', value: 30, cls: 'B', etf: false },
    ];
    const s = sourceSplit(fs, w, 10);
    expect(s.get('O')!).toBeCloseTo(10);
    expect(s.get('A') ?? 0).toBeCloseTo(0);
    // Less than the outside fund holds: only it gives.
    expect(sourceSplit(fs, w, 4).get('O')!).toBeCloseTo(4);
    expect(sourceSplit(fs, w, 4).get('A') ?? 0).toBeCloseTo(0);
  });

  it('brings the classes as close to their weights as taking out allows', () => {
    const w = new Map([
      ['A', 0.4],
      ['B', 0.3],
      ['C', 0.3],
    ]);
    const fs = [
      { isin: 'A', value: 50, cls: 'A', etf: false },
      { isin: 'B', value: 40, cls: 'B', etf: false },
      { isin: 'C', value: 10, cls: 'C', etf: false },
    ];
    // 80 remain; C (10) cannot grow, so A and B share 70 at 40:30.
    const s = sourceSplit(fs, w, 20);
    expect(s.get('A')!).toBeCloseTo(10);
    expect(s.get('B')!).toBeCloseTo(10);
    expect(s.get('C') ?? 0).toBeCloseTo(0);
    // Random cases: exactly the amount leaves, no fund gives more than it has.
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let k = 0; k < 200; k++) {
      const n = 1 + Math.floor(rnd() * 5);
      const funds = Array.from({ length: n }, (_, i) => ({
        isin: `F${i}`,
        value: rnd() * 1000,
        cls: rnd() < 0.2 ? null : `K${i % 3}`,
        etf: false,
      }));
      const weights = new Map([0, 1, 2].map((i) => [`K${i}`, rnd()] as const));
      const total = funds.reduce((a, f) => a + f.value, 0);
      const amount = rnd() * total * 1.2;
      const split = sourceSplit(funds, weights, amount);
      const out = [...split.values()].reduce((a, x) => a + x, 0);
      expect(out).toBeCloseTo(Math.min(amount, total), 6);
      for (const f of funds) {
        expect(split.get(f.isin) ?? 0).toBeGreaterThanOrEqual(-1e-9);
        expect(split.get(f.isin) ?? 0).toBeLessThanOrEqual(f.value + 1e-6);
      }
    }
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

describe('FIRE: refilling the buckets', () => {
  it('fills bucket 1 from bucket 2 first, and bucket 3 replaces what bucket 2 gave', () => {
    expect(refillAmounts(30, 10, 100, false)).toEqual({
      fromBonds: 30,
      cashFromEquity: 0,
      bondsFromEquity: 40,
    });
    // Bucket 2 covers only part; empty, it is the first setup: all from bucket 3.
    expect(refillAmounts(30, 10, 20, false)).toEqual({
      fromBonds: 20,
      cashFromEquity: 10,
      bondsFromEquity: 30,
    });
    expect(refillAmounts(30, 10, 0, false)).toEqual({
      fromBonds: 0,
      cashFromEquity: 30,
      bondsFromEquity: 10,
    });
  });

  it('bucket 2 over its target pays bucket 1 from the excess before bucket 3 is touched', () => {
    // Bucket 2 holds 40 over its target: it gives 30 to bucket 1 and still is 10 over.
    expect(refillAmounts(30, -40, 100, false)).toEqual({
      fromBonds: 30,
      cashFromEquity: 0,
      bondsFromEquity: 0,
    });
    // 20 over: the excess covers 20 of the 30 and bucket 3 replaces only the other 10.
    expect(refillAmounts(30, -20, 100, false)).toEqual({
      fromBonds: 30,
      cashFromEquity: 0,
      bondsFromEquity: 10,
    });
  });

  it('in a deep drawdown bucket 3 only covers what bucket 2 cannot give bucket 1', () => {
    expect(refillAmounts(30, 10, 100, true)).toEqual({
      fromBonds: 30,
      cashFromEquity: 0,
      bondsFromEquity: 0,
    });
    expect(refillAmounts(30, 10, 20, true)).toEqual({
      fromBonds: 20,
      cashFromEquity: 10,
      bondsFromEquity: 0,
    });
  });

  it('takes bucket 2 from the fund with the smallest gain first', () => {
    const lot = (cost: number, value: number): Lot => ({ day: 0, cost, value, bucket: 2 });
    const s = lowGainSplit(
      [
        { isin: 'A', lots: [lot(80, 100)] },
        { isin: 'B', lots: [lot(50, 60)] },
        { isin: 'C', lots: [lot(100, 100)] },
      ],
      150,
    );
    expect([...s]).toEqual([
      ['C', 100],
      ['B', 50],
    ]);
  });

  it("measures the drawdown of today's holdings from their peak", () => {
    const cols = new Map([
      ['X', Float64Array.from([Number.NaN, 10, 20, 15])],
      ['Y', Float64Array.from([5, 5, 5, 5])],
    ]);
    // Values 20, 30, 25 (the first day lacks X): 25 / 30 − 1.
    expect(
      holdingsDrawdown({ n: 4, cols }, [
        { isin: 'X', units: 1 },
        { isin: 'Y', units: 2 },
      ]),
    ).toBeCloseTo(-1 / 6);
    expect(holdingsDrawdown({ n: 4, cols }, [{ isin: 'Z', units: 1 }])).toBe(0);
  });
});

describe('FIRE: the historical record', () => {
  it('has every year from 1871 with the known long-run returns', () => {
    const years = HISTORY.equity.length;
    expect(HISTORY.from).toBe(1871);
    expect(years).toBeGreaterThanOrEqual(155);
    for (const k of ['equity', 'bonds', 'cash', 'inflation'] as const) expect(HISTORY[k].length).toBe(years);
    expect(historyStarts(HISTORY).length).toBe(years);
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

  it('cuts equity by the haircut and goes on from the first year past the last one', () => {
    const p = params();
    const path = historicalPath(p, 2020, 30);
    const n = HISTORY.equity.length;
    const past = n - (2020 - 1871);
    expect(path.equity[0]!).toBeCloseTo(HISTORY.equity[2020 - 1871]! - 0.015);
    expect(path.equity[past]!).toBeCloseTo(HISTORY.equity[0]! - 0.015);
    expect(path.inflation[past + 1]!).toBe(HISTORY.inflation[1]!);
    // No flat tail: the years past the record are real ones, with their ups and downs.
    expect(new Set(path.equity.slice(past)).size).toBeGreaterThan(5);
  });
});

describe('FIRE: audit (independent checks)', () => {
  it('the pace starts again only when the plan changes', () => {
    const a = { ...fireDefaults(), net: 1500, buckets: { X: 1 as const, Y: 3 as const } };
    for (const k of [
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
      'birthYear',
    ] as const)
      expect(planChanged(a, { ...a, [k]: a[k] + 1 })).toBe(true);
    expect(planChanged(a, { ...a, taxBrackets: [{ upTo: null, rate: 20 }] })).toBe(true);
    expect(planChanged(a, { ...a, buckets: { X: 2 } })).toBe(true);
    // Showing, not planning: no restart. Bucket 3 written or not is the same.
    for (const k of [
      'cashYears',
      'bondYears',
      'drawdownLimit',
      'horizon',
      'equityHaircut',
      'ceiling',
    ] as const)
      expect(planChanged(a, { ...a, [k]: a[k] + 1 })).toBe(false);
    expect(planChanged(a, { ...a, compareYears: [3], buckets: { X: 1 } })).toBe(false);
    expect(planChanged(a, { ...a, taxBrackets: a.taxBrackets.map((b) => ({ ...b })) })).toBe(false);
  });

  it('the personal allowance is taxed at zero, and rises at 65 and 75 (art. 56.2, 57 and 63.2 LIRPF)', () => {
    // 20 000 € of gain: 1140 + 0.21 × 14 000 = 4080 on the scale, minus 19 % of 5550 = 1054.50.
    expect(savingsTax(20_000, B, 5550)).toBeCloseTo(4080 - 1054.5, 6);
    // A gain below the allowance pays nothing; a loss nothing either.
    expect(savingsTax(4000, B, 5550)).toBe(0);
    expect(savingsTax(-10, B, 5550)).toBe(0);
    // An allowance over the first bracket: 1140 + 21 % of 700.
    expect(savingsTax(20_000, B, 6700)).toBeCloseTo(4080 - (1140 + 147), 6);
    const p = paramsOf({ ...fireDefaults(), net: 1500, birthYear: 1990 }, undefined, day('2025-06-01'));
    expect(p.age).toBe(35);
    expect(allowanceOf(p)).toBe(5550);
    expect(allowanceOf(later(p, 30))).toBe(6700);
    expect(allowanceOf(later(p, 40))).toBe(8100);
    // At the goal the allowance, fixed in euros, is worth less in today's euros; the age moves on.
    const g = atGoal(p, 120);
    expect(g.age).toBe(45);
    expect(g.allowance[0]).toBeCloseTo(5550 / 1.02 ** 10, 6);
    // Unknown age: the allowance under 65 all along.
    expect(allowanceOf(later(paramsOf(fireDefaults()), 50))).toBe(5550);
  });

  it('a gross withdrawal computed by hand: 19 % on the first 6000 € of gain, 21 % after', () => {
    // Half of every euro is gain: net = g − (1140 + 0.21 (g/2 − 6000)) ⇒ g = 17 880 / 0.895.
    const g = 17_880 / 0.895;
    expect(grossFor(18_000, [lot(500_000, 1_000_000)], T)).toBeCloseTo(g, 2);
    expect(savingsTax(g / 2, B)).toBeCloseTo(g - 18_000, 2);
  });

  it('keeps every euro: without returns, inflation or tax the capital falls exactly by the salary', () => {
    const p = params({ ret: 0, inflation: 0, cashReturn: 0, bondReturn: 0, cashYears: 2, bondYears: 6 });
    const flat = { ...p, brackets: [{ upTo: null, rate: 0 }], horizon: 20 };
    const w = withdrawalPhase([lot(1_000_000, 1_000_000)], flat);
    expect(w.depleted).toBeNull();
    w.years.forEach((y, i) => {
      expect(y.salary).toBeCloseTo(18_000, 6);
      expect(y.tax).toBeCloseTo(0, 6);
      expect(y.cash).toBeCloseTo(36_000, 6);
      expect(y.bonds).toBeCloseTo(108_000, 6);
      expect(y.cash + y.bonds + y.equity).toBeCloseTo(1_000_000 - 18_000 * i, 6);
    });
    expect(w.wealthAt(20)).toBeCloseTo(1_000_000 - 18_000 * 20, 6);
    expect(w.soldLow).toBe(0);
    expect(w.frozen).toBe(0);
  });

  it('tax limits are fixed in euros: at the goal they are worth less in today’s euros', () => {
    const p = params({ inflation: 2, wealthExempt: 700_000 });
    const q = atGoal(p, 120);
    const k = 1.02 ** 10;
    expect(q.brackets[0]!.upTo).toBeCloseTo(6000 / k, 6);
    expect(q.brackets.at(-1)!.upTo).toBeNull();
    expect(q.wealthExempt).toBeCloseTo(700_000 / k, 6);
    expect(atGoal(p, 0).brackets).toEqual(p.brackets);
  });

  it('sorts a scale restored out of order', () => {
    const p = params({ taxBrackets: [...B].reverse() });
    expect(p.brackets).toEqual(B);
  });

  it('never recommends a size that runs out when another does not', () => {
    const row = (
      total: number,
      depleted: number,
      worst: number,
      minSalary = 20_000,
      frozen = 0,
      fixed = false,
    ) =>
      ({ total, depleted, worst, minSalary, frozen, fixed }) as Parameters<typeof recommendedSize>[0][number];
    expect(recommendedSize([row(4, 1, 5e6), row(6, 0, 1e6), row(8, 0, 2e6)])).toBe(8);
    expect(recommendedSize([row(4, 0, 1e6), row(6, 0, 1e6)])).toBe(4);
    expect(recommendedSize([])).toBeNull();
    // The salary first: a higher lowest salary beats more wealth at the end.
    expect(recommendedSize([row(4, 0, 3e6, 18_000), row(6, 0, 1e6, 20_000)])).toBe(6);
    // Then fewer frozen years.
    expect(recommendedSize([row(4, 0, 3e6, 20_000, 2), row(6, 0, 1e6, 20_000, 0.5)])).toBe(6);
    // Less than 1 % apart is a tie: more capital in the worst period decides.
    expect(recommendedSize([row(4, 0, 3e6, 20_000), row(6, 0, 1e6, 20_150)])).toBe(4);
    expect(recommendedSize([row(4, 0, 3e6, 20_000), row(6, 0, 1e6, 20_250)])).toBe(6);
    // The baseline is never recommended.
    expect(recommendedSize([row(4, 1, 1e6), row(6, 0, 9e6, 30_000, 0, true)])).toBe(4);
  });
});

describe('FIRE: closed forms and random cases', () => {
  // Deterministic random numbers (mulberry32), so a failure can be replayed.
  const rand = (() => {
    let a = 20_260_101;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
  })();

  it('the gross always leaves the net, whatever the lots, scale and wealth tax', () => {
    for (let n = 0; n < 500; n++) {
      const lots = Array.from({ length: 1 + Math.floor(rand() * 5) }, (_, i) => {
        const value = 1000 + rand() * 400_000;
        return lot(value * (0.3 + rand() * 1.4), value, ((i % 3) + 1) as 1 | 2 | 3, i);
      });
      const brackets: Tax['brackets'][number][] = [];
      let upTo = 0;
      for (let i = Math.floor(rand() * 4); i > 0; i--) {
        upTo += 1000 + rand() * 50_000;
        brackets.push({ upTo, rate: rand() * 60 });
      }
      brackets.push({ upTo: null, rate: rand() * 99 });
      const t: Tax = { brackets, wealthExempt: rand() * 800_000, wealthRate: rand() * 0.035 };
      const net = rand() * 60_000;
      const g = grossFor(net, lots, t);
      expect(netFor(g, lots, t)).toBeGreaterThanOrEqual(net - 1e-6);
      expect(netFor(g, lots, t)).toBeLessThan(net + Math.max(1e-6 * g, 1e-6));
      expect(grossFor(net * 1.1 + 1, lots, t)).toBeGreaterThan(g);
    }
  });

  it('withdrawal matches the annuity formula with a constant return and no tax', () => {
    const r = 0.04;
    const p = {
      ...params({ ret: 4, cashReturn: 4, bondReturn: 4, inflation: 0, ceiling: 50, horizon: 30 }),
      brackets: [{ upTo: null, rate: 0 }],
    };
    const w = withdrawalPhase([lot(1_000_000, 1_000_000)], p);
    for (const n of [1, 10, 30]) {
      const k = (1 + r) ** n;
      expect(w.wealthAt(n)).toBeCloseTo(1_000_000 * k - (18_000 * (1 + r) * (k - 1)) / r, 4);
    }
  });

  it('accumulation matches the future value of a monthly annuity', () => {
    const p = params({ net: 0, ret: 6, inflation: 0, contribution: 500 });
    const a = accumulate([lot(50_000, 50_000)], p, 0, { months: 120 });
    const g = 1.06 ** (1 / 12);
    expect(a.real[120]!).toBeCloseTo(50_000 * g ** 120 + (500 * (g ** 120 - 1)) / (g - 1), 4);
  });

  it('the pace expects exactly what the projection projects', () => {
    const p = params({ net: 0, ret: 8, cashReturn: 2, bondReturn: 3, inflation: 2.5, contribution: 700 });
    const lots = [lot(20_000, 20_000, 1), lot(30_000, 30_000, 2), lot(60_000, 90_000, 3)];
    const start = {
      day: 0,
      capital: 140_000,
      fireMonth: null,
      values: [20_000, 30_000, 90_000] as [number, number, number],
    };
    const months = 18;
    const a = accumulate(lots, p, 0, { months });
    expect(expectedAt(start, p, months).expected).toBeCloseTo(a.real[months]! * 1.025 ** (months / 12), 4);
  });

  it('a period that runs out has a minimum salary of 0', () => {
    const w = withdrawalPhase([lot(100_000, 100_000)], params({ maxRate: 0 }));
    expect(w.depleted).not.toBeNull();
    expect(w.minSalary).toBe(0);
  });

  it('a drawdown limit of 0 refills at every new high', () => {
    const w = withdrawalPhase(
      [lot(1_000_000, 1_000_000)],
      params({ drawdownLimit: 0, cashYears: 2, bondYears: 6 }),
    );
    // Kept near 8 years (the tax of next year's gross moves it a little); before, it never refilled.
    expect(w.years.every((y) => y.covered > 7.5)).toBe(true);
  });

  it('counts money from or to funds outside FIRE, not transfers between its funds', () => {
    const inFire = (i: string) => i !== 'OUT';
    const mov = [
      { day: 5, isin: 'A', amount: 1000 }, // a buy
      { day: 6, isin: 'A', amount: -400 }, // a transfer between FIRE funds
      { day: 6, isin: 'B', amount: 400 },
      { day: 7, isin: 'OUT', amount: -2000 }, // from outside into FIRE
      { day: 7, isin: 'B', amount: 2000 },
      { day: 1, isin: 'A', amount: 9999 }, // before the start
    ];
    expect(contributedSince(mov, 2, inFire)).toBe(3000);
  });
});

describe('FIRE: the record download', () => {
  const csv = readFileSync('test/fixtures/shiller.csv', 'utf8');
  type Mutable = { from: number } & Record<'equity' | 'bonds' | 'cash' | 'inflation', number[]>;
  const copy = (h: HistoryData): Mutable => ({
    from: h.from,
    equity: [...h.equity],
    bonds: [...h.bonds],
    cash: [...h.cash],
    inflation: [...h.inflation],
  });
  const longer = (h: HistoryData): Mutable => {
    const n = copy(h);
    n.equity.push(0.05);
    n.bonds.push(0.02);
    n.cash.push(0.01);
    n.inflation.push(0.02);
    return n;
  };

  it('the bundled data is exactly what the parser makes of the CSV', () => {
    expect(parseShiller(csv)).toEqual(HISTORY);
  });

  it('accepts a newer record and rejects anything doubtful', () => {
    expect(checkHistory(longer(HISTORY), HISTORY)).toBeNull();
    expect(newerHistory(HISTORY, longer(HISTORY)).equity.length).toBe(HISTORY.equity.length + 1);
    const bad = (f: (h: Mutable) => void) => {
      const h = longer(HISTORY);
      f(h);
      return checkHistory(h, HISTORY);
    };
    expect(bad((h) => (h.from = 1872))).toBe('start');
    expect(bad((h) => h.cash.pop())).toBe('shape');
    expect(checkHistory(HISTORY, longer(HISTORY))).toBe('short');
    expect(bad((h) => (h.equity[3] = Number.NaN))).toBe('values');
    expect(bad((h) => (h.equity[3] = 2))).toBe('values');
    expect(bad((h) => (h.inflation[50]! += 0.05))).toBe('changed');
    expect(bad((h) => (h.equity = h.equity.map((x) => x - 0.03)))).toBe('changed');
    // The last years may be revised, but not the long-run means.
    const n = HISTORY.equity.length;
    expect(bad((h) => (h.equity[n - 1]! += 0.05))).toBeNull();
    expect(newerHistory(HISTORY, null)).toBe(HISTORY);
    const broken = longer(HISTORY);
    broken.bonds[10] = Number.POSITIVE_INFINITY;
    expect(newerHistory(HISTORY, broken)).toBe(HISTORY);
    expect(newerHistory(HISTORY, HISTORY)).toBe(HISTORY);
  });

  it('skips blank or stray lines', () => {
    const lines = csv.trim().split('\n');
    const messy = [...lines.slice(0, 500), '', ',,,', ...lines.slice(500)].join('\r\n');
    expect(parseShiller(messy)).toEqual(HISTORY);
  });

  it('rejects what is not the Shiller table', () => {
    expect(() => parseShiller('a,b\n1,2')).toThrow();
  });

  it('the app and Rust download the same fixed URL', () => {
    const rs = readFileSync('src-tauri/src/history.rs', 'utf8');
    expect(rs.match(/HISTORY_URL: &str =\s*"([^"]+)"/)?.[1]).toBe(HISTORY_URL);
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
    const best = rows.find((r) => r.total === recommendedSize(rows))!;
    expect(best.depleted).toBe(Math.min(...rows.map((r) => r.depleted)));
    expect(best.minSalary).toBeGreaterThanOrEqual(Math.max(...rows.map((r) => r.minSalary)) - 12);
  });

  it('compares the buckets with the same parts rebalanced every year', () => {
    const base = fixedMix(lots, p);
    expect(base.fixed).toBe(true);
    expect(base.total).toBe(p.cashYears + p.bondYears);
    expect(base.periods).toBe(history(lots, p).periods);
    // With the configured returns both start with the same parts and keep paying the salary.
    const w = withdrawalPhase(lots, p, objectivePath(p, 30), { fixed: true });
    expect(w.depleted).toBeNull();
    const b = withdrawalPhase(lots, p, objectivePath(p, 30));
    const parts = (y: (typeof w.years)[number]) => (y.cash + y.bonds) / (y.cash + y.bonds + y.equity);
    expect(parts(w.years[0]!)).toBeCloseTo(parts(b.years[0]!), 6);
    // Rebalancing keeps the defensive part where it was at the goal.
    expect(parts(w.years[20]!)).toBeCloseTo(parts(w.years[1]!), 2);
  });

  it('a rebalanced portfolio buys equity while it falls and sells it in the rebound', () => {
    const w = withdrawalPhase(lots, p, historicalPath(p, 1929, 10), { fixed: true });
    // 1929–1931: equity falls, rebalancing buys it.
    expect(w.years.slice(0, 3).every((y) => !y.soldLow)).toBe(true);
    // 1932 onwards: bonds won with deflation, so rebalancing sells equity still far below its peak.
    expect(w.soldLow).toBeGreaterThan(0);
  });
});

describe('FIRE: the engine against published results', () => {
  it('a 50/50 portfolio over 30 years, no tax: safe rate near 4 %, the 1966 retiree the worst', () => {
    // Bengen (1994) found 4.15 % with intermediate bonds since 1926; the Shiller record since 1871
    // with 10-year bonds gives somewhat less (Early Retirement Now, SWR series: about 3.6–3.8 %).
    const C = 1_000_000;
    const lots = [lot(C, C)];
    const last = HISTORY.from + HISTORY.equity.length - 30;
    const failing = (rate: number) => {
      const p = {
        ...paramsOf({
          ...fireDefaults(),
          net: (rate * C) / 12,
          rate: rate * 100,
          ceiling: 100,
          maxRate: 0,
          equityHaircut: 0,
          allowance: 0,
          taxBrackets: [{ upTo: null, rate: 0 }],
        }),
        horizon: 30,
      };
      const out: number[] = [];
      for (let y = HISTORY.from; y <= last; y++)
        if (
          withdrawalPhase(lots, p, historicalPath(p, y, 30), { cash: 0, bonds: 0.5 / rate, fixed: true })
            .depleted !== null
        )
          out.push(y);
      return out;
    };
    let lo = 0.02;
    let hi = 0.08;
    for (let i = 0; i < 25; i++) {
      const mid = (lo + hi) / 2;
      if (failing(mid).length) hi = mid;
      else lo = mid;
    }
    expect(lo).toBeGreaterThan(0.035);
    expect(lo).toBeLessThan(0.042);
    expect(failing(hi)).toEqual([1966]);
  });
});

describe('FIRE: an early retirement over 60 years', () => {
  it('75/25 rebalanced, no tax: the safe rate is near the published 3.25–3.5 %', () => {
    // Early Retirement Now, SWR series part 1: about 3.3 % for 75/25 over 60 years to a zero final
    // value on Shiller's record. Every start year, the record read as a circle past its end.
    const C = 1_000_000;
    const fails = (rate: number) => {
      const p = {
        ...paramsOf({
          ...fireDefaults(),
          net: (rate * C) / 12,
          rate: rate * 100,
          ceiling: 100,
          maxRate: 0,
          equityHaircut: 0,
          allowance: 0,
          taxBrackets: [{ upTo: null, rate: 0 }],
        }),
        horizon: 60,
      };
      return historyStarts(HISTORY).some(
        (y) =>
          withdrawalPhase([lot(C, C)], p, historicalPath(p, y, 60), {
            cash: 0,
            bonds: 0.25 / rate,
            fixed: true,
          }).depleted !== null,
      );
    };
    let lo = 0.02;
    let hi = 0.06;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (fails(mid)) hi = mid;
      else lo = mid;
    }
    expect(lo).toBeGreaterThan(0.031);
    expect(lo).toBeLessThan(0.036);
  });
});

describe('FIRE: the withdrawal cap', () => {
  const C = 1_000_000;
  const lots = [lot(C / 2, C)];
  // A rate far too high, so that without the cap many periods run out.
  const at = (maxRate: number) => ({ ...params({ net: 4000, rate: 5, ceiling: 5, maxRate }), horizon: 60 });

  it('without the cap a rate too high runs out; with it no period of the record does', () => {
    expect(history(lots, at(0)).depleted).toBeGreaterThan(10);
    const h = history(lots, at(6));
    expect(h.depleted).toBe(0);
    expect(h.minSalary).toBeGreaterThan(0);
    expect(h.cut).toBeGreaterThan(0);
  });

  it('never takes more than the cap of what is left, and only cuts the salary when it must', () => {
    const p = at(6);
    for (const year of [1906, 1929, 1966, 2000]) {
      const w = withdrawalPhase(lots, p, historicalPath(p, year, 60));
      expect(w.depleted).toBeNull();
      for (const y of w.years) {
        expect(y.rate).toBeLessThanOrEqual(0.06 + 1e-9);
        expect(y.salary).toBeGreaterThan(0);
        // A cut salary is below its real value too.
        if (y.cut) expect(y.frozen).toBe(true);
      }
      // The cut only happens where the salary did not fit: the first year pays it in full.
      expect(w.years[0]!.cut).toBe(false);
    }
  });

  it('a generous cap changes nothing where the salary already fits', () => {
    const p = { ...params({ maxRate: 0 }), horizon: 30 };
    const a = withdrawalPhase(lots, p, objectivePath(p, 30));
    const b = withdrawalPhase(lots, { ...p, maxRate: 0.045 }, objectivePath(p, 30));
    expect(b.cut).toBe(0);
    expect(b.wealthAt(30)).toBeCloseTo(a.wealthAt(30), 6);
  });

  it('the cap is never below the ceiling', () => {
    expect(paramsOf({ ...fireDefaults(), rate: 3, ceiling: 4, maxRate: 3.5 }).maxRate).toBeCloseTo(0.04);
    expect(paramsOf({ ...fireDefaults(), maxRate: 0 }).maxRate).toBe(0);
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

  it('a class wholly in bucket 2 leaves the plan and the others share its weight', () => {
    const classes = planClasses([
      { group: '', name: 'World', kind: 'plan', target: 60, asset: 'fund', isins: ['W'], currency: null },
      { group: '', name: 'EM', kind: 'plan', target: 20, asset: 'fund', isins: ['E'], currency: null },
      { group: '', name: 'Bonds', kind: 'plan', target: 20, asset: 'fund', isins: ['B'], currency: null },
    ]);
    const pos = [
      { isin: 'W', value: 750 },
      { isin: 'E', value: 250 },
      { isin: 'B', value: 400 },
    ];
    const rows = weightsByClass(pos, classes, undefined, new Set(['B']));
    expect(rows.map((c) => c.name)).toEqual(['World', 'EM']);
    expect(rows[0]!.target).toBeCloseTo(0.75);
    expect(rows[1]!.target).toBeCloseTo(0.25);
    expect(rows.every((c) => !c.outOfBand && Math.abs(c.toTarget) < 1e-9)).toBe(true);
    // A class with only some of its funds out keeps its target.
    const half = weightsByClass(
      [...pos, { isin: 'B2', value: 100 }],
      planClasses([
        {
          group: '',
          name: 'World',
          kind: 'plan',
          target: 80,
          asset: 'fund',
          isins: ['W', 'E'],
          currency: null,
        },
        {
          group: '',
          name: 'Bonds',
          kind: 'plan',
          target: 20,
          asset: 'fund',
          isins: ['B', 'B2'],
          currency: null,
        },
      ]),
      undefined,
      new Set(['B']),
    );
    expect(half.map((c) => c.target)).toEqual([0.8, 0.2]);
    // A fund of the class that was sold (no position) does not keep it in the plan.
    const sold = weightsByClass(
      pos,
      planClasses([
        {
          group: '',
          name: 'World',
          kind: 'plan',
          target: 80,
          asset: 'fund',
          isins: ['W', 'E'],
          currency: null,
        },
        {
          group: '',
          name: 'Bonds',
          kind: 'plan',
          target: 20,
          asset: 'fund',
          isins: ['B', 'OLD'],
          currency: null,
        },
      ]),
      undefined,
      new Set(['B']),
    );
    expect(sold.map((c) => [c.name, c.target])).toEqual([['World', 1]]);
    // A fund of the class still to be bought in bucket 3 keeps it: the plan goes on buying that one.
    const toBuy = weightsByClass(
      pos,
      planClasses([
        {
          group: '',
          name: 'World',
          kind: 'plan',
          target: 80,
          asset: 'fund',
          isins: ['W', 'E'],
          currency: null,
        },
        {
          group: '',
          name: 'Bonds',
          kind: 'plan',
          target: 20,
          asset: 'fund',
          isins: ['NEW', 'B'],
          currency: null,
        },
      ]),
      undefined,
      new Set(['B']),
    );
    expect(toBuy.map((c) => [c.name, c.target, c.value])).toEqual([
      ['World', 0.8, 1000],
      ['Bonds', 0.2, 0],
    ]);
  });
});
