// The historical record the FIRE simulation replays: yearly real returns of US equity, bonds and
// cash, and inflation, from Robert Shiller's monthly data (shillerdata.com) as republished in
// https://github.com/datasets/s-and-p-500 (data/data.csv).
//
// A year runs from January to January, as in Shiller's own return series. Equity: price plus the
// year's dividends, in real terms. Bonds: a 10-year bond bought at par in January and sold as a
// 9-year bond a year later (the usual reconstruction from the long rate). Cash: the long rate minus
// one point, at least 0 (the file has no bill rates): 0.66 % real a year in 1928–2023 against about
// 0.3 % for US bills (Damodaran), a little generous. Only complete years (January of the next one
// and every month's dividend known) go in. Shiller's prices are monthly averages, which smooth the
// yearly returns slightly. The FIRE simulation reads only equity and inflation; bonds and cash are
// kept because they are part of the table and of the check of a download.
//
// No imports: scripts/history.mjs runs this file directly with Node to build history-data.ts.

export interface HistoryData {
  /** First year; index i is the year from + i. */
  from: number;
  equity: readonly number[];
  bonds: readonly number[];
  cash: readonly number[];
  inflation: readonly number[];
}

/** Where the app downloads the record from (also in src-tauri/src/history.rs). */
export const HISTORY_URL = 'https://raw.githubusercontent.com/datasets/s-and-p-500/main/data/data.csv';

const round = (x: number) => Math.round(x * 10_000) / 10_000;

/** The yearly series from Shiller's monthly CSV, rounded to 0.01 %. Throws if the header is not
 *  the expected one. */
export function parseShiller(csv: string): HistoryData {
  const lines = csv.trim().split(/\r?\n/);
  const head = lines[0]?.split(',').map((h) => h.trim()) ?? [];
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`Column not found: ${name}`);
    return i;
  };
  const [cDate, cCpi, cRate, cPrice, cDividend] = [
    col('Date'),
    col('Consumer Price Index'),
    col('Long Interest Rate'),
    col('Real Price'),
    col('Real Dividend'),
  ];
  const month = new Map<string, { cpi: number; rate: number; price: number; dividend: number | null }>();
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    if (!/^\d{4}-\d{2}/.test(c[cDate] ?? '')) continue;
    const num = (i: number) => (c[i]?.trim() ? Number(c[i]) : Number.NaN);
    const dividend = num(cDividend);
    month.set((c[cDate] ?? '').slice(0, 7), {
      cpi: num(cCpi),
      rate: num(cRate) / 100,
      price: num(cPrice),
      dividend: Number.isFinite(dividend) ? dividend : null,
    });
  }
  const at = (y: number, m: number) => month.get(`${y}-${String(m).padStart(2, '0')}`);
  const years = [...month.keys()].map((k) => Number(k.slice(0, 4))).filter(Number.isFinite);
  const from = Math.min(...years);

  const out = {
    equity: [] as number[],
    bonds: [] as number[],
    cash: [] as number[],
    inflation: [] as number[],
  };
  for (let year = from; ; year++) {
    const a = at(year, 1);
    const b = at(year + 1, 1);
    const months = Array.from({ length: 12 }, (_, i) => at(year, i + 1));
    if (!a || !b || months.some((m) => !m || m.dividend === null)) break;
    const inflation = b.cpi / a.cpi - 1;
    const dividends = months.reduce((s, m) => s + m!.dividend! / 12, 0);
    const real = (nominal: number) => (1 + nominal) / (1 + inflation) - 1;
    // A 9-year bond paying a.rate, valued at b.rate (at par when the rate is 0).
    const left = (1 + b.rate) ** -9;
    const price = b.rate > 0 ? (a.rate / b.rate) * (1 - left) + left : 1 + 9 * a.rate;
    out.equity.push(round((b.price + dividends) / a.price - 1));
    out.bonds.push(round(real(a.rate + price - 1)));
    out.cash.push(round(real(Math.max(a.rate - 0.01, 0))));
    out.inflation.push(round(inflation));
  }
  return { from, ...out };
}

export const lastYear = (h: HistoryData): number => h.from + h.equity.length - 1;

const geoMean = (xs: readonly number[]) =>
  Math.exp(xs.reduce((s, x) => s + Math.log(1 + x), 0) / xs.length) - 1;

/** Why a downloaded record is not used. */
export type HistoryProblem = 'start' | 'short' | 'shape' | 'values' | 'changed' | 'means';

/** Years at the end that Shiller may still revise (estimated dividends and CPI). */
const REVISED = 2;

/**
 * Checks a downloaded record against the one in use: same start, no fewer years, sane values, the
 * years both have (but the last REVISED) within 2 points, and long-run means where they have always
 * been. Null when it can be used.
 */
export function checkHistory(next: HistoryData, current: HistoryData): HistoryProblem | null {
  const n = next.equity.length;
  if (next.from !== current.from) return 'start';
  if ([next.bonds, next.cash, next.inflation].some((s) => s.length !== n)) return 'shape';
  if (n < current.equity.length) return 'short';
  const all = [next.equity, next.bonds, next.cash, next.inflation].flat();
  if (all.some((x) => !Number.isFinite(x)) || next.equity.some((x) => x < -0.7 || x > 1.5)) return 'values';
  const keys = ['equity', 'bonds', 'cash', 'inflation'] as const;
  const shared = current.equity.length - REVISED;
  for (const k of keys)
    for (let i = 0; i < shared; i++) if (Math.abs(next[k][i]! - current[k][i]!) > 0.02) return 'changed';
  const e = geoMean(next.equity);
  const b = geoMean(next.bonds);
  const i = geoMean(next.inflation);
  if (!(e > 0.05 && e < 0.085 && b > 0.005 && b < 0.04 && i > 0.01 && i < 0.04)) return 'means';
  return null;
}

/** The newer of two records, when it passes the check; otherwise `current`. */
export const newerHistory = (current: HistoryData, next: HistoryData | null): HistoryData =>
  next && lastYear(next) > lastYear(current) && checkHistory(next, current) === null ? next : current;
