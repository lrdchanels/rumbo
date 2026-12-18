// Fund profiles from Yahoo: ongoing charges (TER) and the sectors of the equity part. Fetched for
// the open funds priced from Yahoo, kept in the price cache and asked again after PROFILE_DAYS.
// Also what they add up to: the portfolio's weighted TER and its split by sector.

import type { Day } from './dates';
import type { PriceCache, Resolved } from './prices';

/** As yahoo_profile returns it (src-tauri/src/yahoo.rs). */
export interface FundProfile {
  /** Fraction; null when Yahoo does not publish it. */
  ter: number | null;
  /** [Yahoo's sector key, weight in the equity part]. */
  sectors: [string, number][];
  /** Share of the fund in equity, the part the sectors describe; null = not published (taken as 1). */
  equity: number | null;
}

export type ProfileSource = (ticker: string) => Promise<FundProfile | null>;

/** Days a profile is used before asking Yahoo again. */
export const PROFILE_DAYS = 30;

/** Sectors as Yahoo names them, in the order they are shown. */
export const SECTORS = [
  'technology',
  'financial_services',
  'industrials',
  'healthcare',
  'consumer_cyclical',
  'communication_services',
  'consumer_defensive',
  'energy',
  'basic_materials',
  'utilities',
  'realestate',
] as const;
export type Sector = (typeof SECTORS)[number];

/**
 * Profile per ISIN of the open funds priced from Yahoo. Updates `cache.profiles` (keyed by ticker);
 * a failed request keeps what was cached.
 */
export async function loadProfiles(
  resolved: readonly Resolved[],
  cache: PriceCache,
  fetch: ProfileSource,
  { today, force = false, cacheOnly = false }: { today: Day; force?: boolean; cacheOnly?: boolean },
): Promise<Map<string, FundProfile>> {
  cache.profiles ??= {};
  const profiles = cache.profiles;
  const out = new Map<string, FundProfile>();
  await Promise.all(
    resolved
      .filter((r) => r.open && r.source === 'yahoo' && r.ticker)
      .map(async (r) => {
        const ticker = r.ticker!;
        const cached = profiles[ticker];
        if (!cacheOnly && (force || !cached || today - cached.updated >= PROFILE_DAYS)) {
          try {
            const p = await fetch(ticker);
            profiles[ticker] = {
              ter: p?.ter ?? null,
              sectors: p?.sectors ?? [],
              equity: p?.equity ?? null,
              updated: today,
            };
          } catch {
            // Offline or refused: the cached profile (if any) stays.
          }
        }
        const p = profiles[ticker];
        if (p) out.set(r.isin, { ter: p.ter, sectors: p.sectors, equity: p.equity ?? null });
      }),
  );
  return out;
}

export interface PortfolioCost {
  /** TER weighted by value, over the funds whose TER is known (fraction). */
  ter: number;
  /** Euros a year at today's value, for the funds whose TER is known. */
  yearly: number;
  /** Open funds without a known TER. */
  missing: string[];
}

export function portfolioCost(
  positions: readonly { isin: string; value: number }[],
  profiles: ReadonlyMap<string, FundProfile>,
): PortfolioCost {
  let known = 0;
  let yearly = 0;
  const missing: string[] = [];
  for (const p of positions) {
    const ter = profiles.get(p.isin)?.ter;
    if (ter === null || ter === undefined) {
      missing.push(p.isin);
      continue;
    }
    known += p.value;
    yearly += p.value * ter;
  }
  return { ter: known > 0 ? yearly / known : 0, yearly, missing };
}

export interface SectorExposure {
  /** Euros in equity per sector and their share of the equity with sector data, largest first. */
  sectors: { sector: Sector; value: number; share: number }[];
  /** Value of the funds with no sector data (gold, bonds, or not published). */
  unknown: number;
  unknownFunds: string[];
}

/** The equity part of the open positions split by sector. Each fund's weights are scaled to add up
 *  to 1 and spread over what it holds in equity; a fund with no equity is left out. */
export function sectorExposure(
  positions: readonly { isin: string; value: number }[],
  profiles: ReadonlyMap<string, FundProfile>,
): SectorExposure {
  const by = new Map<Sector, number>();
  let unknown = 0;
  let known = 0;
  const unknownFunds: string[] = [];
  for (const p of positions) {
    const profile = profiles.get(p.isin);
    const equity = p.value * Math.min(profile?.equity ?? 1, 1);
    if (profile?.equity === 0) continue;
    const list = (profile?.sectors ?? []).filter(
      ([k, w]) => (SECTORS as readonly string[]).includes(k) && w > 0,
    ) as [Sector, number][];
    const sum = list.reduce((s, [, w]) => s + w, 0);
    if (sum <= 0) {
      unknown += p.value;
      unknownFunds.push(p.isin);
      continue;
    }
    known += equity;
    for (const [k, w] of list) by.set(k, (by.get(k) ?? 0) + (equity * w) / sum);
  }
  const sectors = [...by]
    .map(([sector, value]) => ({ sector, value, share: known > 0 ? value / known : 0 }))
    .sort((a, b) => b.value - a.value);
  return { sectors, unknown, unknownFunds };
}
