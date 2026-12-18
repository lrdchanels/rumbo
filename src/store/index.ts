// The app's persisted state: `config` (preferences, funds, plan, FIRE goal), the `movements` imported from the
// statements, the `tradePrices` taken from them, the `priceCache` of downloaded quotes and the
// `history` record downloaded for the FIRE simulation; plus backup and restore, and the sample
// portfolio (in memory only).
//
// Storage keys keep Rumbo 0.2's file names (movimientos.json…) so existing data loads in place;
// version 1 of every document is 0.2's format and store/legacy.ts migrates it.
// To add a document: add its key to STORE_KEYS (src/platform/types.ts) and ALLOWED
// (src-tauri/src/storage.rs), create a Doc below and add it to DOCS.

import { APP } from '../app.config';
import { LOCALES, type LocalePreference } from '../i18n';
import { type Bracket, type FireConfig, fireDefaults } from '../lib/fire';
import type { HistoryData } from '../lib/history';
import type { TradePrice } from '../lib/import';
import type { Movement } from '../lib/movements';
import { ORDERS, type Orders, type PlanClassConfig } from '../lib/plan';
import { emptyCache, type PriceCache } from '../lib/prices';
import { Doc, InvalidDocumentError } from './doc';
import { cacheFromV1, configFromV1, isV1Backup, movementsFromV1, tradePricesFromV1 } from './legacy';

export { InvalidDocumentError, NewerVersionError } from './doc';

/* ---------- config ---------- */

export type Theme = 'system' | 'light' | 'dark';
export const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A fund as configured in Settings → Funds: the Yahoo ticker and the name to show. */
export interface FundConfig {
  isin: string;
  ticker: string;
  name: string;
}

export interface Config {
  preferences: {
    theme: Theme;
    locale: LocalePreference;
    /** Privacy mode: hide amounts of money. */
    private: boolean;
    /** Check for a new version when the app opens. */
    updates: boolean;
    /** Global shortcut that brings the window to the front. */
    globalShortcut: boolean;
  };
  funds: FundConfig[];
  plan: PlanClassConfig[];
  orders: Orders;
  /** What to compare the portfolio with (a Yahoo ticker). Empty ticker: no benchmark. */
  benchmark: { ticker: string; name: string };
  /** FIRE goal and its withdrawal rate. */
  fire: FireConfig;
}

/** Funds common at MyInvestor with their Yahoo ticker: a starting point edited in Settings. */
export const KNOWN_FUNDS: readonly FundConfig[] = [
  { isin: 'IE00B03HD191', ticker: '0P00000WLG.F', name: 'Vanguard Global Stock Index Fund EUR Acc' },
  { isin: 'IE00B03HD316', ticker: '0P000015J7.F', name: 'Vanguard Global Stock Index Fund EUR Hedged Acc' },
  {
    isin: 'IE0031786696',
    ticker: '0P00012I6A.F',
    name: 'Vanguard Emerging Markets Stock Index Fund EUR Acc',
  },
  { isin: 'IE00B42W4L06', ticker: '0P0000XR9M.F', name: 'Vanguard Global Small-Cap Index Fund EUR Acc' },
  { isin: 'IE00BYX5NX33', ticker: '', name: 'Fidelity MSCI World Index Fund P-Acc-EUR' },
  { isin: 'IE00B4ND3602', ticker: 'PPFB.DE', name: 'iShares Physical Gold ETC' },
];

export const DEFAULT_BENCHMARK = { ticker: '0P00000WLG.F', name: 'Vanguard Global Stock Index' };

const validBrackets = (l: Bracket[]) =>
  Array.isArray(l) &&
  l.every((b, i) => isNum(b?.rate) && (b.upTo === null ? i === l.length - 1 : isNum(b.upTo)));

const validFire = (f: FireConfig) => {
  const { taxBrackets, excluded, start, ...numbers } = f;
  return (
    Object.values(numbers).every(isNum) &&
    validBrackets(taxBrackets) &&
    Array.isArray(excluded) &&
    excluded.every(isStr) &&
    (start === null ||
      (Number.isInteger(start?.day) &&
        isNum(start.capital) &&
        (start.fireMonth === null || isNum(start.fireMonth))))
  );
};

/** Fields of the three-bucket strategy, gone in version 3. */
const BUCKET_FIELDS = [
  'ceiling',
  'maxRate',
  'cashYears',
  'bondYears',
  'drawdownLimit',
  'cashReturn',
  'bondReturn',
  'compareYears',
  'buckets',
];

/**
 * Version 2 → 3: the buckets give way to a share of the capital withdrawn each year. A fund outside
 * FIRE (bucket 0) stays outside, the others are in. A pace measured with money in the cash and bond
 * buckets expected other returns: it starts again on the next save.
 */
export function configFromV2(old: unknown) {
  const obj = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const c = obj(old);
  if (!('fire' in c)) return old;
  const fire = { ...obj(c.fire) };
  const buckets = obj(fire.buckets);
  for (const k of BUCKET_FIELDS) delete fire[k];
  fire.excluded = Object.keys(buckets).filter((i) => buckets[i] === 0);
  if (fire.start !== null && 'start' in fire) {
    const { values, ...start } = obj(fire.start);
    const defensive = Array.isArray(values) ? (Number(values[0]) || 0) + (Number(values[1]) || 0) : 0;
    fire.start = defensive > 0 ? null : start;
  }
  return { ...c, fire };
}

const validRule = (r: PlanClassConfig['currency']) =>
  r === null ||
  (typeof r === 'object' &&
    isStr(r.hedged) &&
    isStr(r.unhedged) &&
    isStr(r.pair) &&
    isNum(r.cutoff) &&
    isNum(r.toHedged) &&
    isNum(r.toUnhedged));

export const configDefaults = (): Config => ({
  preferences: { theme: 'system', locale: 'system', private: false, updates: true, globalShortcut: false },
  funds: KNOWN_FUNDS.map((f) => ({ ...f })),
  plan: [],
  orders: { ...ORDERS },
  benchmark: { ...DEFAULT_BENCHMARK },
  fire: fireDefaults(),
});

export const config = new Doc<Config>({
  key: 'config',
  version: 3,
  defaults: configDefaults,
  migrations: { 1: configFromV1, 2: configFromV2 },
  // Restored backups and hand-edited files must hold values the settings UI could produce.
  validate: ({ preferences: p, funds, plan, orders, benchmark, fire }) =>
    THEMES.includes(p.theme) &&
    (p.locale === 'system' || LOCALES.includes(p.locale)) &&
    isBool(p.private) &&
    isBool(p.updates) &&
    isBool(p.globalShortcut) &&
    Array.isArray(funds) &&
    funds.every((f) => isStr(f?.isin) && isStr(f.ticker) && isStr(f.name)) &&
    Array.isArray(plan) &&
    plan.every(
      (c) =>
        isStr(c?.group) &&
        isStr(c.name) &&
        ['plan', 'fixed', 'tactical'].includes(c.kind) &&
        isNum(c.target) &&
        ['fund', 'etf'].includes(c.asset) &&
        Array.isArray(c.isins) &&
        c.isins.every(isStr) &&
        validRule(c.currency),
    ) &&
    Object.values(orders).every(isNum) &&
    isStr(benchmark?.ticker) &&
    isStr(benchmark.name) &&
    validFire(fire),
});

/* ---------- movements and trade prices ---------- */

const validMovement = (m: Movement) =>
  typeof m === 'object' &&
  m !== null &&
  Number.isInteger(m.day) &&
  isStr(m.isin) &&
  isStr(m.name) &&
  isNum(m.units) &&
  isNum(m.amount) &&
  isBool(m.transfer);

export const movements = new Doc<{ movements: Movement[] }>({
  key: 'movimientos',
  version: 2,
  defaults: () => ({ movements: [] }),
  migrations: { 1: movementsFromV1 },
  validate: (d) => Array.isArray(d.movements) && d.movements.every(validMovement),
});

export const tradePrices = new Doc<{ prices: TradePrice[] }>({
  key: 'precios_operaciones',
  version: 2,
  defaults: () => ({ prices: [] }),
  migrations: { 1: tradePricesFromV1 },
  validate: (d) =>
    Array.isArray(d.prices) &&
    d.prices.every((p) => Number.isInteger(p?.day) && isStr(p.isin) && isNum(p.nav)),
});

/* ---------- price cache ---------- */

export const priceCache = new Doc<PriceCache>({
  key: 'cache_precios',
  version: 2,
  defaults: emptyCache,
  migrations: { 1: cacheFromV1 },
  validate: (c) =>
    typeof c.series === 'object' &&
    c.series !== null &&
    Object.values(c.series).every(
      (s) => Array.isArray(s?.d) && Array.isArray(s.v) && s.d.length === s.v.length,
    ) &&
    typeof c.meta === 'object' &&
    c.meta !== null &&
    (c.profiles === undefined || (typeof c.profiles === 'object' && c.profiles !== null)),
});

/* ---------- historical record (FIRE) ---------- */

/** A record downloaded from the FIRE tab; null = the one the app ships with. lib/history.ts checks
 *  its contents before it is used. */
export const history = new Doc<{ data: HistoryData | null }>({
  key: 'historia',
  version: 1,
  defaults: () => ({ data: null }),
  validate: ({ data: h }) =>
    h === null ||
    (Number.isInteger(h?.from) &&
      [h.equity, h.bonds, h.cash, h.inflation].every((s) => Array.isArray(s) && s.every(isNum))),
});

/* ---------- all documents ---------- */

const DOCS = [config, movements, tradePrices, priceCache, history] as const;
/** The cache and the record come from the network again: backups leave them out. */
const BACKED_UP = [config, movements, tradePrices] as const;

let savedCache: string | null = null;
let demo = false;

export const store = {
  config,
  movements,
  tradePrices,
  priceCache,
  history,

  /** True while the sample portfolio is shown: nothing is saved. */
  get demo(): boolean {
    return demo;
  },

  /**
   * Loads every document. One that cannot be read (damaged, or from a newer version) is left at its
   * defaults and, except the price cache, muted, so no later save overwrites a file that may still be recovered; restore()
   * or clearing the data unmutes it. Rethrows the first error once the rest are loaded.
   */
  async load(): Promise<void> {
    const results = await Promise.allSettled(DOCS.map((d) => d.load()));
    savedCache = JSON.stringify(priceCache.value);
    let error: unknown = null;
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') return;
      const d = DOCS[i]!;
      d.reset();
      // The price cache and the record come from the network again: overwriting them loses nothing.
      if (d !== priceCache && d !== history) d.muted = true;
      error ??= r.reason;
    });
    if (error) throw error;
  },

  reset(): void {
    for (const d of DOCS) {
      d.reset();
      d.muted = false;
    }
    demo = false;
    savedCache = null;
  },

  /** Saves the price cache only when it changed (it is hundreds of kB). */
  async saveCache(): Promise<void> {
    if (priceCache.muted) return;
    const text = JSON.stringify(priceCache.value);
    if (text === savedCache) return;
    await priceCache.save();
    savedCache = text;
  },

  /** Shows a portfolio that lives only in memory; your files are not touched (the public record
   *  may still be updated: it is not yours). */
  enterDemo(value: { config: Config; movements: Movement[] }): void {
    for (const d of DOCS) d.muted = d !== history;
    demo = true;
    config.value = value.config;
    movements.value = { movements: value.movements };
    tradePrices.value = { prices: [] };
    priceCache.value = emptyCache();
  },

  /** Back to your own data, as saved. */
  async leaveDemo(): Promise<void> {
    for (const d of DOCS) d.muted = false;
    demo = false;
    await store.load();
  },

  /** Backup file contents: every document except the cache, with its version. */
  backup(): string {
    return JSON.stringify(
      {
        app: APP.id,
        format: 2,
        exported: new Date().toISOString(),
        docs: Object.fromEntries(BACKED_UP.map((d) => [d.key, d.envelope()])),
      },
      null,
      1,
    );
  },

  /**
   * Validates and applies a backup (this version's, or one made by Rumbo 0.2), then saves every
   * document. Throws InvalidBackupError or NewerVersionError without touching the current state.
   */
  async restore(text: string): Promise<void> {
    let parsed: { app?: unknown; docs?: Record<string, unknown> };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new InvalidBackupError();
    }
    let docs: Record<string, unknown>;
    if (isV1Backup(parsed)) {
      // Rumbo 0.2: the documents are the raw (version 1) values.
      const p = parsed as unknown as Record<string, unknown>;
      docs = {
        config: p.config ?? null,
        movimientos: p.movimientos,
        precios_operaciones: p.preciosOperaciones ?? [],
      };
    } else {
      if (parsed?.app !== APP.id || typeof parsed.docs !== 'object' || parsed.docs === null)
        throw new InvalidBackupError();
      docs = parsed.docs;
    }
    let values: unknown[];
    try {
      values = BACKED_UP.map((d) => d.hydrate(docs[d.key] ?? null));
    } catch (e) {
      throw e instanceof InvalidDocumentError ? new InvalidBackupError() : e;
    }
    for (const d of DOCS) d.muted = false;
    demo = false;
    BACKED_UP.forEach((d, i) => {
      (d as Doc<unknown>).value = values[i];
    });
    await Promise.all(BACKED_UP.map((d) => d.save()));
  },
};

export class InvalidBackupError extends Error {}
