// The «model»: everything the views paint, computed once from the stored movements and the
// prices. Also loading prices (cache first, then Yahoo), the sample portfolio and display names.
// No DOM here: app.ts decides when to load and repaint.

import { t } from './i18n';
import { type Day, monthKey, today, yearOf } from './lib/dates';
import { type ClosedFund, closedFunds, type Position, positions } from './lib/fifo';
import { irr } from './lib/irr';
import { type Movement, names, normalise, openIsins } from './lib/movements';
import {
  type ClassWeight,
  type PlanClass,
  type PlanError,
  planClasses,
  validatePlan,
  weightsByClass,
} from './lib/plan';
import {
  benchmarkSeries,
  calendarOf,
  DEAD_DAYS,
  history,
  lastClose,
  type QuoteSource,
  type Resolved,
} from './lib/prices';
import { type FundProfile, loadProfiles, type ProfileSource } from './lib/profiles';
import * as S from './lib/series';
import { syntheticProfile, syntheticSeries } from './lib/synthetic';
import { type TaxReport, taxReport } from './lib/tax';
import { platform } from './platform';
import { type Config, configDefaults, store } from './store';

/* ---------- names ---------- */

/** Display name of an ISIN: the one in Settings → Funds, else the statement's. */
export function nameOf(isin: string, mov: readonly Movement[] = store.movements.value.movements): string {
  const n = store.config.value.funds.find((f) => f.isin === isin)?.name.trim();
  if (n) return n;
  for (let i = mov.length - 1; i >= 0; i--) if (mov[i]!.isin === isin) return mov[i]!.name;
  return isin;
}

function displayNames(mov: readonly Movement[]): Map<string, string> {
  const fromStatement = names(mov);
  const custom = new Map(store.config.value.funds.map((f) => [f.isin, f.name.trim()]));
  const out = new Map<string, string>();
  for (const [isin, n] of fromStatement) out.set(isin, custom.get(isin) || n);
  return out;
}

/* ---------- prices ---------- */

/** The sample portfolio's quotes come from the same made-up series, offline. */
const demoQuotes: QuoteSource = {
  async history(ticker, from) {
    const s = syntheticSeries(ticker, from, today());
    return s.d.length ? s : null;
  },
  async search() {
    return [];
  },
};
const demoProfile: ProfileSource = async (ticker) => syntheticProfile(ticker);

/** Quote source that counts requests and network failures, to tell the user when offline. */
function countingQuotes() {
  const base = store.demo ? demoQuotes : platform.quotes;
  const q = {
    requests: 0,
    errors: 0,
    lastError: null as unknown,
    async history(ticker: string, from: Day) {
      q.requests++;
      try {
        return await base.history(ticker, from);
      } catch (e) {
        q.errors++;
        q.lastError = e;
        throw e;
      }
    },
    search: (s: string) => base.search(s),
  };
  return q;
}

export interface LoadedPrices {
  prices: S.Prices;
  resolved: Resolved[];
  unquoted: string[];
  complete: boolean;
  bench: Float64Array | null;
  /** TER and sectors of the open funds priced from Yahoo. */
  profiles: Map<string, FundProfile>;
  requests: number;
  /** The network error when every request failed (no connection), else null. */
  offline: unknown;
}

/**
 * Prices of every fund and of the benchmark, together. With `cacheOnly` nothing is fetched: it
 * paints at once with what is stored.
 */
export async function loadPrices({
  force = false,
  cacheOnly = false,
  onProgress,
}: {
  force?: boolean;
  cacheOnly?: boolean;
  onProgress?: (done: number, total: number) => void;
} = {}): Promise<LoadedPrices> {
  const mov = store.movements.value.movements;
  const config = store.config.value;
  const cache = store.priceCache.value;
  const yahoo = countingQuotes();
  const now = today();
  const funds = Object.fromEntries(config.funds.map((f) => [f.isin, { ticker: f.ticker }]));
  const [r, bench] = await Promise.all([
    history(mov, {
      funds,
      manual: store.tradePrices.value.prices,
      cache,
      yahoo,
      today: now,
      force,
      cacheOnly,
      ...(onProgress ? { onProgress } : {}),
    }),
    config.benchmark.ticker
      ? benchmarkSeries(config.benchmark.ticker, calendarOf(mov, now), {
          cache,
          yahoo,
          today: now,
          force,
          cacheOnly,
        }).catch(() => null)
      : null,
  ]);
  // The browser build has no Yahoo: no profiles there (the sample portfolio has made-up ones).
  const profileSource = store.demo ? demoProfile : platform.syntheticQuotes ? null : platform.quotes.profile;
  const profiles = profileSource
    ? await loadProfiles(r.resolved, cache, profileSource, { today: now, force, cacheOnly })
    : new Map<string, FundProfile>();
  if (!cacheOnly) await store.saveCache();
  return {
    ...r,
    bench,
    profiles,
    requests: yahoo.requests,
    offline: yahoo.requests > 0 && yahoo.errors === yahoo.requests ? yahoo.lastError : null,
  };
}

/** Only the benchmark (after changing it in Settings there is no need to go over every fund). */
export async function loadBenchmark(cal: S.Calendar): Promise<Float64Array | null> {
  const { ticker } = store.config.value.benchmark;
  if (!ticker) return null;
  const b = await benchmarkSeries(ticker, cal, {
    cache: store.priceCache.value,
    yahoo: countingQuotes(),
    today: today(),
  }).catch(() => null);
  await store.saveCache();
  return b;
}

/** Last close of an exchange rate (for currency rules), or null. */
export async function exchangeRate(pair: string): Promise<number | null> {
  const yahoo: QuoteSource = store.demo
    ? { history: async () => ({ d: [today()], v: [1.0921], currency: 'USD' }), search: async () => [] }
    : platform.quotes;
  const r = await lastClose(pair, { yahoo, today: today() });
  return r ? r.value : null;
}

/* ---------- model ---------- */

export interface BenchModel {
  value: Float64Array;
  flows: Float64Array;
  daily: Float64Array;
  monthly: S.Monthly;
  yearly: S.Yearly;
  index: Float64Array;
  irr: number;
}

export interface Model {
  mov: Movement[];
  cal: S.Calendar;
  today: Day;
  prices: S.Prices;
  resolved: Resolved[];
  profiles: Map<string, FundProfile>;
  unquoted: string[];
  /** Open funds whose Yahoo line stopped publishing. */
  stale: Resolved[];
  /** ISINs with negative units (missing purchases). */
  negative: string[];
  value: Float64Array;
  flows: Float64Array;
  contributions: Float64Array;
  contributed: Float64Array;
  pos: Position[];
  closed: ClosedFund[];
  daily: Float64Array;
  monthly: S.Monthly;
  yearly: S.Yearly;
  index: Float64Array;
  drawdown: Float64Array;
  currentValue: number;
  invested: number;
  gain: number;
  unrealised: number;
  realised: number;
  irr: number;
  bench: BenchModel | null;
  dayChange: number;
  sessionDay: Day;
  contributedThisYear: number;
  pricesFrom: Day;
  pricesTo: Day;
  monthlyContributions: S.Monthly;
  currentMonth: number;
  /** Contributions of closed months (the current one, half done, would sink the averages). */
  closedMonths: number[];
  planError: PlanError | null;
  planClasses: PlanClass[];
  classes: ClassWeight[] | null;
  groupOf: Map<string, string>;
  isEtf: (isin: string) => boolean;
  open: Set<string>;
  offline: unknown;
  /** Tax report: the costliest part and only its view uses it, so it is computed on demand. */
  readonly tax: TaxReport;
}

/** Everything the views paint, from movements + prices. */
export function computeModel(r: LoadedPrices): Model {
  const config = store.config.value;
  const visible = displayNames(store.movements.value.movements);
  const mov = store.movements.value.movements.map((o) => ({ ...o, name: visible.get(o.isin) ?? o.name }));
  const prices = r.prices;
  const cal = { d0: prices.d0, n: prices.n };
  const now = cal.d0 + cal.n - 1;
  const last = cal.n - 1;

  const value = S.valueSeries(mov, prices);
  const flows = S.flowSeries(mov, cal);
  const contributions = S.contributionSeries(mov, cal);
  const contributed = S.cumulative(flows);
  const pos = positions(mov, prices);
  const closed = closedFunds(mov);
  const daily = S.dailyReturns(value, flows);
  const monthly = S.monthlyReturns(daily, cal);
  const yearly = S.yearlyReturns(monthly);
  const index = S.index(daily);
  const drawdown = S.drawdown(index);

  const currentValue = value[last] ?? 0;
  const invested = contributed[last] ?? 0;

  let bench: BenchModel | null = null;
  if (r.bench) {
    const bValue = S.benchmark(mov, r.bench, cal);
    const bDaily = S.dailyReturns(bValue, contributions);
    const bMonthly = S.monthlyReturns(bDaily, cal);
    bench = {
      value: bValue,
      flows: contributions,
      daily: bDaily,
      monthly: bMonthly,
      yearly: S.yearlyReturns(bMonthly),
      index: S.index(bDaily),
      irr: irr(
        mov.filter((o) => !o.transfer),
        bValue[last] ?? 0,
        now,
      ),
    };
  }

  // Plan: configuration errors are shown, they do not break anything.
  const planError = validatePlan(config.plan);
  const classCfg = planError ? [] : planClasses(config.plan);
  const classes = classCfg.length ? weightsByClass(pos, classCfg, config.orders) : null;
  const groupOf = new Map(classCfg.flatMap((c) => c.isins.map((i) => [i, c.group] as const)));
  const isEtf = (isin: string) => classCfg.some((c) => c.etf && c.isins.includes(isin));

  // Result of the last session that moved, without what came in or out that day.
  let dayChange = 0;
  let sessionDay = now;
  for (let i = last; i > 0; i--) {
    const d = Math.round((value[i]! - value[i - 1]! - flows[i]!) * 100) / 100;
    if (d !== 0) {
      dayChange = d;
      sessionDay = cal.d0 + i;
      break;
    }
  }

  // Date of the prices of open funds (Yahoo publishes one or two days late).
  const openDates = r.resolved.filter((x) => x.open && x.lastData !== null).map((x) => x.lastData!);
  const stale = r.resolved.filter(
    (x) => x.open && x.source === 'yahoo' && x.lastData !== null && now - x.lastData > DEAD_DAYS,
  );
  const net = new Map<string, number>();
  for (const o of mov) net.set(o.isin, (net.get(o.isin) ?? 0) + o.units);
  const negative = [...net].filter(([, p]) => p < -1e-6).map(([i]) => i);

  const monthlyContributions = S.byMonth(contributions, cal);
  const currentMonth = monthKey(now);
  let tax: TaxReport | null = null;

  return {
    mov,
    cal,
    today: now,
    prices,
    resolved: r.resolved,
    profiles: r.profiles,
    unquoted: r.unquoted,
    stale,
    negative,
    value,
    flows,
    contributions,
    contributed,
    pos,
    closed,
    daily,
    monthly,
    yearly,
    index,
    drawdown,
    currentValue,
    invested,
    gain: currentValue - invested,
    unrealised: pos.reduce((s, p) => s + p.gain, 0),
    realised: closed.reduce((s, c) => s + c.realised, 0),
    irr: irr(mov, currentValue, now),
    bench,
    dayChange,
    sessionDay,
    contributedThisYear: S.sumInYear(contributions, cal, yearOf(now)),
    pricesFrom: openDates.length ? Math.min(...openDates) : now,
    pricesTo: openDates.length ? Math.max(...openDates) : now,
    monthlyContributions,
    currentMonth,
    closedMonths: monthlyContributions.v.filter((_, i) => monthlyContributions.months[i]! < currentMonth),
    planError,
    planClasses: classCfg,
    classes,
    groupOf,
    isEtf,
    open: openIsins(mov),
    offline: r.offline,
    get tax() {
      tax ??= taxReport(mov, isEtf);
      return tax;
    },
  };
}

/* ---------- sample portfolio ---------- */

const demoFunds = () => [
  { isin: 'XX0000000011', ticker: 'DEMO-MUNDIAL', name: t('demo.fund.world') },
  { isin: 'XX0000000012', ticker: 'DEMO-EMERGENTES', name: t('demo.fund.emerging') },
  { isin: 'XX0000000013', ticker: 'DEMO-SMALL', name: t('demo.fund.small') },
  { isin: 'XX0000000014', ticker: 'DEMO-VALOR', name: t('demo.fund.value') },
  { isin: 'XX0000000015', ticker: 'DEMO-GESTION', name: t('demo.fund.managed') },
  { isin: 'XX0000000016', ticker: 'DEMO-ORO', name: t('demo.fund.gold') },
];

/** A made-up portfolio of three years, with a transfer and a partial sale. */
export function demoPortfolio(): { config: Config; movements: Movement[] } {
  const DEMO_FUNDS = demoFunds();
  const now = today();
  const d0 = now - 3 * 365;
  const series = new Map(DEMO_FUNDS.map((f) => [f.isin, syntheticSeries(f.ticker, d0 - 10, now)]));
  const priceAt = (isin: string, d: Day) => {
    const s = series.get(isin)!;
    let j = 0;
    while (j + 1 < s.d.length && s.d[j + 1]! <= d) j++;
    return s.v[j]!;
  };
  const nameOfDemo = (isin: string) => DEMO_FUNDS.find((f) => f.isin === isin)!.name.toUpperCase();
  const mov: Movement[] = [];
  const op = (d: Day, isin: string, amount: number, transfer = false) => {
    const p = priceAt(isin, d);
    const u = +(amount / p).toFixed(4);
    mov.push({ day: d, isin, name: nameOfDemo(isin), units: u, amount: +(u * p).toFixed(2), transfer });
  };
  const split: [string, number][] = [
    ['XX0000000011', 0.5],
    ['XX0000000012', 0.1],
    ['XX0000000013', 0.1],
    ['XX0000000015', 0.2],
  ];
  for (let d = d0, m = 0; d < now - 5; d += 30, m++) {
    const contribution = 600 + (m % 6 === 0 ? 1500 : 0);
    for (const [isin, w] of split) op(d, isin, contribution * w);
    if (m % 4 === 2) op(d + 1, 'XX0000000016', 300);
    if (m === 8) op(d, 'XX0000000014', 2000);
  }
  // A transfer from the value fund to the managed one, and a partial sale of gold.
  const moved = d0 + 500;
  const sold = mov.filter((o) => o.isin === 'XX0000000014').reduce((s, o) => s + o.units, 0);
  const pv = priceAt('XX0000000014', moved);
  mov.push({
    day: moved,
    isin: 'XX0000000014',
    name: nameOfDemo('XX0000000014'),
    units: -sold,
    amount: -+(sold * pv).toFixed(2),
    transfer: true,
  });
  op(moved + 3, 'XX0000000015', sold * pv, true);
  const gold = mov
    .filter((o) => o.isin === 'XX0000000016' && o.day < now - 200)
    .reduce((s, o) => s + o.units, 0);
  const pg = priceAt('XX0000000016', now - 200);
  mov.push({
    day: now - 200,
    isin: 'XX0000000016',
    name: nameOfDemo('XX0000000016'),
    units: -+(gold / 2).toFixed(4),
    amount: -+((gold / 2) * pg).toFixed(2),
    transfer: false,
  });

  const base = configDefaults();
  const cls = (group: string, name: string, target: number, isins: string[], etf = false) => ({
    group,
    name,
    kind: 'plan' as const,
    target,
    asset: etf ? ('etf' as const) : ('fund' as const),
    isins,
    currency: null,
  });
  return {
    movements: normalise(mov),
    config: {
      ...base,
      preferences: { ...store.config.value.preferences },
      funds: DEMO_FUNDS.map((f) => ({ ...f })),
      benchmark: { ticker: 'DEMO-MUNDIAL', name: t('demo.fund.world') },
      plan: [
        cls(t('demo.group.index'), t('demo.class.world'), 50, ['XX0000000011']),
        cls(t('demo.group.index'), t('demo.class.emerging'), 10, ['XX0000000012']),
        cls(t('demo.group.index'), t('demo.class.small'), 10, ['XX0000000013']),
        cls(t('demo.group.active'), t('demo.class.managed'), 20, ['XX0000000015', 'XX0000000014']),
        cls('ETF', t('demo.class.gold'), 10, ['XX0000000016'], true),
      ],
    },
  };
}
