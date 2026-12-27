// Calculation layer tests, ported from test_cartera.py of the original Python version.
import { describe, expect, it } from 'vitest';
import { addMonths, day, iso, parseDate } from '../src/lib/dates';
import { closedFunds, dailyAverageCost, fifoLots, positions } from '../src/lib/fifo';
import {
  addImported,
  combine,
  parseNumber,
  StatementError,
  type StatementRow,
  statement,
  toMovements,
  tradePrices,
  unreadable,
} from '../src/lib/import';
import { irr } from '../src/lib/irr';
import { type Movement, normalise } from '../src/lib/movements';
import {
  bandWidth,
  type CurrencyRule,
  currencyTransfer,
  DEFAULT_CURRENCY,
  etfFee,
  fixedContribution,
  isinForCurrency,
  monthsToBand,
  OUTSIDE_PLAN,
  optimalEtfOrder,
  type PlanClass,
  type PlanClassConfig,
  planClasses,
  projection,
  splitContribution,
  splitWithdrawal,
  toUnits,
  transfers,
  validatePlan,
  weightsByClass,
  wholeEuros,
  withBands,
} from '../src/lib/plan';
import {
  benchmark,
  contributedSeries,
  contribution,
  contributionSeries,
  dailyReturns,
  drawdown,
  flowSeries,
  gainByFund,
  index,
  monthlyMarketGain,
  monthlyReturns,
  type Prices,
  periodReturns,
  valueSeries,
} from '../src/lib/series';

const near = (a: number | undefined | null, b: number, d = 6) => expect(a).toBeCloseTo(b, d);
type Row = [string, string, string, number, number, boolean?];
const mov = (rows: Row[]): Movement[] =>
  normalise(
    rows.map(([day, isin, name, units, amount, transfer = false]) => ({
      day,
      isin,
      name,
      units,
      amount,
      transfer,
    })),
  );
/** Prices on a calendar: a fixed value or a list per ISIN. */
function prices(from: string, to: string, perIsin: Record<string, number | number[]>): Prices {
  const d0 = day(from);
  const n = day(to) - d0 + 1;
  const cols = new Map(
    Object.entries(perIsin).map(([k, v]) => [
      k,
      Float64Array.from({ length: n }, (_, i) => (Array.isArray(v) ? v[i]! : v)),
    ]),
  );
  return { d0, n, cols };
}
const idx = (p: Prices, date: string) => day(date) - p.d0;
const sum = (a: Iterable<number>) => [...a].reduce((s, x) => s + x, 0);
const lastOf = (a: Float64Array) => a[a.length - 1]!;

describe('FIFO', () => {
  it('a partial sale consumes the oldest lot', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-02-01', 'A', 'Fondo A', 10, 200],
      ['2025-03-01', 'A', 'Fondo A', -15, -450],
    ]);
    const { open, closed } = fifoLots(m);
    near(sum(closed.map((c) => c.cost)), 10 * 10 + 5 * 20);
    near(sum(closed.map((c) => c.proceeds)), 450);
    expect(open).toHaveLength(1);
    near(open[0]!.units, 5);
    near(open[0]!.cost, 100);
  });

  it('a sale without purchase has a NaN cost', () => {
    const { open, closed } = fifoLots(mov([['2025-01-01', 'A', 'Fondo A', -5, -50]]));
    expect(open).toHaveLength(0);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.cost).toBeNaN();
  });

  it('unrealised + realised equals value − contributed', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-01', 'B', 'Fondo B', 4, 400],
      ['2025-02-01', 'A', 'Fondo A', -4, -60],
      ['2025-03-01', 'B', 'Fondo B', -4, -380],
    ]);
    const p = prices('2025-01-01', '2025-03-31', { A: 12, B: 95 });
    const pos = positions(m, p);
    const cl = closedFunds(m);
    const value = lastOf(valueSeries(m, p));
    const contributed = sum(m.map((o) => o.amount));
    near(sum(pos.map((x) => x.gain)) + sum(cl.map((x) => x.realised)), value - contributed);
    expect(pos.map((x) => x.isin)).toEqual(['A']);
    expect(cl.find((x) => x.isin === 'A')!.open).toBe(true);
    expect(cl.find((x) => x.isin === 'B')!.open).toBe(false);
  });

  it('same day: the buy goes before the sale even if the statement lists them the other way', () => {
    const m = mov([
      ['2025-01-02', 'A', 'Fondo A', -3, -1283.4],
      ['2025-01-02', 'A', 'Fondo A', 3, 1289.1],
    ]);
    const { open, closed } = fifoLots(m);
    expect(open).toHaveLength(0);
    near(sum(closed.map((c) => c.cost)), 1289.1);
    near(sum(closedFunds(m).map((c) => c.realised)), -5.7);
  });

  it('positions without cost do not give an infinite return', () => {
    const m = mov([['2025-01-01', 'A', 'Fondo A', 10, 0]]);
    const pos = positions(m, prices('2025-01-01', '2025-01-05', { A: 12 }));
    expect(pos[0]!.ret).toBeNull();
  });

  it('with everything sold there are no positions and the plan still splits', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-02-01', 'A', 'Fondo A', -10, -120],
    ]);
    const pos = positions(m, prices('2025-01-01', '2025-03-01', { A: 12 }));
    expect(pos).toHaveLength(0);
    near(sum(splitContribution(weightsByClass(pos, target()), 100)), 100);
  });

  it('daily average price follows FIFO', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-03', 'A', 'Fondo A', 10, 200],
      ['2025-01-05', 'A', 'Fondo A', -10, -250],
      ['2025-01-07', 'A', 'Fondo A', -10, -260],
    ]);
    const cal = { d0: day('2024-12-31'), n: 9 };
    const avg = dailyAverageCost(m, 'A', cal);
    const at = (f: string) => avg[day(f) - cal.d0]!;
    expect(at('2024-12-31')).toBeNaN();
    near(at('2025-01-02'), 10);
    near(at('2025-01-04'), 15);
    near(at('2025-01-06'), 20);
    expect(at('2025-01-08')).toBeNaN();
  });

  it('average price with a buy and a sale on the same day', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-02', 'A', 'Fondo A', -10, -120],
      ['2025-01-02', 'A', 'Fondo A', 10, 300],
    ]);
    const cal = { d0: day('2025-01-01'), n: 3 };
    const avg = dailyAverageCost(m, 'A', cal);
    near(avg[1], 30);
    near(avg[2], 30);
  });
});

describe('Series', () => {
  it('TWR does not attribute return to a contribution', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 100, 1000],
      ['2025-01-31', 'A', 'Fondo A', 1800, 18000],
    ]);
    const p = prices('2025-01-01', '2025-02-28', { A: 10 });
    const daily = dailyReturns(valueSeries(m, p), flowSeries(m, p));
    expect(Math.max(...daily.map(Math.abs))).toBeCloseTo(0, 12);
    expect(Math.max(...monthlyReturns(daily, p).v.map(Math.abs))).toBeCloseTo(0, 12);
  });

  it('TWR captures the NAV rise', () => {
    const m = mov([['2025-01-01', 'A', 'Fondo A', 100, 1000]]);
    const p = prices('2025-01-01', '2025-01-03', { A: [10, 11, 11] });
    const daily = dailyReturns(valueSeries(m, p), flowSeries(m, p));
    near(daily[0], 0);
    near(daily[1], 0.1);
    near(lastOf(index(daily)), 110);
  });

  it('drawdown', () => {
    const dd = drawdown(Float64Array.from([100, 110, 99, 105, 120, 90]));
    near(Math.min(...dd), 90 / 120 - 1);
    near(dd[1], 0);
  });

  it('the benchmark at a constant price replicates what was contributed', () => {
    const m = mov([
      ['2025-01-02', 'A', 'Fondo A', 1, 100],
      ['2025-01-05', 'A', 'Fondo A', 1, 50],
      ['2025-01-08', 'A', 'Fondo A', -1, -30],
    ]);
    const cal = { d0: day('2025-01-01'), n: 10 };
    const bench = benchmark(m, new Float64Array(10).fill(25), cal);
    const contributed = contributedSeries(m, cal);
    bench.forEach((v, i) => {
      near(v, contributed[i]!);
    });
  });

  it('the benchmark does not replay internal transfers', () => {
    // The transfer leaves on day 3 and arrives on day 6 with the price changing in between: the
    // benchmark must not sell and buy back.
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-03', 'A', 'Fondo A', -10, -100, true],
      ['2025-01-06', 'B', 'Fondo B', 5, 100, true],
    ]);
    const cal = { d0: day('2025-01-01'), n: 8 };
    const price = Float64Array.from([10, 10, 10, 12, 12, 12, 12, 12]);
    near(lastOf(benchmark(m, price, cal)), 120);
  });

  it('IRR of a single contribution', () => {
    const r = irr(mov([['2024-01-01', 'A', 'Fondo A', 1, 1000]]), 1100, day('2025-01-01'));
    expect(r).toBeCloseTo(1.1 ** (365 / 366) - 1, 5);
  });

  it('gain per fund adds up to the total gain and closed funds stay flat', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-01', 'B', 'Fondo B', 4, 400],
      ['2025-01-03', 'A', 'Fondo A', -4, -60],
      ['2025-01-05', 'B', 'Fondo B', -4, -380],
    ]);
    const p = prices('2025-01-01', '2025-01-10', { A: [10, 11, 12, 12, 13, 13, 14, 14, 15, 15], B: 95 });
    const g = gainByFund(m, p);
    const value = valueSeries(m, p);
    const contributed = contributedSeries(m, p);
    for (let i = 0; i < p.n; i++) near(g.get('A')![i]! + g.get('B')![i]!, value[i]! - contributed[i]!);
    near(lastOf(g.get('B')!), -20);
    expect(new Set([...g.get('B')!.slice(4)].map((x) => x.toFixed(9))).size).toBe(1);
  });

  it('monthly market gain adds up to the total and ignores contributions', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 100, 1000],
      ['2025-02-10', 'A', 'Fondo A', 50, 500],
    ]);
    const flat = prices('2025-01-01', '2025-03-31', { A: 10 });
    const g0 = monthlyMarketGain(valueSeries(m, flat), flowSeries(m, flat), flat);
    expect(Math.max(...g0.v.map(Math.abs))).toBeCloseTo(0, 9);

    const p = prices('2025-01-01', '2025-03-31', { A: 10 });
    for (let i = idx(p, '2025-03-01'); i < p.n; i++) p.cols.get('A')![i] = 12;
    const value = valueSeries(m, p);
    const monthly = monthlyMarketGain(value, flowSeries(m, p), p);
    near(sum(monthly.v), lastOf(value) - 1500);
    near(monthly.v[2], 150 * 2);
  });

  it('return of a period', () => {
    const p = prices('2025-01-01', '2025-01-10', { A: [10, 10, 10, 10, 10, 11, 11, 11, 11, 11], B: 20 });
    const r = periodReturns(p, day('2025-01-03'), ['A', 'B']);
    near(r.get('A'), 0.1);
    near(r.get('B'), 0);
    near(periodReturns(p, day('2024-01-01'), ['A']).get('A'), 0.1);
    // The move of the first day of the period counts, as in the waterfall under the map.
    near(periodReturns(p, day('2025-01-06'), ['A']).get('A'), 0.1);
    near(periodReturns(p, day('2025-01-07'), ['A']).get('A'), 0);
  });

  it('the contribution adds up to the final value even when a fund is closed', () => {
    const m = mov([
      ['2025-01-01', 'A', 'Fondo A', 10, 100],
      ['2025-01-01', 'B', 'Fondo B', 5, 100],
      ['2025-01-04', 'A', 'Fondo A', 5, 60],
      ['2025-01-06', 'B', 'Fondo B', -5, -125],
    ]);
    const p = prices('2025-01-01', '2025-01-10', {
      A: [10, 11, 12, 12, 13, 13, 14, 14, 15, 15],
      B: [20, 21, 22, 23, 24, 25, 25, 25, 25, 25],
    });
    const { startValue, contributed, byFund } = contribution(m, p, day('2025-01-03'));
    near(startValue + contributed + sum(byFund.values()), lastOf(valueSeries(m, p)));
    near(contributed, 60 - 125);
    near(byFund.get('B'), 125 - 5 * 21);
  });

  it('marked transfers do not count as contributions', () => {
    const ext: StatementRow[] = [
      {
        day: '31/01/2025',
        type: 'SUSCRIPCION',
        isin: 'A',
        name: 'Fondo A',
        units: 10,
        price: 10,
        amount: 100,
      },
      {
        day: '31/01/2025',
        type: 'REEMB.POR TRASPASO I',
        isin: 'A',
        name: 'Fondo A',
        units: 5,
        price: 10,
        amount: 50,
      },
      {
        day: '03/02/2025',
        type: 'SUSCR.POR TRASPASO I',
        isin: 'B',
        name: 'Fondo B',
        units: 2,
        price: 25,
        amount: 50,
      },
    ];
    const m = toMovements(ext);
    expect(m.map((o) => o.transfer)).toEqual([false, true, true]);
    const cal = { d0: day('2025-01-01'), n: 59 };
    const part = (s: Float64Array, from: number, to: number) => sum(s.slice(from, to));
    const ap = contributionSeries(m, cal);
    const fl = flowSeries(m, cal);
    expect([part(ap, 0, 31), part(ap, 31, 59)]).toEqual([100, 0]);
    expect([part(fl, 0, 31), part(fl, 31, 59)]).toEqual([50, 50]);
  });
});

// ------------------------------------------------------------------ plan

const cls = (group: string, name: string, tgt: number, isins: string[], etf = false): PlanClass => ({
  group,
  name,
  target: tgt,
  isins,
  fixed: false,
  tactical: false,
  etf,
  currency: null,
});
const target = (etfGold = false) => [
  cls('F', 'Global', 0.6, ['G1', 'G2']),
  cls('F', 'Value', 0.3, ['V']),
  cls('E', 'Oro', 0.1, ['O'], etfGold),
];
const pos = (values: Record<string, number>) =>
  Object.entries(values).map(([isin, value]) => ({ isin, value }));
const perClass = (classes: { name: string }[], values: number[]) =>
  Object.fromEntries(classes.map((c, i) => [c.name, values[i]!]));
const cfg = (
  name: string,
  kind: PlanClassConfig['kind'],
  tgt: number,
  isins: string[],
  extra: Partial<PlanClassConfig> = {},
): PlanClassConfig => ({
  group: 'F',
  name,
  kind,
  target: tgt,
  asset: 'fund',
  isins,
  currency: null,
  ...extra,
});

describe('Plan', () => {
  it('band width follows the same rule as withBands', () => {
    near(bandWidth(0.5), 0.05);
    near(bandWidth(0.1), 0.025);
    near(bandWidth(0), 0.05);
    // Weights just inside and just outside the band agree with outOfBand.
    for (const target of [0.5, 0.1, 0.04]) {
      const w = bandWidth(target);
      for (const [d, out] of [
        [0.9 * w, false],
        [1.1 * w, true],
        [-0.9 * w, false],
        [-1.1 * w, true],
      ] as const) {
        const [c] = withBands([
          { group: '', name: 'a', target, etf: false, isins: [], currency: null, value: target + d },
          {
            group: '',
            name: 'b',
            target: 1 - target,
            etf: false,
            isins: [],
            currency: null,
            value: 1 - target - d,
          },
        ]);
        expect(c!.outOfBand).toBe(out);
      }
    }
  });
  it('weights per class: adds ISINs and separates what is outside the plan', () => {
    const c = weightsByClass(pos({ G1: 300, G2: 300, V: 300, X: 100 }), target());
    const of = (k: string) => c.find((x) => x.name === k)!;
    near(of('Global').value, 600);
    expect(of('Oro').value).toBe(0);
    expect(of(OUTSIDE_PLAN).target).toBe(0);
    near(sum(c.map((x) => x.weight)), 1);
  });

  it('the split goes only to underweight classes and adds up to the contribution', () => {
    const c = weightsByClass(pos({ G1: 700, V: 200, O: 100 }), target());
    const r = perClass(c, splitContribution(c, 100));
    expect(r.Global).toBe(0);
    near(r.Global! + r.Value! + r.Oro!, 100);
    near(r.Value, (100 * 130) / 140);
  });

  it('the split drops orders below the minimum', () => {
    const c = weightsByClass(pos({ G1: 700, V: 200, O: 100 }), target());
    const r = perClass(c, splitContribution(c, 100, 10));
    expect(r.Oro).toBe(0);
    near(r.Value, 100);
  });

  it('a different minimum for ETFs', () => {
    const c = weightsByClass(pos({ G1: 700, V: 200, O: 100 }), target(true));
    const minimum = c.map((x) => (x.etf ? 834 : 10));
    let r = perClass(c, splitContribution(c, 100, minimum));
    expect(r.Oro).toBe(0);
    near(r.Value, 100);
    r = perClass(c, splitContribution(c, 100, 5));
    expect(r.Oro).toBeGreaterThan(0);
  });

  it('dropping an ETF does not overshoot any fund', () => {
    const c = weightsByClass(pos({ G1: 600, V: 250, O: 50 }), target(true));
    const r = perClass(
      c,
      splitContribution(
        c,
        300,
        c.map((x) => (x.etf ? 834 : 10)),
      ),
    );
    expect(r.Oro).toBe(0);
    near(r.Global, 120 + (70 * 0.6) / 0.9);
    near(r.Value, 110 + (70 * 0.3) / 0.9);
  });

  it('optimal ETF order', () => {
    expect(optimalEtfOrder()).toBe(834);
    expect(etfFee(100)).toBe(1);
    near(etfFee(1000), 1.2);
  });

  it('without a portfolio it follows the target', () => {
    const c = weightsByClass([], target());
    splitContribution(c, 1000).forEach((x, i) => {
      near(x, [600, 300, 100][i]!);
    });
  });

  it('fixed class: receives its euros and does not count in the weights', () => {
    const config = [
      cfg('Global', 'plan', 60, ['G1']),
      cfg('Value', 'plan', 40, ['V']),
      cfg('Coche', 'fixed', 585.5, ['C1', 'C2'], { group: 'Fijas' }),
    ];
    expect(validatePlan(config)).toBeNull();
    const obj = planClasses(config);
    expect(obj.map((o) => o.target)).toEqual([0.6, 0.4, 585.5]);
    expect(fixedContribution(obj).map((f) => [f.name, f.amount])).toEqual([['Coche', 585.5]]);
    const c = weightsByClass(pos({ G1: 600, V: 400, C2: 1000 }), obj);
    expect(c.map((x) => x.name)).toEqual(['Global', 'Value']);
    near(c[0]!.weight, 0.6);
    expect(c.some((x) => x.outOfBand)).toBe(false);
  });

  it('tactical class: does not count in the plan', () => {
    const obj = planClasses([
      cfg('Global', 'plan', 60, ['G1']),
      cfg('Value', 'plan', 40, ['V']),
      cfg('BTC', 'tactical', 0, ['B'], { group: 'ETF', asset: 'etf' }),
    ]);
    expect(fixedContribution(obj)).toHaveLength(0);
    const c = weightsByClass(pos({ G1: 600, V: 400, B: 500 }), obj);
    expect(c.map((x) => x.name)).toEqual(['Global', 'Value']);
    near(c[0]!.weight, 0.6);
    expect(transfers(c)).toHaveLength(0);
  });

  it('validates the plan', () => {
    expect(validatePlan([cfg('X', 'plan', 90, ['I1']), cfg('Y', 'fixed', 10, ['I2'])])).toEqual({
      code: 'notHundred',
      sum: 90,
    });
    expect(validatePlan([cfg('X', 'plan', 62.5, ['I1']), cfg('Y', 'plan', 37.5, ['I2', 'I3'])])).toBeNull();
    expect(validatePlan([cfg('X', 'plan', 50, ['I1']), cfg('Y', 'plan', 50, ['I1'])])).toEqual({
      code: 'isinTwice',
      isin: 'I1',
    });
  });

  it('whole euros keep the total', () => {
    const r = wholeEuros([200.4, 150.35, 130.25]);
    expect(sum(r)).toBe(481);
    expect(r).toEqual([201, 150, 130]);
  });

  it('ETFs in whole units and the rest to the funds', () => {
    const { adjusted, units } = toUnits([200, 100, 330], [NaN, NaN, 40], [false, false, true]);
    expect(units).toEqual([null, null, 8]);
    near(adjusted[2], 320);
    near(adjusted[0], 200 + (10 * 2) / 3);
    near(adjusted[1], 100 + 10 / 3);
    near(sum(adjusted), 630);
  });

  it('an ETF that does not reach one unit, and an ETF without price', () => {
    let r = toUnits([100, 30], [NaN, 40], [false, true]);
    expect(r.units[1]).toBe(0);
    near(r.adjusted[0], 130);
    near(r.adjusted[1], 0);
    r = toUnits([0, 330], [NaN, 40], [false, true]);
    near(r.adjusted[0], 0);
    near(r.adjusted[1], 320);
    r = toUnits([100, 330], [NaN, NaN], [false, true]);
    expect(r.units).toEqual([null, null]);
    expect(r.adjusted).toEqual([100, 330]);
  });

  it('projection', () => {
    expect(projection(1000, 100, 0, 3)).toEqual([1000, 1100, 1200, 1300]);
    near(projection(1000, 0, 0.06, 12).at(-1), 1060);
  });

  it('transfers: from what is over to what is under, without ETFs', () => {
    const c = weightsByClass(pos({ G1: 480, V: 500, O: 20 }), target(true));
    const t = transfers(c);
    expect(t).toHaveLength(1);
    expect([t[0]!.from, t[0]!.to]).toEqual(['Value', 'Global']);
    near(t[0]!.amount, 120);
    expect(transfers(weightsByClass(pos({ G1: 600, V: 300, O: 100 }), target()))).toHaveLength(0);
    // Nothing under the minimum order: 120 € is enough for 100, not for 150.
    expect(transfers(c, 100)).toHaveLength(1);
    expect(transfers(c, 150)).toHaveLength(0);
  });

  it('months until back in band', () => {
    expect(monthsToBand(weightsByClass(pos({ G1: 600, V: 300, O: 100 }), target()), 100)).toBe(0);
    const noGold = weightsByClass(pos({ G1: 600, V: 300 }), target());
    expect(monthsToBand(noGold, 100)).toBe(1);
    expect(monthsToBand(noGold, 0)).toBeNull();
    const over = weightsByClass(pos({ G1: 300, V: 700 }), target());
    expect(monthsToBand(over, 10)).toBe(100);
    expect(monthsToBand(over, 5)).toBeNull();
  });

  it('currency rule', () => {
    const rule: CurrencyRule = { hedged: 'H', unhedged: 'N', ...DEFAULT_CURRENCY };
    expect(isinForCurrency(rule, 1.0999)).toBe('H');
    expect(isinForCurrency(rule, 1.1)).toBe('N');
    expect(currencyTransfer(rule, 1.02)).toEqual({ from: 'N', to: 'H' });
    expect(currencyTransfer(rule, 1.05)).toEqual({ from: 'N', to: 'H' });
    expect(currencyTransfer(rule, 1.06)).toBeNull();
    expect(currencyTransfer(rule, 1.14)).toBeNull();
    expect(currencyTransfer(rule, 1.15)).toEqual({ from: 'H', to: 'N' });
  });
});

// ------------------------------------------------------------------ import

describe('Import', () => {
  it('converts the statement: signs, and pledges left out', () => {
    const ext: StatementRow[] = [
      {
        day: '2025-01-01',
        type: 'SUSCRIPCION',
        isin: 'A',
        name: 'Fondo A',
        units: 10,
        price: 10,
        amount: 100,
      },
      { day: '2025-01-02', type: 'REEMBOLSO', isin: 'A', name: 'Fondo A', units: 4, price: 12, amount: 48 },
      { day: '2025-01-03', type: 'BLOQUEO IICS', isin: 'A', name: 'Fondo A', units: 6, price: 0, amount: 0 },
      {
        day: '2025-01-04',
        type: 'SUSCR.POR TRASPASO I',
        isin: 'B',
        name: 'Fondo B',
        units: 2,
        price: 50,
        amount: 100,
      },
    ];
    const m = toMovements(ext);
    expect(m).toHaveLength(3);
    expect([m[1]!.units, m[1]!.amount]).toEqual([-4, -48]);
    expect(m[2]!.units).toBe(2);
    expect(tradePrices(ext)).toHaveLength(3);
  });

  it('counts a transfer from another broker as a contribution', () => {
    const row = { isin: 'A', name: 'Fondo A', price: 10 };
    const m = toMovements([
      { ...row, day: '2025-01-01', type: 'SUSCR.POR TRASPASO E', units: 10, amount: 100 },
      { ...row, day: '2025-01-02', type: 'REEMB.POR TRASPASO I', units: 4, amount: 40 },
    ]);
    expect(m.map((o) => [o.units, o.amount, o.transfer])).toEqual([
      [10, 100, false],
      [-4, -40, true],
    ]);
  });

  it('leaves out purchases and sales whose units or amount cannot be read', () => {
    const row = { day: '2025-01-01', isin: 'A', name: 'Fondo A', price: 10 };
    const ext: StatementRow[] = [
      { ...row, type: 'SUSCRIPCION', units: 10, amount: 100 },
      { ...row, type: 'SUSCRIPCION', units: parseNumber(''), amount: 100 },
      { ...row, type: 'REEMBOLSO', units: 1, amount: parseNumber('n/d') },
      { ...row, type: 'BLOQUEO IICS', units: 6, amount: parseNumber('') },
    ];
    const m = toMovements(ext);
    expect(m).toHaveLength(1);
    expect(m.every((o) => Number.isFinite(o.units) && Number.isFinite(o.amount))).toBe(true);
    expect(unreadable(ext)).toBe(2);
  });

  it('dates are day/month even when the first one is ambiguous', () => {
    expect(['02/11/2026', '13/01/2025', '01/02/2022'].map((f) => iso(parseDate(f)))).toEqual([
      '2026-11-02',
      '2025-01-13',
      '2022-02-01',
    ]);
    expect(iso(parseDate('2025-01-02'))).toBe('2025-01-02');
    expect(() => parseDate('ayer')).toThrow(/Unrecognised/);
    expect(() => parseDate('31/02/2025')).toThrow(/Unrecognised/);
  });

  it('overlapping statements do not duplicate but keep equal operations', () => {
    const jan = mov([
      ['2025-01-10', 'A', 'Fondo A', 10, 100],
      ['2025-01-20', 'A', 'Fondo A', 5, 50],
      ['2025-01-20', 'A', 'Fondo A', 5, 50],
    ]);
    const janFeb = mov([
      ['2025-01-20', 'A', 'Fondo A', 5, 50],
      ['2025-01-20', 'A', 'Fondo A', 5, 50],
      ['2025-02-03', 'A', 'Fondo A', -4, -44],
    ]);
    const both = combine([jan, janFeb]);
    expect(both).toHaveLength(4);
    near(sum(both.map((o) => o.units)), 16);
    expect(combine([both, jan])).toHaveLength(4);
  });

  it('adding to what is stored adds only what is new', () => {
    const old = { movements: mov([['2025-01-10', 'A', 'Fondo A', 10, 100]]), prices: [] };
    const next = {
      movements: mov([
        ['2025-01-10', 'A', 'Fondo A', 10, 100],
        ['2025-02-10', 'A', 'Fondo A', 2, 22],
      ]),
      prices: [],
    };
    const r = addImported(old, next);
    expect(r.added).toBe(1);
    expect(r.movements).toHaveLength(2);
  });

  it('reads the table with repeated columns like pandas', () => {
    const rows = [
      ['Consulta de operaciones'],
      [
        'Operación',
        'Liquidación',
        'Operación',
        'ISIN',
        'Valor',
        'Títulos/NOMINAL',
        'Precio Neto',
        'Importe neto',
      ],
      [
        '02/01/2025',
        '03/01/2025',
        'SUSCRIPCION',
        'IE00B03HD191',
        'VANGUARD GLOB STOCK EUR',
        '1.25',
        '10.40',
        '15.00',
      ],
    ];
    // Like pandas: «Operación», «Operación.1»; the third, which is the type, is missing here.
    expect(() => statement(rows)).toThrow(StatementError);
    try {
      statement(rows);
    } catch (e) {
      expect((e as StatementError).columns).toEqual(['Operación.2']);
    }
    rows[1]!.splice(1, 0, 'Operación');
    rows[2]!.splice(1, 0, 'x');
    const e = statement(rows);
    expect(e[0]).toMatchObject({ type: 'SUSCRIPCION', isin: 'IE00B03HD191', units: 1.25, amount: 15 });
  });

  it('statement numbers', () => {
    expect(parseNumber('1,234.56')).toBe(1234.56);
    expect(parseNumber('1.25')).toBe(1.25);
    expect(parseNumber('1.234,56')).toBe(1234.56);
    expect(parseNumber('15,5')).toBe(15.5);
  });
});

describe('Dates', () => {
  it('adds months', () => {
    expect(iso(addMonths(day('2025-03-31'), -1))).toBe('2025-02-28');
    expect(iso(addMonths(day('2025-01-15'), 12))).toBe('2026-01-15');
  });
});

describe('plan: a withdrawal that rebalances', () => {
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  it('takes everything from what is above target when it is enough', () => {
    const r = splitWithdrawal(
      [
        { value: 70, target: 0.5 },
        { value: 30, target: 0.5 },
      ],
      10,
    );
    expect(r[0]).toBeCloseTo(10, 9);
    expect(r[1]).toBeCloseTo(0, 9);
  });

  it('keeps the weights of a balanced portfolio and sells exactly the amount', () => {
    const c = [
      { value: 60, target: 0.6 },
      { value: 30, target: 0.3 },
      { value: 10, target: 0.1 },
    ];
    const r = splitWithdrawal(c, 20);
    expect(sum(r)).toBeCloseTo(20, 9);
    for (const [i, x] of c.entries()) expect((x.value - r[i]!) / 80).toBeCloseTo(x.target, 9);
  });

  it('leaves alone what is below target, sells what is outside the plan, never more than a class holds', () => {
    const r = splitWithdrawal(
      [
        { value: 50, target: 0.5 },
        { value: 45, target: 0.5 },
        { value: 5, target: 0 },
      ],
      8,
    );
    // Over target after the sale (92): 4 in the first class, all 5 outside; sold in that proportion.
    expect(r[1]).toBe(0);
    expect(r[2]).toBeCloseTo((5 / 9) * 8, 9);
    expect(sum(r)).toBeCloseTo(8, 9);
    expect(splitWithdrawal([{ value: 10, target: 1 }], 50)).toEqual([10]);
    for (const x of r) expect(x).toBeGreaterThanOrEqual(0);
  });
});
