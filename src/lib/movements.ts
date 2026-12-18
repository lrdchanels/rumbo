// Movements: { day, isin, name, units, amount, transfer }. Buys are positive, sells negative.
// `transfer` marks moves between funds of the same portfolio (money that neither comes in nor
// goes out).

import { type Day, monthKey, parseDate } from './dates';

export const TOL = 1e-6;

export interface Movement {
  day: Day;
  isin: string;
  name: string;
  /** Units bought (+) or sold (−). */
  units: number;
  /** Euros paid (+) or received (−). */
  amount: number;
  transfer: boolean;
}

/** A movement as it may come from a file or an older version: dates as text, numbers as text. */
export interface RawMovement {
  day: Day | string;
  isin: unknown;
  name?: unknown;
  units: unknown;
  amount: unknown;
  transfer?: unknown;
}

export class MissingColumnsError extends Error {
  constructor(readonly columns: string[]) {
    super(`Missing columns: ${columns.join(', ')}`);
  }
}

const COLUMNS = ['day', 'isin', 'name', 'units', 'amount'] as const;

/** Sorts by day keeping the order within a day (Array.sort is stable). */
export const byDay = <T extends { day: Day }>(mov: readonly T[]): T[] =>
  [...mov].sort((a, b) => a.day - b.day);

/** Validates and normalises movements from any source. Days may be day numbers, ISO or DD/MM/YYYY. */
export function normalise(rows: readonly RawMovement[]): Movement[] {
  const first = rows[0];
  if (first) {
    const missing = COLUMNS.filter((c) => !(c in first));
    if (missing.length) throw new MissingColumnsError(missing.sort());
  }
  return byDay(
    rows.map((r) => ({
      day: typeof r.day === 'number' ? r.day : parseDate(r.day),
      isin: String(r.isin).trim(),
      name: String(r.name ?? '').trim(),
      units: Number(r.units),
      amount: Number(r.amount),
      transfer: r.transfer === true || /^(true|1|s[ií])$/i.test(String(r.transfer ?? '').trim()),
    })),
  );
}

/** ISIN → name (the last one seen). */
export function names(mov: readonly Movement[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const op of mov) m.set(op.isin, op.name);
  return m;
}

/** Net units per ISIN. */
export function netUnits(mov: readonly Movement[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const op of mov) m.set(op.isin, (m.get(op.isin) ?? 0) + op.units);
  return m;
}

/** ISINs with open units (rounded to 6 decimals, like the statement). */
export function openIsins(mov: readonly Movement[]): Set<string> {
  const s = new Set<string>();
  for (const [isin, p] of netUnits(mov)) if (Math.round(p * 1e6) / 1e6 > 0) s.add(isin);
  return s;
}

/** Average purchase price of an ISIN, used when there is no quote. */
export function averageCost(mov: readonly Movement[], isin: string): number {
  let units = 0;
  let amount = 0;
  for (const op of mov) {
    if (op.isin === isin && op.units > 0) {
      units += op.units;
      amount += op.amount;
    }
  }
  return units ? amount / units : 0;
}

/** FIFO order: by day and, within a day, buys before sells (the statement has no time and you
 *  cannot sell what you do not have yet). */
export function fifoOrder<T extends { day: Day; units: number }>(ops: readonly T[]): T[] {
  return [...ops].sort((a, b) => a.day - b.day || Number(a.units < 0) - Number(b.units < 0));
}

/** Days after the last operation when a statement counts as old. */
export const OLD_STATEMENT_DAYS = 35;

/**
 * Day of the last imported operation when a newer statement is surely missing: it is more than
 * OLD_STATEMENT_DAYS old and the user contributes every month (buys in each of the three months up
 * to it). Null otherwise, so someone who only holds is never asked.
 */
export function oldStatement(mov: readonly Movement[], today: Day): Day | null {
  if (!mov.length) return null;
  const last = mov.reduce((max, o) => Math.max(max, o.day), mov[0]!.day);
  if (today - last <= OLD_STATEMENT_DAYS) return null;
  const bought = new Set(mov.filter((o) => o.amount > 0 && !o.transfer).map((o) => monthKey(o.day)));
  const k = monthKey(last);
  return bought.has(k) && bought.has(k - 1) && bought.has(k - 2) ? last : null;
}
