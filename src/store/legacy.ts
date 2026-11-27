// Rumbo 0.2 wrote its files without envelopes and with Spanish field names. These turn them into
// the current shapes; they run as the version 1 → 2 migrations of each document and when a 0.2
// backup is restored. Inputs are untrusted JSON: anything unexpected falls back to a default and
// the document's validate() has the last word.

import { day } from '../lib/dates';
import type { Movement } from '../lib/movements';
import type { PlanClassConfig } from '../lib/plan';
import type { CacheMeta, PriceCache } from '../lib/prices';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON from older versions.
type Json = any;

const obj = (v: unknown): Record<string, Json> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, Json>) : {};
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** ISO date or day number → day number (NaN if neither, so validate() rejects it). */
const toDay = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? day(v) : NaN);

const THEME: Record<string, string> = { sistema: 'system', claro: 'light', oscuro: 'dark' };
const KIND: Record<string, PlanClassConfig['kind']> = { plan: 'plan', fija: 'fixed', tactica: 'tactical' };

/** Rumbo 0.2 config.json → config value (version 2). */
export function configFromV1(old: unknown) {
  const c = obj(old);
  const p = obj(c.preferencias);
  const o = obj(c.ordenes);
  const b = obj(c.benchmark);
  const orders: Record<string, number> = {};
  const ORDER_KEYS: Record<string, string> = {
    comisionEtf: 'etfFee',
    comisionEtfMinima: 'etfMinFee',
    margenOrdenEtf: 'etfOrderMargin',
    minimoFondos: 'fundMinimum',
    minimoEtf: 'etfMinimum',
    bandaAbsoluta: 'absoluteBand',
    bandaRelativa: 'relativeBand',
  };
  for (const [from, to] of Object.entries(ORDER_KEYS)) if (typeof o[from] === 'number') orders[to] = o[from];
  return {
    preferences: {
      ...(p.tema in THEME ? { theme: THEME[p.tema] } : {}),
      ...(typeof p.privado === 'boolean' ? { private: p.privado } : {}),
      ...(typeof p.actualizaciones === 'boolean' ? { updates: p.actualizaciones } : {}),
    },
    ...(c.fondos !== undefined
      ? {
          funds: Object.entries(obj(c.fondos)).map(([isin, f]) => ({
            isin,
            ticker: str(obj(f).ticker),
            name: str(obj(f).nombre),
          })),
        }
      : {}),
    plan: arr(c.plan).map(planClassFromV1),
    orders,
    ...(c.benchmark !== undefined ? { benchmark: { ticker: str(b.ticker), name: str(b.nombre) } } : {}),
  };
}

function planClassFromV1(old: unknown): PlanClassConfig {
  const c = obj(old);
  const d = c.divisa ? obj(c.divisa) : null;
  return {
    group: str(c.grupo),
    name: str(c.clase),
    kind: KIND[c.tipo] ?? 'plan',
    target: Number(c.objetivo) || 0,
    asset: c.activo === 'etf' ? 'etf' : 'fund',
    isins: arr(c.isins).map(String),
    currency: d
      ? {
          hedged: str(d.cubierto),
          unhedged: str(d.sinCubrir),
          pair: str(d.par),
          cutoff: Number(d.corte),
          toHedged: Number(d.aCubierto),
          toUnhedged: Number(d.aSinCubrir),
        }
      : null,
  };
}

/** Rumbo 0.2 movimientos.json → movements value (version 2). */
export function movementsFromV1(old: unknown): { movements: Movement[] } {
  return {
    movements: arr(old).map((m) => {
      const o = obj(m);
      return {
        day: toDay(o.fecha),
        isin: str(o.isin),
        name: str(o.nombre),
        units: Number(o.participaciones),
        amount: Number(o.importe),
        transfer: o.traspaso === true,
      };
    }),
  };
}

/** Rumbo 0.2 precios_operaciones.json → trade prices value (version 2). */
export function tradePricesFromV1(old: unknown) {
  return {
    prices: arr(old).map((p) => {
      const o = obj(p);
      return { day: toDay(o.fecha), isin: str(o.isin), nav: Number(o.vl) };
    }),
  };
}

const SOURCE: Record<string, CacheMeta['source']> = {
  yahoo: 'yahoo',
  manual: 'manual',
  coste: 'cost',
  fx: 'fx',
};

/** Rumbo 0.2 cache_precios.json → price cache (version 2). Series were already day numbers. */
export function cacheFromV1(old: unknown): PriceCache {
  const c = obj(old);
  const series: PriceCache['series'] = {};
  for (const [k, s] of Object.entries(obj(c.series))) {
    const o = obj(s);
    series[k] = { d: arr(o.d).map(Number), v: arr(o.v).map(Number) };
  }
  const meta: PriceCache['meta'] = {};
  for (const [k, m] of Object.entries(obj(c.meta))) {
    const o = obj(m);
    const source = SOURCE[o.origen];
    meta[k] = {
      ...(o.ticker ? { ticker: str(o.ticker) } : {}),
      ...(o.divisa !== undefined ? { currency: o.divisa === null ? null : str(o.divisa) } : {}),
      ...(source ? { source } : {}),
      ...(o.actualizado ? { updated: str(o.actualizado) } : {}),
    };
  }
  return { series, meta };
}

/** Is this a Rumbo 0.2 backup ({ app: 'rumbo', formato, config, movimientos, preciosOperaciones })? */
export const isV1Backup = (b: unknown): boolean => {
  const o = obj(b);
  return o.app === 'rumbo' && Array.isArray(o.movimientos) && o.docs === undefined;
};
