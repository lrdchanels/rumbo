// Capital gains and losses per year, following Spanish income tax (IRPF) rules:
//  - FIFO per ISIN, by acquisition date.
//  - Transfers between funds are not taxed: the redemption by transfer is paired with the
//    subscription by transfer that follows it, and the new units inherit the cost and purchase
//    date of the ones that left.
//  - Anti-abuse rule: a loss is deferred if homogeneous units were bought within the window
//    (2 months if listed, like an ETF; 1 year for an unlisted fund): before the sale, only those
//    still held after selling (not the ones sold); after, all of them. The proportional part is
//    deferred: min(1, homogeneous / sold). Each repurchased unit defers only once. Units arriving
//    by transfer are not a repurchase: they continue the original investment.
//    The deferred loss rides on the units that caused it (through transfers too) and is released
//    (art. 33.5 LIRPF) in the year those units are sold, in proportion to the units sold.
// It is orientative: the right figure is the broker's tax report.

import { addMonths, type Day, yearOf } from './dates';
import { type Movement, names, TOL } from './movements';

/** Longest gap between the outgoing and incoming legs of a transfer. */
export const PAIR_DAYS = 20;
/** Amount difference allowed between outgoing and incoming legs: 0.2 % or 10 cents. */
const tolerance = (amount: number) => Math.max(Math.abs(amount) * 0.002, 0.1);
const sum = (l: readonly Movement[]) => l.reduce((s, x) => s + Math.abs(x.amount), 0);

/**
 * The subset of `items` whose sum is closest to `target`. Brute force up to 14 items (blocks are
 * small: one incoming leg per source lot); with more, only the whole block.
 */
function subset(items: readonly Movement[], target: number): { items: Movement[]; dif: number } {
  if (items.length > 14) return { items: [...items], dif: Math.abs(sum(items) - target) };
  let best = 0;
  let dif = Infinity;
  for (let m = 1; m < 1 << items.length; m++) {
    let s = 0;
    for (let i = 0; i < items.length; i++) if (m & (1 << i)) s += Math.abs(items[i]!.amount);
    const d = Math.abs(s - target);
    if (d < dif) {
      dif = d;
      best = m;
    }
  }
  return { items: items.filter((_, i) => best & (1 << i)), dif };
}

/** Groups by a key, in order of appearance. */
function group<T>(list: readonly T[], key: (o: T) => string | number): T[][] {
  const g = new Map<string | number, T[]>();
  for (const o of list) {
    const k = key(o);
    const l = g.get(k);
    if (l) l.push(o);
    else g.set(k, [o]);
  }
  return [...g.values()];
}
const byDayAndFund = (l: readonly Movement[]) => group(l, (o) => `${o.day}|${o.isin}`);
const byDayOnly = (l: readonly Movement[]) => group(l, (o) => o.day);

export interface TransferGroup {
  outgoing: Movement[];
  incoming: Movement[];
}

/**
 * Pairs the legs of transfers. Inversis records the arrival at the destination fund with one
 * incoming leg per source lot (to keep its age), so an outgoing leg matches a block of incoming
 * legs adding up to the same. The incoming leg is never before its outgoing one. With many
 * overlapping transfers almost any amount can be made from some subset of small lots, so it goes
 * from the safest to the least safe:
 *   1. one outgoing leg with a whole block (every incoming leg of a fund on a day);
 *   2. one outgoing leg with every incoming leg of a day (a fund split among several);
 *   3. several outgoing legs of a day with a whole block (several funds into one);
 *   4. one outgoing leg with part of a block: of all candidates, the one deviating least.
 */
export function pairTransfers(mov: readonly Movement[]): { groups: TransferGroup[]; unpaired: Movement[] } {
  const pending = new Set(
    mov.filter((o) => o.transfer && o.units < 0).sort((a, b) => a.day - b.day || a.amount - b.amount),
  );
  const free = new Set(mov.filter((o) => o.transfer && o.units > 0));
  const groups: TransferGroup[] = [];
  const match = (outgoing: Movement[], incoming: Movement[]) => {
    groups.push({ outgoing, incoming });
    for (const s of outgoing) pending.delete(s);
    for (const e of incoming) free.delete(e);
  };
  const inWindow = (s: Movement, e: Movement) =>
    e.day >= s.day && e.day - s.day <= PAIR_DAYS && e.isin !== s.isin;
  const candidates = (s: Movement) => [...free].filter((e) => inWindow(s, e));
  const fits = (block: readonly Movement[], target: number) =>
    Math.abs(sum(block) - target) <= tolerance(target);

  // 1 and 2: whole blocks, the closest in date first.
  for (const grouper of [byDayAndFund, byDayOnly]) {
    for (const s of [...pending]) {
      const block = grouper(candidates(s))
        .sort((a, b) => a[0]!.day - b[0]!.day)
        .find((b) => fits(b, -s.amount));
      if (block) match([s], block);
    }
  }

  // 3: several outgoing legs of the same day adding up to a whole block.
  for (const block of byDayAndFund([...free]).sort((a, b) => a[0]!.day - b[0]!.day)) {
    if (!block.every((e) => free.has(e))) continue;
    const total = sum(block);
    const days = byDayOnly([...pending].filter((s) => inWindow(s, block[0]!))).sort(
      (a, b) => b[0]!.day - a[0]!.day,
    );
    for (const day of days) {
      if (day.length < 2) continue;
      const r = subset(day, total);
      if (r.items.length > 1 && r.dif <= tolerance(total)) {
        match(r.items, block);
        break;
      }
    }
  }

  // 4: part of a block; of every block in the window, the one deviating least.
  for (const s of [...pending]) {
    let best: { items: Movement[]; dif: number; day: Day } | null = null;
    for (const b of [...byDayAndFund(candidates(s)), ...byDayOnly(candidates(s))]) {
      const r = subset(b, -s.amount);
      if (
        r.dif <= tolerance(s.amount) &&
        (!best || r.dif < best.dif - 1e-9 || (Math.abs(r.dif - best.dif) < 1e-9 && b[0]!.day < best.day))
      ) {
        best = { ...r, day: b[0]!.day };
      }
    }
    if (best) match([s], best.items);
  }

  return { groups, unpaired: [...pending, ...free].sort((a, b) => a.day - b.day) };
}

/** Units of a lot that deferred a loss, and the deferred euros (≤ 0) they carry. */
interface Deferral {
  deferUnits: number;
  deferLoss: number;
}

interface Piece extends Deferral {
  day: Day | null;
  units: number;
  cost: number;
}

type Share = { day: Day | null; n: number; cost: number } & Deferral;

interface ValuedPiece extends Piece {
  value: number;
}

interface GroupState extends TransferGroup {
  pieces: ValuedPiece[];
  split?: Map<Movement, Share[]>;
}

/**
 * Which source lots each incoming leg of a transfer receives. Inversis records one incoming leg per
 * outgoing lot with the same value: first each incoming leg is matched with the lot of its value
 * (keeping each lot's exact age). What does not match is shared in proportion to value: each
 * incoming leg takes from each remaining lot its share, with its cost.
 */
function share(g: GroupState): Map<Movement, Share[]> {
  const out = new Map(g.incoming.map((e) => [e, [] as Share[]]));
  // Deferred units keep their share of the lot; the deferred euros go with the cost.
  const carry = (t: ValuedPiece, n: number, part: number): Share => ({
    day: t.day,
    n,
    cost: costOf(t) * part,
    deferUnits: t.units > 0 ? (n * t.deferUnits) / t.units : 0,
    deferLoss: t.deferLoss * part,
  });
  const costOf = (t: ValuedPiece) => (Number.isNaN(t.cost) ? t.value : t.cost);
  let lots = [...g.pieces];
  const left: Movement[] = [];
  for (const e of g.incoming) {
    const tol = Math.max(e.amount * 0.002, 0.05);
    const k = lots.findIndex((t) => Math.abs(t.value - e.amount) <= tol);
    if (k < 0) {
      left.push(e);
      continue;
    }
    out.get(e)!.push(carry(lots[k]!, e.units, 1));
    lots.splice(k, 1);
  }
  if (!left.length) return out;
  if (!lots.length) {
    // The amounts do not match well: everything in proportion, with every lot.
    lots = g.pieces;
    left.splice(0, left.length, ...g.incoming);
    for (const e of g.incoming) out.set(e, []);
  }
  const value = lots.reduce((s, t) => s + t.value, 0);
  const incoming = left.reduce((s, e) => s + e.amount, 0);
  for (const e of left) {
    for (const t of lots) {
      out.get(e)!.push(carry(t, (e.units * t.value) / value, e.amount / incoming));
    }
  }
  return out;
}

interface Lot extends Deferral {
  day: Day;
  units: number;
  price: number;
  inherited?: boolean;
}

/** Inserts a lot keeping the queue ordered by acquisition date (stable). */
function enqueue(queue: Lot[], lot: Lot) {
  let i = queue.length;
  while (i > 0 && queue[i - 1]!.day > lot.day) i--;
  queue.splice(i, 0, lot);
}

/** Takes `amount` units FIFO (cost NaN when purchases are missing). */
function consume(queue: Lot[], amount: number): Piece[] {
  const pieces: Piece[] = [];
  let pending = amount;
  while (pending > TOL && queue.length) {
    const lot = queue[0]!;
    const used = Math.min(pending, lot.units);
    const part = used / lot.units;
    const deferUnits = lot.deferUnits * part;
    const deferLoss = lot.deferLoss * part;
    pieces.push({ day: lot.day, units: used, cost: used * lot.price, deferUnits, deferLoss });
    lot.deferUnits -= deferUnits;
    lot.deferLoss -= deferLoss;
    lot.units -= used;
    pending -= used;
    if (lot.units <= TOL) queue.shift();
  }
  if (pending > TOL) pieces.push({ day: null, units: pending, cost: NaN, deferUnits: 0, deferLoss: 0 });
  return pieces;
}

export interface Sale {
  isin: string;
  name: string;
  sellDay: Day;
  buyDay: Day | null;
  units: number;
  cost: number;
  proceeds: number;
  result: number;
  /** Deferred part of the loss (≤ 0). */
  deferred: number;
  isDeferred: boolean;
  /** Loss deferred by an earlier sale and released now that these units are sold (≤ 0). */
  released: number;
  year: number;
}

export type TaxWarning =
  | { code: 'outgoingUnpaired'; name: string; day: Day }
  | { code: 'incomingUnpaired'; name: string; day: Day }
  | { code: 'missingCost'; name: string; units: number };

export interface TaxReport {
  sales: Sale[];
  open: { isin: string; day: Day; units: number; cost: number }[];
  warnings: TaxWarning[];
}

/** Tax report of every year. `isEtf(isin)` says whether it is listed (2-month anti-abuse window;
 *  funds, 1 year). */
export function taxReport(
  mov: readonly Movement[],
  isEtf: (isin: string) => boolean = () => false,
): TaxReport {
  const nm = names(mov);
  const name = (isin: string) => nm.get(isin) ?? isin;
  const { groups, unpaired } = pairTransfers(mov);
  const groupOf = new Map<Movement, GroupState>();
  for (const g of groups) {
    const state: GroupState = { ...g, pieces: [] };
    for (const o of [...g.outgoing, ...g.incoming]) groupOf.set(o, state);
  }
  const isIncoming = (o: Movement) => o.units > 0 && groupOf.has(o);
  const warnings: TaxWarning[] = [];
  const warned = new Set<string>();
  const warn = (w: TaxWarning) => {
    const k = JSON.stringify(w);
    if (warned.has(k)) return;
    warned.add(k);
    warnings.push(w);
  };
  for (const o of unpaired) {
    warn({ code: o.units < 0 ? 'outgoingUnpaired' : 'incomingUnpaired', name: name(o.isin), day: o.day });
  }

  // Order: by day; within a day, buys, then sales and outgoing transfers, and last the incoming
  // transfers (they need the lots their outgoing leg left).
  const phase = (o: Movement) => (isIncoming(o) ? 2 : o.units > 0 ? 0 : 1);
  const ops = [...mov].sort((a, b) => a.day - b.day || phase(a) - phase(b));

  const queues = new Map<string, Lot[]>();
  const queue = (isin: string) => {
    let q = queues.get(isin);
    if (!q) {
      q = [];
      queues.set(isin, q);
    }
    return q;
  };
  const sales: Sale[] = [];

  // Real purchases (not paired incoming transfers), with what they can still defer and the
  // deferral they will carry once bought.
  const repurchases = mov
    .filter((o) => o.units > TOL && !isIncoming(o))
    .map((o) => ({ o, free: o.units, deferUnits: 0, deferLoss: 0 }));
  const repurchaseOf = new Map(repurchases.map((r) => [r.o, r]));

  /** Defers the part of a sale's loss covered by homogeneous units within the window. */
  function antiAbuse(sale: Movement, rows: Sale[]) {
    if (!rows.some((f) => f.result < 0)) return;
    const months = isEtf(sale.isin) ? 2 : 12;
    const from = addMonths(sale.day, -months);
    const to = addMonths(sale.day, months);
    const sold = -sale.units;
    let missing = sold;
    const holders: { d: Deferral; n: number }[] = [];
    // Before (or the same day): lots bought in the window still held after the sale.
    for (const l of queue(sale.isin)) {
      if (missing <= TOL) break;
      if (l.inherited || l.day < from) continue;
      const n = Math.min(missing, l.units - l.deferUnits);
      if (n > TOL) {
        holders.push({ d: l, n });
        missing -= n;
      }
    }
    // After: purchases in the window, held or not.
    for (const r of repurchases) {
      if (missing <= TOL) break;
      if (r.o.isin !== sale.isin || r.o.day <= sale.day || r.o.day > to) continue;
      const n = Math.min(missing, r.free);
      if (n > TOL) {
        r.free -= n;
        holders.push({ d: r, n });
        missing -= n;
      }
    }
    const covered = sold - missing;
    const part = Math.min(Math.max(covered / sold, 0), 1);
    if (part <= TOL) return;
    let deferred = 0;
    for (const f of rows) {
      if (!(f.result < 0)) continue;
      f.deferred = f.result * part;
      f.isDeferred = true;
      deferred += f.deferred;
    }
    // The units that caused the deferral carry it until they are sold.
    for (const { d, n } of holders) {
      d.deferUnits += n;
      d.deferLoss += (deferred * n) / covered;
    }
  }

  for (const o of ops) {
    if (Math.abs(o.units) <= TOL) continue;
    if (o.units > 0) {
      const g = groupOf.get(o);
      if (!g) {
        const r = repurchaseOf.get(o);
        enqueue(queue(o.isin), {
          day: o.day,
          units: o.units,
          price: o.amount / o.units,
          deferUnits: r?.deferUnits ?? 0,
          deferLoss: r?.deferLoss ?? 0,
        });
        continue;
      }
      // Incoming transfer: inherits the cost and purchase date of the lots that left.
      g.split ??= share(g);
      for (const l of g.split.get(o) ?? []) {
        if (l.n > TOL)
          enqueue(queue(o.isin), {
            day: l.day ?? o.day,
            units: l.n,
            price: l.cost / l.n,
            inherited: true,
            deferUnits: l.deferUnits,
            deferLoss: l.deferLoss,
          });
      }
      continue;
    }
    const pieces = consume(queue(o.isin), -o.units);
    const sellPrice = -o.amount / -o.units;
    const g = groupOf.get(o);
    if (g) {
      for (const t of pieces) g.pieces.push({ ...t, value: t.units * sellPrice });
      continue;
    }
    const rows = pieces.map((t): Sale => {
      if (t.day === null) warn({ code: 'missingCost', name: name(o.isin), units: t.units });
      const proceeds = t.units * sellPrice;
      return {
        isin: o.isin,
        name: name(o.isin),
        sellDay: o.day,
        buyDay: t.day,
        units: t.units,
        cost: t.cost,
        proceeds,
        result: proceeds - t.cost,
        deferred: 0,
        isDeferred: false,
        released: t.deferLoss,
        year: yearOf(o.day),
      };
    });
    antiAbuse(o, rows);
    sales.push(...rows);
  }
  const open = [...queues].flatMap(([isin, q]) =>
    q.map((l) => ({ isin, day: l.day, units: l.units, cost: l.units * l.price })),
  );
  return { sales, open, warnings };
}

export interface YearSummary {
  gains: number;
  /** Losses that count, released ones included. */
  losses: number;
  deferred: number;
  /** Losses deferred in earlier sales and released this year (≤ 0). */
  released: number;
  net: number;
  sales: Sale[];
}

/** Totals of a year. */
export function yearSummary(report: TaxReport, year: number): YearSummary {
  const sales = report.sales.filter((v) => v.year === year);
  let gains = 0;
  let losses = 0;
  let deferred = 0;
  let released = 0;
  for (const v of sales) {
    released += v.released;
    if (Number.isNaN(v.result)) continue;
    if (v.result >= 0) gains += v.result;
    else {
      deferred += v.deferred;
      losses += v.result - v.deferred;
    }
  }
  losses += released;
  return { gains, losses, deferred, released, net: gains + losses, sales };
}

export const taxYears = (report: TaxReport): number[] =>
  [...new Set(report.sales.map((v) => v.year))].sort((a, b) => b - a);
