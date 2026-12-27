// Securities operations statement from Inversis (MyInvestor).
//
// The file is called .xls but is an HTML table in ISO-8859-1. The header row has three
// «Operación» columns: the first is the date and the third the type. What is imported is added to
// what is already stored without duplicating (see `combine`). Uses DOMParser to read the table,
// which the browser and happy-dom both provide; nothing is rendered.

import { type Day, parseDate } from './dates';
import { byDay, type Movement } from './movements';

const COLUMNS = {
  Operación: 'day',
  'Operación.2': 'type',
  ISIN: 'isin',
  Valor: 'name',
  'Títulos/NOMINAL': 'units',
  'Precio Neto': 'price',
  'Importe neto': 'amount',
} as const;

export const INCOMING = [
  'SUSCRIPCION',
  'SUSCR.POR TRASPASO I',
  'SUSCR.POR TRASPASO E',
  'ALTA IIC SWITCH',
  'COMPRA',
];
export const OUTGOING = ['REEMBOLSO', 'REEMB.POR TRASPASO I', 'BAJA IIC SWITCH', 'VENTA'];
/** Moves between funds of the same portfolio: money that neither comes in nor goes out. A transfer
 *  from another broker (TRASPASO E) is not one: it is new money here, at its value that day (the
 *  statement does not carry its original cost or date). */
export const TRANSFERS = [
  'SUSCR.POR TRASPASO I',
  'REEMB.POR TRASPASO I',
  'ALTA IIC SWITCH',
  'BAJA IIC SWITCH',
];
// BLOQUEO IICS is left out: it is the pledge for the credit line, it changes neither ownership
// nor money.

/** Why a file is not a statement: no table, no ISIN column, or missing columns. */
export class StatementError extends Error {
  constructor(
    readonly code: 'noTable' | 'noIsin' | 'missingColumns',
    readonly columns: string[] = [],
  ) {
    super(`Not an operations statement: ${code}${columns.length ? ` (${columns.join(', ')})` : ''}`);
  }
}

/** A number from the statement: decimal point and thousands comma (as pandas read it); the
 *  unambiguous Spanish format (1.234,56 or 12,5) also works. */
export function parseNumber(text: unknown): number {
  const t = String(text ?? '')
    .trim()
    .replace(/\s|€/g, '');
  if (!t) return NaN;
  if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(t) || /^-?\d+,\d{1,2}$/.test(t))
    return Number(t.replace(/\./g, '').replace(',', '.'));
  return Number(t.replace(/,/g, ''));
}

/**
 * Text rows of the first table of an HTML document. Merged cells (rowspan/colspan) repeat in every
 * position they cover, as pandas does: the statement header has «Fechas» over two columns and the
 * other titles over two rows. If the cell carries its exact number (Excel's x:num attribute), that
 * is used instead of the text.
 */
export function htmlRows(html: string): string[][] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  if (!table) throw new StatementError('noTable');
  const grid: (string | undefined)[][] = [];
  [...table.querySelectorAll('tr')].forEach((tr, f) => {
    grid[f] ??= [];
    let c = 0;
    for (const td of tr.children) {
      while (grid[f]![c] !== undefined) c++;
      const text = td.getAttribute('x:num') ?? (td.textContent ?? '').replace(/\s+/g, ' ').trim();
      const rows = Math.max(Number(td.getAttribute('rowspan')) || 1, 1);
      const cols = Math.max(Number(td.getAttribute('colspan')) || 1, 1);
      for (let i = 0; i < rows; i++) {
        grid[f + i] ??= [];
        for (let j = 0; j < cols; j++) grid[f + i]![c + j] = text;
      }
      c += cols;
    }
  });
  return grid.map((f) => Array.from(f ?? [], (x) => x ?? ''));
}

/** Statement bytes → text rows. */
export function rowsFromBytes(bytes: Uint8Array | ArrayBuffer): string[][] {
  return htmlRows(new TextDecoder('iso-8859-1').decode(bytes));
}

export interface StatementRow {
  day: string;
  type: string;
  isin: string;
  name: string;
  units: number;
  price: number;
  amount: number;
}

/**
 * Rows → statement operations. The header is the row with ISIN; repeated names are numbered as
 * pandas did (Operación, Operación.1, ...).
 */
export function statement(rows: string[][]): StatementRow[] {
  let k = rows.findIndex((f) => f.includes('ISIN'));
  if (k < 0) throw new StatementError('noIsin');
  // With the header on two rows, the good one is the last (the one under «Fechas»).
  while (rows[k + 1]?.includes('ISIN')) k++;
  const seen = new Map<string, number>();
  const header = rows[k]!.map((c) => {
    const n = seen.get(c) ?? 0;
    seen.set(c, n + 1);
    return n ? `${c}.${n}` : c;
  });
  const missing = Object.keys(COLUMNS).filter((c) => !header.includes(c));
  if (missing.length) throw new StatementError('missingColumns', missing.sort());
  const pos = Object.fromEntries(Object.entries(COLUMNS).map(([c, n]) => [n, header.indexOf(c)])) as Record<
    (typeof COLUMNS)[keyof typeof COLUMNS],
    number
  >;
  return rows
    .slice(k + 1)
    .filter((f) => f.length >= header.length && f[pos.isin])
    .map((f) => ({
      day: f[pos.day]!,
      type: f[pos.type]!.toUpperCase(),
      isin: f[pos.isin]!,
      name: f[pos.name]!,
      units: parseNumber(f[pos.units]),
      price: parseNumber(f[pos.price]),
      amount: parseNumber(f[pos.amount]),
    }));
}

/** A purchase or sale of the statement (pledges and other operations are left out). */
const isTrade = (o: StatementRow) => INCOMING.includes(o.type) || OUTGOING.includes(o.type);
/** Units and amount are numbers: a blank or unreadable cell would store NaN, and a document with
 *  NaN no longer loads. */
const isReadable = (o: StatementRow) => Number.isFinite(o.units) && Number.isFinite(o.amount);

/** Statement operations → signed movements (buys +, sells −). Purchases and sales whose units or
 *  amount cannot be read are left out (see `unreadable`). */
export function toMovements(ops: readonly StatementRow[]): Movement[] {
  const mov = ops
    .filter((o) => isTrade(o) && isReadable(o))
    .map((o) => {
      const sign = INCOMING.includes(o.type) ? 1 : -1;
      return {
        day: parseDate(o.day),
        isin: o.isin,
        name: o.name,
        units: Math.abs(o.units) * sign,
        amount: Math.abs(o.amount) * sign,
        transfer: TRANSFERS.includes(o.type),
      };
    });
  return byDay(mov);
}

/** NAV of an ISIN on a day, from the price of your own operations. */
export interface TradePrice {
  day: Day;
  isin: string;
  nav: number;
}

const sortPrices = (p: TradePrice[]) => p.sort((a, b) => a.isin.localeCompare(b.isin) || a.day - b.day);

/** One NAV per ISIN and day: the mean net price of its operations. */
export function tradePrices(ops: readonly StatementRow[]): TradePrice[] {
  const g = new Map<string, [number, number]>();
  for (const o of ops) {
    if (!(o.price > 0)) continue;
    const key = `${parseDate(o.day)}|${o.isin}`;
    const a = g.get(key) ?? [0, 0];
    g.set(key, [a[0] + o.price, a[1] + 1]);
  }
  return sortPrices(
    [...g].map(([k, [s, n]]) => {
      const [day, isin] = k.split('|') as [string, string];
      return { day: Number(day), isin, nav: s / n };
    }),
  );
}

const opKey = (o: Movement) =>
  `${o.day}|${o.isin}|${Math.round(o.units * 1e6)}|${Math.round(o.amount * 100)}`;

/**
 * Joins movements from several sources without counting overlaps twice. An operation (day, ISIN,
 * units, amount) in two statements counts once, but two equal ones in the same statement (two
 * identical buys on a day) count twice: of each operation, keep as many as the source repeating it
 * most. On repeats the version of the first source is kept.
 */
export function combine(sources: readonly (readonly Movement[])[]): Movement[] {
  const seen = new Map<string, number>(); // key → times already included
  const out: Movement[] = [];
  for (const source of sources) {
    const here = new Map<string, number>();
    for (const o of source) {
      const k = opKey(o);
      const n = (here.get(k) ?? 0) + 1;
      here.set(k, n);
      if (n > (seen.get(k) ?? 0)) {
        out.push(o);
        seen.set(k, n);
      }
    }
  }
  return byDay(out);
}

/** Purchases and sales left out because their units or amount cannot be read. */
export const unreadable = (ops: readonly StatementRow[]): number =>
  ops.filter((o) => isTrade(o) && !isReadable(o)).length;

export interface Imported {
  movements: Movement[];
  prices: TradePrice[];
}

/** One or more statements (rows) → movements, trade prices and how many operations were left out. */
export function importStatements(rowLists: readonly string[][][]): Imported & { skipped: number } {
  const exts = rowLists.map(statement);
  return {
    movements: combine(exts.map(toMovements)),
    prices: tradePrices(exts.flat()),
    skipped: exts.reduce((s, e) => s + unreadable(e), 0),
  };
}

/**
 * Adds what was imported to what was stored without duplicating. New first: if an operation was
 * already there, the statement's version is kept (that completes old data without transfers).
 */
export function addImported(stored: Imported, imported: Imported): Imported & { added: number } {
  const movements = combine([imported.movements, stored.movements]);
  const prices = new Map(stored.prices.map((p) => [`${p.day}|${p.isin}`, p]));
  for (const p of imported.prices) prices.set(`${p.day}|${p.isin}`, p);
  return {
    movements,
    prices: sortPrices([...prices.values()]),
    added: movements.length - stored.movements.length,
  };
}
