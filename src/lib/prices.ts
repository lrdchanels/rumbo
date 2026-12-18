// Daily net asset values in EUR per ISIN, with a cache.
//
// Resolution order for each ISIN:
//   1. the ticker set in Settings → Funds
//   2. the ISIN itself as a Yahoo ticker (Yahoo resolves almost every fund this way)
//   3. the candidates Yahoo's search suggests
//   4. the prices of your own operations (from the statement)
//   5. the average purchase cost (the position is valued at cost)
// Every series is converted to EUR with the `<CUR>EUR=X` rate. If the fund is open and the series
// has had no data for more than 30 days, it is discarded (a dead line).
//
// `yahoo` is injected (see QuoteSource). The cache is { series: { key: {d, v} }, meta: { key: ... } }
// with keys ISIN, `bench:<ticker>` or `<CUR>EUR=X`.

import { type Day, day, iso } from './dates';
import type { TradePrice } from './import';
import { averageCost, type Movement, names, openIsins } from './movements';
import type { FundProfile } from './profiles';
import type { Calendar, Prices } from './series';

export const DEAD_DAYS = 30; // no recent data with an open position → line discarded
export const OVERLAP_DAYS = 7; // on update, ask again for the last days in case Yahoo corrects them
export const RETRY_DAYS = 7; // how often an ISIN without quotes is looked up again
const PARALLEL = 4;

/** Series of day numbers and values, sorted by day. */
export interface DaySeries {
  d: Day[];
  v: number[];
}

export interface Quote extends DaySeries {
  currency: string | null;
}

export interface QuoteSource {
  history(ticker: string, from: Day): Promise<Quote | null>;
  search(q: string): Promise<{ symbol: string; name?: string; exchange?: string }[]>;
}

export type PriceSource = 'yahoo' | 'manual' | 'cost' | 'fx';

export interface CacheMeta {
  ticker?: string | undefined;
  currency?: string | null | undefined;
  source?: PriceSource;
  /** ISO date of the last update. */
  updated?: string;
}

export interface PriceCache {
  series: Record<string, DaySeries>;
  meta: Record<string, CacheMeta>;
  /** Fund profiles (TER, sectors) per ticker, with the day they were fetched (lib/profiles.ts). */
  profiles?: Record<string, FundProfile & { updated: Day }>;
}

export const emptyCache = (): PriceCache => ({ series: {}, meta: {}, profiles: {} });

/** Joins two series: `next` wins and `prev` fills what is missing. */
export function join(next: DaySeries, prev: DaySeries | null | undefined): DaySeries {
  if (!prev) return next;
  const m = new Map(prev.d.map((d, i) => [d, prev.v[i]!]));
  next.d.forEach((d, i) => {
    m.set(d, next.v[i]!);
  });
  const d = [...m.keys()].sort((a, b) => a - b);
  return { d, v: d.map((x) => m.get(x)!) };
}

/** Series → Float64Array on the calendar: last data before each day or, if none, the first. */
export function onCalendar(series: DaySeries, cal: Calendar): Float64Array {
  const out = new Float64Array(cal.n);
  if (!series.d.length) return out.fill(NaN);
  let j = 0;
  for (let i = 0; i < cal.n; i++) {
    const d = cal.d0 + i;
    while (j + 1 < series.d.length && series.d[j + 1]! <= d) j++;
    out[i] = series.v[j]!;
  }
  return out;
}

const last = (s: DaySeries) => s.d[s.d.length - 1]!;
const first = (s: DaySeries) => s.d[0]!;

function put(cache: PriceCache, key: string, series: DaySeries, meta: CacheMeta, today: Day) {
  cache.series[key] = join({ d: series.d, v: series.v }, cache.series[key]);
  cache.meta[key] = { ...cache.meta[key], ...meta, updated: iso(today) };
}

const daysSince = (cache: PriceCache, key: string, today: Day) => {
  const f = cache.meta[key]?.updated;
  return f ? today - day(f) : Infinity;
};

interface Round {
  cache: PriceCache;
  yahoo: QuoteSource;
  today: Day;
  force: boolean;
  cacheOnly: boolean;
  incomplete: boolean;
  /** An exchange rate failed: what was not converted must be tried again next time. */
  fxFailed: boolean;
  rate(currency: string): Promise<DaySeries | null>;
  toEuros(series: Quote): Promise<DaySeries | null>;
}

/** Context of one round of downloads: remembers exchange rates so they are not fetched twice. */
function round(cache: PriceCache, yahoo: QuoteSource, today: Day, force: boolean, cacheOnly = false): Round {
  const rates = new Map<string, Promise<DaySeries | null>>();
  const ctx: Round = {
    cache,
    yahoo,
    today,
    force,
    cacheOnly,
    incomplete: false,
    fxFailed: false,
    rate(currency) {
      const key = `${currency}EUR=X`;
      let p = rates.get(key);
      if (!p) {
        p = (async () => {
          const prev = cache.series[key];
          if (prev && !force && daysSince(cache, key, today) === 0) return prev;
          const from = prev ? last(prev) - OVERLAP_DAYS : today - 365 * 30;
          const res = await yahoo.history(key, from).catch(() => null);
          if (res) put(cache, key, res, { ticker: key, currency, source: 'fx' }, today);
          return cache.series[key] ?? null;
        })();
        rates.set(key, p);
      }
      return p;
    },
    /** Yahoo series in EUR; null without the exchange rate (a series in dollars must never be
     *  stored as euros). */
    async toEuros(series) {
      let currency = series.currency;
      if (!currency || currency === 'EUR') return series;
      let v = series.v;
      if (currency === 'GBp' || currency === 'GBX') {
        v = v.map((x) => x / 100);
        currency = 'GBP';
      }
      const fx = await ctx.rate(currency);
      if (!fx?.d.length) {
        ctx.fxFailed = true;
        return null;
      }
      const f0 = first(series);
      const onCal = onCalendar(fx, { d0: f0, n: last(series) - f0 + 1 });
      return { d: series.d, v: v.map((x, i) => x * onCal[series.d[i]! - f0]!) };
    },
  };
  return ctx;
}

/** Tickers to try: the configured one, the ISIN and, only if those fail, what search suggests. */
async function* candidates(isin: string, ticker: string | null, yahoo: QuoteSource): AsyncGenerator<string> {
  const seen = new Set<string>();
  for (const t of [ticker, isin]) {
    if (t && !seen.has(t)) {
      seen.add(t);
      yield t;
    }
  }
  let list: { symbol: string }[] = [];
  try {
    list = await yahoo.search(isin);
  } catch {
    // Without search we carry on with what we have.
  }
  for (const q of list) {
    if (q.symbol && !seen.has(q.symbol)) {
      seen.add(q.symbol);
      yield q.symbol;
    }
  }
}

const alive = (series: DaySeries, open: boolean, today: Day) => !open || today - last(series) <= DEAD_DAYS;

/** EUR series of an ISIN from Yahoo, updating the cache when needed. null if there is none. */
async function fromYahoo(
  ctx: Round,
  isin: string,
  from: Day,
  open: boolean,
  fixedTicker: string | null,
): Promise<DaySeries | null> {
  const { cache, yahoo, today, force, cacheOnly } = ctx;
  const meta = cache.meta[isin] ?? {};
  const prev = cache.series[isin];

  // There is a good ticker already (and you have not changed it in Settings): fetch only what is new.
  const tickerOk = !fixedTicker || fixedTicker === meta.ticker;
  if (meta.source === 'yahoo' && prev?.d.length && tickerOk && meta.ticker) {
    if (cacheOnly || (!open && last(prev) >= from)) return prev;
    if (!force && daysSince(cache, isin, today) === 0) return prev;
    const res = await yahoo.history(meta.ticker, last(prev) - OVERLAP_DAYS).catch(() => null);
    const eur = res && (await ctx.toEuros(res));
    if (eur) put(cache, isin, eur, {}, today);
    return cache.series[isin] ?? null;
  }

  // No quote last time: do not insist on Yahoo at every start.
  if (
    !force &&
    (meta.source === 'manual' || meta.source === 'cost') &&
    tickerOk &&
    (cacheOnly || daysSince(cache, isin, today) < RETRY_DAYS)
  )
    return null;
  // With only what is stored this ISIN cannot be resolved.
  if (cacheOnly) {
    ctx.incomplete = true;
    return null;
  }

  for await (const ticker of candidates(isin, fixedTicker, yahoo)) {
    const res = await yahoo.history(ticker, from).catch(() => null);
    if (!res?.d.length || !alive(res, open, today)) continue;
    const eur = await ctx.toEuros(res);
    if (!eur) return null; // no exchange rate: try again next time, nothing stored
    // A new series replaces the old one (another ticker): they are not mixed.
    delete cache.series[isin];
    put(cache, isin, eur, { ticker, currency: res.currency, source: 'yahoo' }, today);
    return cache.series[isin] ?? null;
  }
  return null;
}

async function inParallel<T>(items: readonly T[], n: number, f: (item: T, i: number) => Promise<void>) {
  let k = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (k < items.length) {
        const i = k++;
        await f(items[i]!, i);
      }
    }),
  );
}

export interface Resolved {
  isin: string;
  name: string;
  open: boolean;
  source: Exclude<PriceSource, 'fx'>;
  ticker: string | null;
  currency: string | null;
  lastData: Day | null;
}

export interface HistoryOptions {
  /** Ticker configured per ISIN. */
  funds?: Record<string, { ticker?: string }>;
  manual?: readonly TradePrice[];
  cache: PriceCache;
  yahoo: QuoteSource;
  today: Day;
  force?: boolean;
  cacheOnly?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface History {
  prices: Prices;
  /** Open ISINs without a Yahoo quote. */
  unquoted: string[];
  resolved: Resolved[];
  /** Everything came from the cache (with cacheOnly; otherwise the network is needed). */
  complete: boolean;
}

/**
 * Daily NAV in EUR of every ISIN in the movements, from the first operation to today. Modifies
 * `cache` (save it afterwards). With `cacheOnly` nothing is fetched and the cache is untouched.
 */
export async function history(mov: readonly Movement[], opts: HistoryOptions): Promise<History> {
  const { funds = {}, manual = [], cache, yahoo, today, force = false, cacheOnly = false, onProgress } = opts;
  const cal = calendarOf(mov, today);
  const d0 = cal.d0;
  const openSet = openIsins(mov);
  const nm = names(mov);
  const ctx = round(cache, yahoo, today, force, cacheOnly);
  const isins = [...new Set(mov.map((o) => o.isin))].sort();
  const cols = new Map<string, Float64Array>();
  const unquoted: string[] = [];
  const resolved: Resolved[] = new Array(isins.length);
  let done = 0;

  await inParallel(isins, PARALLEL, async (isin, k) => {
    const open = openSet.has(isin);
    const from = Math.min(...mov.filter((o) => o.isin === isin).map((o) => o.day));
    const own = manual.filter((p) => p.isin === isin).sort((a, b) => a.day - b.day);
    const ownSeries: DaySeries = { d: own.map((p) => p.day), v: own.map((p) => p.nav) };
    const ticker = funds[isin]?.ticker || null;

    let series = await fromYahoo(ctx, isin, from, open, ticker);
    let source: Resolved['source'];
    if (series) {
      source = 'yahoo';
      // Your own trade prices fill what Yahoo lacks (e.g. before its history starts).
      series = join(series, ownSeries.d.length ? ownSeries : null);
    } else if (ownSeries.d.length) {
      source = 'manual';
      series = ownSeries;
    } else {
      source = 'cost';
      series = { d: [d0], v: [averageCost(mov, isin)] };
    }
    // Remember that Yahoo has nothing (so it is not asked at every start), unless it was the
    // exchange rate that failed.
    if (source !== 'yahoo' && !cacheOnly && !ctx.fxFailed)
      cache.meta[isin] = { source, updated: iso(today), ticker: ticker ?? undefined };
    if (source !== 'yahoo' && open) unquoted.push(isin);
    cols.set(isin, onCalendar(series, cal));
    const meta = cache.meta[isin] ?? {};
    resolved[k] = {
      isin,
      name: nm.get(isin) ?? isin,
      open,
      source,
      ticker: source === 'yahoo' ? (meta.ticker ?? null) : null,
      currency: source === 'yahoo' ? (meta.currency ?? null) : null,
      lastData: source === 'cost' ? null : last(series),
    };
    onProgress?.(++done, isins.length);
  });

  return { prices: { ...cal, cols }, unquoted: unquoted.sort(), resolved, complete: !ctx.incomplete };
}

/** Daily calendar of some movements: from the first operation to today. */
export function calendarOf(mov: readonly { day: Day }[], today: Day): Calendar {
  let d0 = Infinity;
  for (const o of mov) if (o.day < d0) d0 = o.day;
  return { d0, n: today - d0 + 1 };
}

export interface BenchmarkOptions {
  cache: PriceCache;
  yahoo: QuoteSource;
  today: Day;
  force?: boolean;
  cacheOnly?: boolean;
}

/** Daily EUR price of a ticker on the calendar. null if Yahoo gives nothing. */
export async function benchmarkSeries(
  ticker: string,
  cal: Calendar,
  { cache, yahoo, today, force = false, cacheOnly = false }: BenchmarkOptions,
): Promise<Float64Array | null> {
  const key = `bench:${ticker}`;
  const prev = cache.series[key];
  const ctx = round(cache, yahoo, today, force);
  let series = prev;
  const covers = !!prev?.d.length && first(prev) <= cal.d0;
  if (cacheOnly) return covers && prev ? onCalendar(prev, cal) : null;
  if (!(covers && !force && daysSince(cache, key, today) === 0)) {
    const from = covers && prev ? last(prev) - OVERLAP_DAYS : cal.d0;
    const res = await yahoo.history(ticker, from).catch(() => null);
    if (!res?.d.length && !prev) return null;
    const eur = res?.d.length ? await ctx.toEuros(res) : null;
    if (res && eur) put(cache, key, eur, { ticker, currency: res.currency, source: 'yahoo' }, today);
    series = cache.series[key];
  }
  return series?.d.length ? onCalendar(series, cal) : null;
}

/** Last close of a ticker (without cache), or null. */
export async function lastClose(
  ticker: string,
  { yahoo, today }: { yahoo: QuoteSource; today: Day },
): Promise<{ value: number; day: Day; currency: string | null } | null> {
  const res = await yahoo.history(ticker, today - 10).catch(() => null);
  return res?.v.length ? { value: res.v[res.v.length - 1]!, day: last(res), currency: res.currency } : null;
}
