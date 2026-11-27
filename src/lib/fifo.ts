// FIFO lots, open positions, realised gains and average price.

import type { Day } from './dates';
import { fifoOrder, type Movement, names, openIsins, TOL } from './movements';
import type { Calendar, Prices } from './series';

export interface OpenLot {
  isin: string;
  buyDay: Day;
  units: number;
  cost: number;
}

export interface ClosedLot {
  isin: string;
  /** null when the sale exceeds what was bought (an incoming transfer not in the statement). */
  buyDay: Day | null;
  sellDay: Day;
  units: number;
  /** NaN when buyDay is null. */
  cost: number;
  proceeds: number;
}

function byIsin(mov: readonly Movement[]): Map<string, Movement[]> {
  const g = new Map<string, Movement[]>();
  for (const op of mov) {
    const l = g.get(op.isin);
    if (l) l.push(op);
    else g.set(op.isin, [op]);
  }
  return g;
}

/** Matches every sale with earlier buys in date order (FIFO). */
export function fifoLots(mov: readonly Movement[]): { open: OpenLot[]; closed: ClosedLot[] } {
  const open: OpenLot[] = [];
  const closed: ClosedLot[] = [];
  for (const [isin, ops] of byIsin(mov)) {
    const queue: { day: Day; units: number; price: number }[] = [];
    for (const op of fifoOrder(ops)) {
      if (op.units > TOL) {
        queue.push({ day: op.day, units: op.units, price: op.amount / op.units });
        continue;
      }
      if (op.units > -TOL) continue;

      let pending = -op.units;
      const sellPrice = -op.amount / pending;
      while (pending > TOL && queue.length) {
        const lot = queue[0]!;
        const used = Math.min(pending, lot.units);
        closed.push({
          isin,
          buyDay: lot.day,
          sellDay: op.day,
          units: used,
          cost: used * lot.price,
          proceeds: used * sellPrice,
        });
        lot.units -= used;
        pending -= used;
        if (lot.units <= TOL) queue.shift();
      }
      if (pending > TOL) {
        closed.push({
          isin,
          buyDay: null,
          sellDay: op.day,
          units: pending,
          cost: NaN,
          proceeds: pending * sellPrice,
        });
      }
    }
    for (const lot of queue) {
      open.push({ isin, buyDay: lot.day, units: lot.units, cost: lot.units * lot.price });
    }
  }
  return { open, closed };
}

export interface Position {
  isin: string;
  name: string;
  units: number;
  /** FIFO cost of what is left. */
  invested: number;
  firstBuy: Day;
  /** Net asset value per unit on the last day. */
  nav: number;
  value: number;
  gain: number;
  /** null without cost (units that arrived without a purchase). */
  ret: number | null;
  days: number;
  weight: number;
}

/** Open position per fund, largest value first. */
export function positions(mov: readonly Movement[], prices: Prices): Position[] {
  const { open } = fifoLots(mov);
  const nm = names(mov);
  const last = prices.n - 1;
  const today = prices.d0 + last;
  const g = new Map<string, { units: number; invested: number; firstBuy: number }>();
  for (const l of open) {
    const p = g.get(l.isin) ?? { units: 0, invested: 0, firstBuy: Infinity };
    p.units += l.units;
    p.invested += l.cost;
    p.firstBuy = Math.min(p.firstBuy, l.buyDay);
    g.set(l.isin, p);
  }
  const pos: Position[] = [];
  for (const [isin, p] of g) {
    if (!(Math.round(p.units * 1e6) / 1e6 > 0)) continue;
    const nav = prices.cols.get(isin)?.[last] ?? NaN;
    const value = p.units * nav;
    const gain = value - p.invested;
    pos.push({
      isin,
      name: nm.get(isin) ?? isin,
      units: p.units,
      invested: p.invested,
      firstBuy: p.firstBuy,
      nav,
      value,
      gain,
      ret: p.invested > TOL ? gain / p.invested : null,
      days: today - p.firstBuy,
      weight: 0,
    });
  }
  const total = pos.reduce((s, p) => s + p.value, 0);
  for (const p of pos) p.weight = total ? p.value / total : 0;
  return pos.sort((a, b) => b.value - a.value);
}

export interface ClosedFund {
  isin: string;
  name: string;
  invested: number;
  proceeds: number;
  firstBuy: Day | null;
  lastSell: Day;
  realised: number;
  ret: number | null;
  days: number | null;
  /** Still has open units. */
  open: boolean;
}

/** Realised gain per fund: everything sold, matched FIFO with its purchases. */
export function closedFunds(mov: readonly Movement[]): ClosedFund[] {
  const { closed } = fifoLots(mov);
  const nm = names(mov);
  const alive = openIsins(mov);
  const g = new Map<string, { invested: number; proceeds: number; firstBuy: Day | null; lastSell: Day }>();
  for (const c of closed) {
    const r = g.get(c.isin) ?? { invested: 0, proceeds: 0, firstBuy: null, lastSell: -Infinity };
    // Like pandas: a NaN cost (sale without purchase) does not add up, but its proceeds do.
    if (!Number.isNaN(c.cost)) r.invested += c.cost;
    r.proceeds += c.proceeds;
    if (c.buyDay !== null) r.firstBuy = r.firstBuy === null ? c.buyDay : Math.min(r.firstBuy, c.buyDay);
    r.lastSell = Math.max(r.lastSell, c.sellDay);
    g.set(c.isin, r);
  }
  const rows = [...g].map(([isin, r]) => ({
    isin,
    name: nm.get(isin) ?? isin,
    ...r,
    realised: r.proceeds - r.invested,
    ret: r.invested > TOL ? (r.proceeds - r.invested) / r.invested : null,
    days: r.firstBuy === null ? null : r.lastSell - r.firstBuy,
    open: alive.has(isin),
  }));
  return rows.sort((a, b) => b.realised - a.realised);
}

/**
 * FIFO average cost of the open units of a fund, day by day on the calendar. NaN while there are
 * no units (before buying or after selling everything).
 */
export function dailyAverageCost(mov: readonly Movement[], isin: string, cal: Calendar): Float64Array {
  const queue: [number, number][] = []; // [units, price]
  const avg = new Map<Day, number>(); // day → average at the end of the day
  for (const op of fifoOrder(mov.filter((o) => o.isin === isin))) {
    if (op.units > TOL) queue.push([op.units, op.amount / op.units]);
    else if (op.units < -TOL) {
      let pending = -op.units;
      while (pending > TOL && queue.length) {
        const head = queue[0]!;
        const used = Math.min(pending, head[0]);
        head[0] -= used;
        pending -= used;
        if (head[0] <= TOL) queue.shift();
      }
    }
    const n = queue.reduce((s, [p]) => s + p, 0);
    avg.set(op.day, n > TOL ? queue.reduce((s, [p, c]) => s + p * c, 0) / n : NaN);
  }
  const days = [...avg.keys()].sort((a, b) => a - b);
  const out = new Float64Array(cal.n).fill(NaN);
  let j = -1;
  for (let i = 0; i < cal.n; i++) {
    const d = cal.d0 + i;
    while (j + 1 < days.length && days[j + 1]! <= d) j++;
    if (j >= 0) out[i] = avg.get(days[j]!)!;
  }
  return out;
}
