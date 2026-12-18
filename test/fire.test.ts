import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import {
  accumulate,
  allowanceOf,
  atGoal,
  contributedSince,
  expectedAt,
  fireDefaults,
  gainFor,
  goalForFloor,
  grossFor,
  historicalPath,
  history,
  historyStarts,
  type Lot,
  later,
  lotsOf,
  netFor,
  objectivePath,
  type Params,
  pace,
  paramsOf,
  planChanged,
  requiredReturn,
  SAVINGS_BRACKETS,
  savingsTax,
  type Tax,
  wealthTax,
  withdrawalPhase,
  yearlySale,
} from '../src/lib/fire';
import { checkHistory, HISTORY_URL, type HistoryData, newerHistory, parseShiller } from '../src/lib/history';
import { BUNDLED_HISTORY as HISTORY } from '../src/lib/history-data';
import { normalise } from '../src/lib/movements';
import { taxReport } from '../src/lib/tax';

const B = SAVINGS_BRACKETS;
const T: Tax = { brackets: B, wealthExempt: 700_000, wealthRate: 0 };
const params = (over: Partial<Parameters<typeof paramsOf>[0]> = {}): Params =>
  paramsOf({ ...fireDefaults(), net: 1500, rate: 2, contribution: 1500, ret: 10, ...over });
const lot = (cost: number, value: number, day = 0): Lot => ({ day, cost, value });
/** Without income tax or wealth tax. */
const untaxed = (p: Params): Params => ({ ...p, brackets: [{ upTo: null, rate: 0 }], wealthRate: 0 });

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
      () => true,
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

  it('expects the capital at the return, and only the contributions of full months', () => {
    const p = params({ inflation: 0, ret: 10, contribution: 1000 });
    const start = { day: 0, capital: 100_000, fireMonth: 200 };
    expect(expectedAt(start, { ...p, contribution: 0 }, 12).expected).toBeCloseTo(110_000, 6);
    expect(expectedAt(start, p, 1.6).planned).toBe(1000);
    expect(expectedAt(start, p, 2).planned).toBe(2000);
    expect(expectedAt(start, p, 0.9).planned).toBe(0);
  });

  it('leaves out the funds outside FIRE', () => {
    const open = [
      { isin: 'A', day: 1, units: 10, cost: 100 },
      { isin: 'OUT', day: 0, units: 10, cost: 100 },
    ];
    const lots = lotsOf(
      open,
      () => 20,
      (i) => i !== 'OUT',
    );
    expect(lots).toEqual([{ day: 1, cost: 100, value: 200 }]);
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
    const a = { ...fireDefaults(), net: 1500, excluded: ['X'] };
    for (const k of [
      'net',
      'rate',
      'contribution',
      'ret',
      'inflation',
      'wealthExempt',
      'wealthRate',
      'allowance',
      'birthYear',
    ] as const)
      expect(planChanged(a, { ...a, [k]: a[k] + 1 })).toBe(true);
    expect(planChanged(a, { ...a, taxBrackets: [{ upTo: null, rate: 20 }] })).toBe(true);
    expect(planChanged(a, { ...a, excluded: ['X', 'Y'] })).toBe(true);
    expect(planChanged(a, { ...a, excluded: [] })).toBe(true);
    // Showing, not planning: no restart. The order of the excluded funds does not matter.
    for (const k of ['horizon', 'equityHaircut'] as const)
      expect(planChanged(a, { ...a, [k]: a[k] + 1 })).toBe(false);
    expect(planChanged({ ...a, excluded: ['X', 'Y'] }, { ...a, excluded: ['Y', 'X'] })).toBe(false);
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
        return lot(value * (0.3 + rand() * 1.4), value, i);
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

  it('accumulation matches the future value of a monthly annuity', () => {
    const p = params({ net: 0, ret: 6, inflation: 0, contribution: 500 });
    const a = accumulate([lot(50_000, 50_000)], p, 0, { months: 120 });
    const g = 1.06 ** (1 / 12);
    expect(a.real[120]!).toBeCloseTo(50_000 * g ** 120 + (500 * (g ** 120 - 1)) / (g - 1), 4);
  });

  it('the pace expects exactly what the projection projects', () => {
    const p = params({ net: 0, ret: 8, inflation: 2.5, contribution: 700 });
    const lots = [lot(20_000, 20_000), lot(30_000, 30_000), lot(60_000, 90_000)];
    const start = { day: 0, capital: 140_000, fireMonth: null };
    const months = 18;
    const a = accumulate(lots, p, 0, { months });
    expect(expectedAt(start, p, months).expected).toBeCloseTo(a.real[months]! * 1.025 ** (months / 12), 4);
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

  it('without tax, each salary is the rate of a capital that loses the rate and earns the return', () => {
    const p = untaxed(params({ horizon: 40 }));
    const path = historicalPath(p, 1929, 40);
    const w = withdrawalPhase(lots, p, path);
    let c = 1_000_000;
    w.years.forEach((y, i) => {
      expect(y.capital).toBeCloseTo(c, 4);
      expect(y.salary).toBeCloseTo(0.02 * c, 4);
      expect(y.tax).toBeCloseTo(0, 6);
      c *= 0.98 * (1 + path.equity[i]!);
    });
    expect(w.wealthAt(40)).toBeCloseTo(c, 4);
  });

  it('never runs out, even taking 20 % a year from 1929', () => {
    const p = params({ rate: 20, horizon: 60 });
    const w = withdrawalPhase(lots, p, historicalPath(p, 1929, 60));
    expect(w.years).toHaveLength(60);
    expect(w.years.every((y) => y.capital > 0 && y.salary > 0)).toBe(true);
    expect(w.wealthAt(60)).toBeGreaterThan(0);
  });

  it('at 2 % with the configured return the real capital and the salary grow every year', () => {
    const p = params({ ret: 7, horizon: 30 });
    const w = withdrawalPhase(lots, p, objectivePath(p, 30));
    for (let i = 1; i < w.years.length; i++) {
      expect(w.years[i]!.capital).toBeGreaterThan(w.years[i - 1]!.capital);
      expect(w.years[i]!.salary).toBeGreaterThan(w.years[i - 1]!.salary);
    }
    // The first salary is the goal's: this capital was sized for it.
    expect(w.years[0]!.salary).toBeCloseTo(netFor(20_000, lots, p), 6);
    expect(w.below).toBe(0);
  });

  it('counts the years with the salary below the goal', () => {
    const p = untaxed(params({ horizon: 5 }));
    // 18 000 € at 2 % of 900 000; returns that move the capital below and above it.
    const path = { equity: [-0.1, 0.05, 0.3, -0.05, 0], inflation: [0, 0, 0, 0, 0] };
    const w = withdrawalPhase([lot(900_000, 900_000)], p, path);
    const expected = w.years.filter((y) => y.salary < 18_000 - 0.5).length;
    expect(w.below).toBe(expected);
    expect(w.below).toBe(2);
    expect(w.minSalary).toBe(Math.min(...w.years.map((y) => y.salary)));
  });

  it('the tax of a year comes from the oldest lots', () => {
    const p = { ...params({ horizon: 4, ret: 0, inflation: 0 }), allowance: [0, 0, 0] as const };
    // 40 000 € of pure gain first, then lots without gain: 20 000 € a year leave.
    const w = withdrawalPhase([lot(0, 40_000, 0), lot(960_000, 960_000, 1)], p);
    expect(w.years[0]!.tax).toBeCloseTo(savingsTax(20_000, B), 6);
    expect(w.years[1]!.tax).toBeCloseTo(savingsTax(19_600, B), 6);
    // Once the old lot is spent, what leaves has no gain.
    expect(w.years[3]!.tax).toBeCloseTo(0, 6);
  });

  it('ranks the periods by their lowest salary', () => {
    const p = params({ horizon: 30 });
    const h = history(lots, p);
    const mins = historyStarts(HISTORY).map(
      (y) => withdrawalPhase(lots, p, historicalPath(p, y, 30)).minSalary,
    );
    const sorted = [...mins].sort((a, b) => a - b);
    expect(h.periods).toBe(mins.length);
    expect(h.minSalary).toBe(sorted[0]);
    expect(mins[h.minYear - HISTORY.from]).toBe(h.minSalary);
    expect(h.medianSalary).toBe(sorted[Math.floor((sorted.length - 1) / 2)]);
    expect(mins[h.medianYear - HISTORY.from]).toBe(h.medianSalary);
    // The worst period is the one the chart draws: its capital at the end, too.
    expect(h.worstEnd).toBe(withdrawalPhase(lots, p, historicalPath(p, h.minYear, 30)).wealthAt(30));
  });

  it('breaks ties between periods by the capital they end with', () => {
    // Over one year every period pays the same first salary: the worst is the one that ends lowest.
    const p = params({ horizon: 1 });
    const h = history(lots, p);
    const ends = historyStarts(HISTORY).map((y) =>
      withdrawalPhase(lots, p, historicalPath(p, y, 1)).wealthAt(1),
    );
    expect(h.worstEnd).toBe(Math.min(...ends));
    expect(h.minYear).toBe(HISTORY.from + ends.indexOf(h.worstEnd));
    expect(h.worstEnd).toBeLessThanOrEqual(h.medianEnd);
  });

  it('gives the share of the withdrawals taken by taxes', () => {
    const p = params({ horizon: 10, ret: 0, inflation: 0 });
    expect(withdrawalPhase(lots, untaxed(p)).taxRate).toBe(0);
    const flat = { ...p, brackets: [{ upTo: null, rate: 20 }], allowance: [0, 0, 0] as const };
    expect(withdrawalPhase([lot(0, 1_000_000)], flat).taxRate).toBeCloseTo(0.2, 9);
    expect(history([lot(0, 1_000_000)], flat).taxRate).toBeCloseTo(0.2, 9);
  });

  it('at 2 % in equities the worst period of the record still pays most of the salary', () => {
    // Our earlier runs: 100 % equity at 2 % never ran out; with a share of the capital the salary
    // follows it, and in the worst period (a long real fall) it went below the goal for a while.
    const p = params({ horizon: 60 });
    const h = history(lots, p);
    expect(h.minSalary).toBeLessThan(18_000);
    expect(h.minSalary).toBeGreaterThan(18_000 * 0.35);
    expect(h.medianSalary).toBeGreaterThan(h.minSalary);
    expect(h.medianEnd).toBeGreaterThan(1_000_000);
  });
});

describe('FIRE: this year sale and fixed expenses', () => {
  const lot = (d: number, cost: number, value: number): Lot => ({ day: d, cost, value });

  it('inside a class sells the fund with least gain first, and pays no more than the global FIFO', () => {
    // A is old and full of gain; B is recent, almost without gain.
    const lots = new Map([
      ['A', [lot(1, 20_000, 100_000)]],
      ['B', [lot(9, 95_000, 100_000)]],
    ]);
    const classes = [{ name: 'World', value: 200_000, target: 1, isins: ['A', 'B'] }];
    const s = yearlySale(classes, lots, 10_000, 200_000, T);
    expect(s.rows).toEqual([{ isin: 'B', group: 'World', amount: 10_000, gain: 500 }]);
    expect(s.gross).toBeCloseTo(10_000, 6);
    expect(s.tax).toBeCloseTo(savingsTax(500, B), 6);
    expect(s.net).toBeCloseTo(s.gross - s.tax, 6);
    // The simulation's rule would take A's old lot: 8,000 of gain.
    expect(s.taxFifo).toBeCloseTo(savingsTax(8000, B), 6);
    expect(s.tax).toBeLessThan(s.taxFifo);
  });

  it('sells first the class above its target, and the rows add up to the gross', () => {
    const lots = new Map([
      ['EQ', [lot(1, 50_000, 80_000)]],
      ['BOND', [lot(1, 20_000, 20_000)]],
    ]);
    const classes = [
      { name: 'Equity', value: 80_000, target: 0.6, isins: ['EQ'] },
      { name: 'Bonds', value: 20_000, target: 0.4, isins: ['BOND'] },
    ];
    const s = yearlySale(classes, lots, 2000, 100_000, T);
    expect(s.rows.map((r) => r.group)).toEqual(['Equity']);
    expect(s.rows.reduce((a, r) => a + r.amount, 0)).toBeCloseTo(s.gross, 6);
  });

  it('a fixed or tactical class gives its share; the plan classes split the rest', () => {
    const lots = new Map([
      ['EQ', [lot(1, 50_000, 60_000)]],
      ['BOND', [lot(1, 20_000, 20_000)]],
      ['GOLD', [lot(1, 10_000, 20_000)]],
    ]);
    const classes = [
      { name: 'Equity', value: 60_000, target: 0.5, isins: ['EQ'] },
      { name: 'Bonds', value: 20_000, target: 0.5, isins: ['BOND'] },
      { name: 'Gold', value: 20_000, target: null, isins: ['GOLD'] },
    ];
    const s = yearlySale(classes, lots, 2000, 100_000, T);
    const by = (g: string) => s.rows.filter((r) => r.group === g).reduce((a, r) => a + r.amount, 0);
    expect(by('Gold')).toBeCloseTo(400, 6);
    // Equity is above its target among the plan classes: it pays the whole 1,600.
    expect(by('Equity')).toBeCloseTo(1600, 6);
    expect(by('Bonds')).toBeCloseTo(0, 6);
    expect(s.gross).toBeCloseTo(2000, 6);
  });

  it('the goal for a fixed floor pays it in the worst period, and a higher floor needs more', () => {
    const p = { ...params({ net: 2000, contribution: 2000, ret: 7, horizon: 40 }), history: HISTORY };
    const lots = [lot(day('2020-01-01'), 50_000, 100_000)];
    const today = day('2026-01-01');
    const at = (months: number) => atGoal(p, months);
    const a = goalForFloor(lots, p, today, 1200 * 12, at)!;
    const b = goalForFloor(lots, p, today, 1600 * 12, at)!;
    expect(a.fireMonth).not.toBeNull();
    expect(history(a.lots, at(a.fireMonth!)).minSalary).toBeCloseTo(1200 * 12, -2);
    expect(b.target).toBeGreaterThan(a.target);
  });
});
