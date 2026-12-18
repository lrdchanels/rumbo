import { describe, expect, it } from 'vitest';
import { emptyCache, type Resolved } from '../src/lib/prices';
import { type FundProfile, loadProfiles, portfolioCost, sectorExposure } from '../src/lib/profiles';

const res = (
  isin: string,
  ticker: string | null,
  open = true,
  source: Resolved['source'] = 'yahoo',
): Resolved => ({
  isin,
  name: isin,
  open,
  source,
  ticker,
  currency: 'EUR',
  lastData: 0,
});

describe('loadProfiles', () => {
  it('asks Yahoo only for open funds it prices, and again after a month', async () => {
    const calls: string[] = [];
    const fetch = async (t: string): Promise<FundProfile> => {
      calls.push(t);
      return { ter: 0.002, sectors: [['technology', 0.3]], equity: 1 };
    };
    const cache = emptyCache();
    const resolved = [res('A', 'A.F'), res('B', 'B.F', false), res('C', null, true, 'manual')];
    const p = await loadProfiles(resolved, cache, fetch, { today: 100 });
    expect(calls).toEqual(['A.F']);
    expect(p.get('A')?.ter).toBe(0.002);
    await loadProfiles(resolved, cache, fetch, { today: 129 });
    expect(calls).toHaveLength(1);
    await loadProfiles(resolved, cache, fetch, { today: 130 });
    expect(calls).toHaveLength(2);
  });

  it('keeps the cached profile when Yahoo fails', async () => {
    const cache = emptyCache();
    cache.profiles = { 'A.F': { ter: 0.001, sectors: [], equity: null, updated: 0 } };
    const p = await loadProfiles([res('A', 'A.F')], cache, () => Promise.reject(new Error('offline')), {
      today: 100,
    });
    expect(p.get('A')?.ter).toBe(0.001);
  });
});

const pos = [
  { isin: 'A', value: 600 },
  { isin: 'B', value: 300 },
  { isin: 'C', value: 100 },
];

describe('portfolioCost', () => {
  it('weights the TER by value and lists the funds without one', () => {
    const profiles = new Map<string, FundProfile>([
      ['A', { ter: 0.002, sectors: [], equity: null }],
      ['B', { ter: 0.001, sectors: [], equity: null }],
      ['C', { ter: null, sectors: [], equity: null }],
    ]);
    const c = portfolioCost(pos, profiles);
    expect(c.yearly).toBeCloseTo(1.5);
    expect(c.ter).toBeCloseTo(1.5 / 900);
    expect(c.missing).toEqual(['C']);
  });
});

describe('sectorExposure', () => {
  it('spreads the equity part of each fund over its sectors and keeps the unknown apart', () => {
    const profile = (sectors: [string, number][], equity: number | null): FundProfile => ({
      ter: null,
      sectors,
      equity,
    });
    const profiles = new Map<string, FundProfile>([
      [
        'A',
        profile(
          [
            ['technology', 0.25],
            ['healthcare', 0.25],
          ],
          0.5,
        ),
      ],
      [
        'B',
        profile(
          [
            ['technology', 0.9],
            ['made_up', 0.1],
          ],
          null,
        ),
      ],
      ['D', profile([], 0)],
    ]);
    const e = sectorExposure([...pos, { isin: 'D', value: 50 }], profiles);
    expect(e.sectors.map((s) => s.sector)).toEqual(['technology', 'healthcare']);
    // A is half equity: 300 € spread half and half; B (equity unknown) counts in full.
    expect(e.sectors[0]!.value).toBeCloseTo(150 + 300);
    expect(e.sectors[1]!.value).toBeCloseTo(150);
    expect(e.sectors[0]!.share).toBeCloseTo(450 / 600);
    // C has no data; D holds no equity, so it is neither a sector nor unknown.
    expect(e.unknown).toBe(100);
    expect(e.unknownFunds).toEqual(['C']);
  });
});
