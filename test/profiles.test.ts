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
      return { ter: 0.002, sectors: [['technology', 0.3]] };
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
    cache.profiles = { 'A.F': { ter: 0.001, sectors: [], updated: 0 } };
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
      ['A', { ter: 0.002, sectors: [] }],
      ['B', { ter: 0.001, sectors: [] }],
      ['C', { ter: null, sectors: [] }],
    ]);
    const c = portfolioCost(pos, profiles);
    expect(c.yearly).toBeCloseTo(1.5);
    expect(c.ter).toBeCloseTo(1.5 / 900);
    expect(c.missing).toEqual(['C']);
  });
});

describe('sectorExposure', () => {
  it('splits each fund by its sectors, scaled to 1, and keeps the unknown apart', () => {
    const profiles = new Map<string, FundProfile>([
      [
        'A',
        {
          ter: null,
          sectors: [
            ['technology', 0.25],
            ['healthcare', 0.25],
          ],
        },
      ],
      [
        'B',
        {
          ter: null,
          sectors: [
            ['technology', 0.9],
            ['made_up', 0.1],
          ],
        },
      ],
    ]);
    const e = sectorExposure(pos, profiles);
    expect(e.sectors.map((s) => s.sector)).toEqual(['technology', 'healthcare']);
    expect(e.sectors[0]!.value).toBeCloseTo(600);
    expect(e.sectors[0]!.share).toBeCloseTo(600 / 900);
    expect(e.unknown).toBe(100);
    expect(e.unknownFunds).toEqual(['C']);
  });
});
