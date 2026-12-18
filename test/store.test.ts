import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP } from '../src/app.config';
import { day } from '../src/lib/dates';
import type { Movement } from '../src/lib/movements';
import { platform, STORE_KEYS } from '../src/platform';
import { InvalidBackupError, NewerVersionError, store } from '../src/store';
import { Doc, InvalidDocumentError, mergeDefaults } from '../src/store/doc';

beforeEach(async () => {
  localStorage.clear();
  store.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mergeDefaults', () => {
  it('fills missing fields deeply; arrays and values from the saved data win', () => {
    const defaults = { a: 1, nested: { x: true, y: 'y' }, list: [1, 2] };
    expect(mergeDefaults(defaults, { nested: { x: false }, list: [] })).toEqual({
      a: 1,
      nested: { x: false, y: 'y' },
      list: [],
    });
  });

  it('ignores keys that would reach the prototype chain', () => {
    const saved = JSON.parse('{"__proto__": {"polluted": true}, "nested": {"constructor": {"x": 1}}}');
    const out = mergeDefaults({ nested: { a: 1 } }, saved) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(out.nested).toEqual({ a: 1 });
  });
});

describe('Doc', () => {
  const doc = () =>
    new Doc<{ name: string; tags: string[] }>({
      key: 'movimientos',
      version: 3,
      defaults: () => ({ name: '', tags: [] }),
      migrations: {
        1: (old) => ({ name: old.title }),
        2: (old) => ({ ...old, tags: ['migrated'] }),
      },
    });

  it('uses defaults when nothing is stored', () => {
    expect(doc().hydrate(null)).toEqual({ name: '', tags: [] });
  });

  it('runs every migration from the stored version', () => {
    expect(doc().hydrate({ version: 1, value: { title: 'old' } })).toEqual({
      name: 'old',
      tags: ['migrated'],
    });
    expect(doc().hydrate({ version: 2, value: { name: 'n' } })).toEqual({ name: 'n', tags: ['migrated'] });
  });

  it('undoes a change when saving fails', async () => {
    const d = doc();
    vi.spyOn(platform, 'write').mockRejectedValueOnce(new Error('disk full'));
    await expect(
      d.update((v) => {
        v.name = 'lost';
      }),
    ).rejects.toThrow('disk full');
    expect(d.value.name).toBe('');
  });

  it('never saves a value it could not load back', async () => {
    const d = new Doc<{ n: number }>({
      key: 'movimientos',
      version: 1,
      defaults: () => ({ n: 0 }),
      validate: (v) => Number.isFinite(v.n),
    });
    const write = vi.spyOn(platform, 'write');
    await expect(
      d.update((v) => {
        v.n = Number.NaN;
      }),
    ).rejects.toThrow(InvalidDocumentError);
    expect(d.value.n).toBe(0);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });

  it('refuses data from a newer version', () => {
    expect(() => doc().hydrate({ version: 4, value: {} })).toThrow(NewerVersionError);
  });

  it('saves and loads through the platform', async () => {
    const d = doc();
    d.value.name = 'saved';
    await d.save();
    expect(await platform.read('movimientos')).toEqual({ version: 3, value: { name: 'saved', tags: [] } });
    const other = doc();
    await other.load();
    expect(other.value.name).toBe('saved');
  });
});

const MOV: Movement = {
  day: day('2025-01-02'),
  isin: 'A',
  name: 'Fondo A',
  units: 10,
  amount: 100,
  transfer: false,
};

describe('load', () => {
  it('never overwrites a document it could not read, until a restore', async () => {
    await platform.write('movimientos', { version: 2, value: { movements: [{ day: 'x' }] } });
    await expect(store.load()).rejects.toThrow();
    expect(store.movements.value.movements).toEqual([]);
    await store.movements.update((d) => {
      d.movements = [];
    });
    expect(await platform.read('movimientos')).toEqual({ version: 2, value: { movements: [{ day: 'x' }] } });
    await store.restore(store.backup());
    expect(await platform.read('movimientos')).toEqual({ version: 2, value: { movements: [] } });
  });
});

describe('backup', () => {
  it('round-trips every document but the cache', async () => {
    await store.movements.update((d) => {
      d.movements.push(MOV);
    });
    await store.config.update((c) => {
      c.preferences.theme = 'dark';
    });
    await store.priceCache.update((c) => {
      c.series.X = { d: [1], v: [1] };
    });
    const text = store.backup();
    expect(JSON.parse(text).app).toBe(APP.id);
    expect(Object.keys(JSON.parse(text).docs)).not.toContain('cache_precios');

    store.reset();
    await store.restore(text);
    expect(store.movements.value.movements).toEqual([MOV]);
    expect(store.config.value.preferences.theme).toBe('dark');
    expect(await platform.read('config')).toMatchObject({ value: { preferences: { theme: 'dark' } } });
  });

  it('rejects other files without touching the current state', async () => {
    await store.movements.update((d) => {
      d.movements.push(MOV);
    });
    await expect(store.restore('not json')).rejects.toThrow(InvalidBackupError);
    await expect(store.restore(JSON.stringify({ app: 'other', docs: {} }))).rejects.toThrow(
      InvalidBackupError,
    );
    await expect(
      store.restore(JSON.stringify({ app: APP.id, docs: { movimientos: { version: 99, value: {} } } })),
    ).rejects.toThrow(NewerVersionError);
    expect(store.movements.value.movements[0]?.name).toBe('Fondo A');
  });

  it('rejects documents the settings UI could never produce, and impossible versions', async () => {
    const backup = (docs: Record<string, unknown>) => JSON.stringify({ app: APP.id, format: 2, docs });
    // An unknown locale used to be saved and then broke every t() call on the next launch.
    await expect(
      store.restore(backup({ config: { version: 2, value: { preferences: { locale: 'xx' } } } })),
    ).rejects.toThrow(InvalidBackupError);
    await expect(
      store.restore(backup({ movimientos: { version: 2, value: { movements: [{ day: 'x', isin: 1 }] } } })),
    ).rejects.toThrow(InvalidBackupError);
    await expect(store.restore(backup({ movimientos: { version: -1e15, value: {} } }))).rejects.toThrow(
      InvalidBackupError,
    );
    expect(await platform.read('config')).toBeNull();
  });
});

describe('FIRE config', () => {
  it('version 2 with buckets becomes the yearly share: bucket 0 stays out, the rest in', async () => {
    const v2fire = {
      net: 2000,
      rate: 3,
      ceiling: 3,
      maxRate: 4.5,
      contribution: 500,
      ret: 7,
      inflation: 2,
      birthYear: 0,
      cashYears: 1,
      bondYears: 5,
      drawdownLimit: 15,
      cashReturn: 2,
      bondReturn: 3,
      horizon: 60,
      equityHaircut: 1.5,
      compareYears: [4, 5, 6],
      taxBrackets: [{ upTo: null, rate: 20 }],
      wealthExempt: 700_000,
      wealthRate: 0,
      allowance: 5550,
      buckets: { OUT: 0, CASH: 1, EQ: 3 },
      start: { day: 20_000, capital: 1000, fireMonth: 12, values: [100, 0, 900] },
    };
    await platform.write('config', { version: 2, value: { fire: v2fire } });
    await store.load();
    const f = store.config.value.fire;
    expect(f.excluded).toEqual(['OUT']);
    // Added later with a default: loads as not given.
    expect(f.fixed).toBe(0);
    expect(f).toMatchObject({ net: 2000, rate: 3, contribution: 500, horizon: 60 });
    expect(f.taxBrackets).toEqual([{ upTo: null, rate: 20 }]);
    for (const k of [
      'ceiling',
      'maxRate',
      'cashYears',
      'bondYears',
      'drawdownLimit',
      'cashReturn',
      'bondReturn',
      'compareYears',
      'buckets',
    ])
      expect(f).not.toHaveProperty(k);
    // The pace was measured with money in the cash bucket: it starts again.
    expect(f.start).toBeNull();
  });

  it('keeps a start measured with everything in equity, without its bucket values', async () => {
    const start = { day: 20_000, capital: 1000, fireMonth: 12, values: [0, 0, 1000] };
    await platform.write('config', { version: 2, value: { fire: { net: 1000, buckets: {}, start } } });
    await store.load();
    expect(store.config.value.fire.start).toEqual({ day: 20_000, capital: 1000, fireMonth: 12 });
    expect(store.config.value.fire.excluded).toEqual([]);
  });
});

// Files exactly as Rumbo 0.2 wrote them (no envelope, Spanish names, ISO dates).
const V1_CONFIG = {
  version: 1,
  plan: [
    {
      grupo: 'Indexado',
      clase: 'Mundial',
      tipo: 'plan',
      activo: 'fondo',
      objetivo: 100,
      isins: ['IE00B03HD191', 'IE00B03HD316'],
      divisa: {
        cubierto: 'IE00B03HD316',
        sinCubrir: 'IE00B03HD191',
        par: 'EURUSD=X',
        corte: 1.1,
        aCubierto: 1.05,
        aSinCubrir: 1.15,
      },
    },
    {
      grupo: 'Fijas',
      clase: 'Coche',
      tipo: 'fija',
      activo: 'etf',
      objetivo: 200,
      isins: ['X'],
      divisa: null,
    },
  ],
  fondos: { IE00B03HD191: { ticker: '0P00000WLG.F', nombre: 'Vanguard Global' } },
  ordenes: { comisionEtf: 0.002, minimoEtf: 500 },
  benchmark: { ticker: '^GSPC', nombre: 'S&P 500' },
  preferencias: { tema: 'oscuro', privado: true, actualizaciones: false },
};
const V1_MOVEMENTS = [
  {
    fecha: '2025-01-02',
    isin: 'IE00B03HD191',
    nombre: 'VANGUARD',
    participaciones: 1.5,
    importe: 60,
    traspaso: false,
  },
  {
    fecha: '2025-02-03',
    isin: 'IE00B03HD191',
    nombre: 'VANGUARD',
    participaciones: -0.5,
    importe: -21,
    traspaso: true,
  },
];
const V1_PRICES = [{ fecha: '2025-01-02', isin: 'IE00B03HD191', vl: 40 }];
const V1_CACHE = {
  series: { IE00B03HD191: { d: [20090, 20091], v: [40, 41] } },
  meta: {
    IE00B03HD191: { ticker: '0P00000WLG.F', divisa: 'EUR', origen: 'yahoo', actualizado: '2025-01-03' },
    X: { origen: 'coste', actualizado: '2025-01-03' },
  },
};

describe('Rumbo 0.2 data', () => {
  it('loads the files 0.2 left in the data folder', async () => {
    await platform.write('config', V1_CONFIG);
    await platform.write('movimientos', V1_MOVEMENTS);
    await platform.write('precios_operaciones', V1_PRICES);
    await platform.write('cache_precios', V1_CACHE);
    await store.load();

    const c = store.config.value;
    expect(c.preferences).toMatchObject({ theme: 'dark', private: true, updates: false, locale: 'system' });
    expect(c.funds).toEqual([{ isin: 'IE00B03HD191', ticker: '0P00000WLG.F', name: 'Vanguard Global' }]);
    expect(c.plan[0]).toMatchObject({
      group: 'Indexado',
      name: 'Mundial',
      kind: 'plan',
      target: 100,
      asset: 'fund',
    });
    expect(c.plan[0]!.currency).toEqual({
      hedged: 'IE00B03HD316',
      unhedged: 'IE00B03HD191',
      pair: 'EURUSD=X',
      cutoff: 1.1,
      toHedged: 1.05,
      toUnhedged: 1.15,
    });
    expect(c.plan[1]).toMatchObject({ kind: 'fixed', asset: 'etf', currency: null });
    expect(c.orders.etfFee).toBe(0.002);
    expect(c.orders.etfMinimum).toBe(500);
    expect(c.orders.fundMinimum).toBe(10); // default for what 0.2 did not store
    expect(c.benchmark).toEqual({ ticker: '^GSPC', name: 'S&P 500' });

    expect(store.movements.value.movements).toEqual([
      {
        day: day('2025-01-02'),
        isin: 'IE00B03HD191',
        name: 'VANGUARD',
        units: 1.5,
        amount: 60,
        transfer: false,
      },
      {
        day: day('2025-02-03'),
        isin: 'IE00B03HD191',
        name: 'VANGUARD',
        units: -0.5,
        amount: -21,
        transfer: true,
      },
    ]);
    expect(store.tradePrices.value.prices).toEqual([
      { day: day('2025-01-02'), isin: 'IE00B03HD191', nav: 40 },
    ]);
    expect(store.priceCache.value.series.IE00B03HD191).toEqual({ d: [20090, 20091], v: [40, 41] });
    expect(store.priceCache.value.meta.IE00B03HD191).toEqual({
      ticker: '0P00000WLG.F',
      currency: 'EUR',
      source: 'yahoo',
      updated: '2025-01-03',
    });
    expect(store.priceCache.value.meta.X?.source).toBe('cost');

    // Saving writes the new envelope, which loads again unchanged.
    await store.config.save();
    expect(await platform.read('config')).toMatchObject({
      version: 3,
      value: { preferences: { theme: 'dark' } },
    });
    const before = structuredClone(store.config.value);
    await store.config.load();
    expect(store.config.value).toEqual(before);
  });

  it('restores a backup made by 0.2', async () => {
    await store.restore(
      JSON.stringify({
        app: 'rumbo',
        formato: 1,
        exportado: '2025-06-01T10:00:00Z',
        config: V1_CONFIG,
        movimientos: V1_MOVEMENTS,
        preciosOperaciones: V1_PRICES,
      }),
    );
    expect(store.movements.value.movements).toHaveLength(2);
    expect(store.config.value.preferences.theme).toBe('dark');
    expect(store.tradePrices.value.prices).toHaveLength(1);
    expect(await platform.read('movimientos')).toMatchObject({ version: 2 });
  });

  it('the sample portfolio is never saved', async () => {
    store.enterDemo({ config: store.config.value, movements: [MOV] });
    await store.movements.update((d) => {
      d.movements.push(MOV);
    });
    await store.saveCache();
    expect(await platform.read('movimientos')).toBeNull();
    expect(await platform.read('cache_precios')).toBeNull();
    await store.leaveDemo();
    expect(store.movements.value.movements).toEqual([]);
  });
});

describe('storage keys', () => {
  it('match the whitelist in src-tauri/src/storage.rs', () => {
    const rs = readFileSync(resolve(process.cwd(), 'src-tauri/src/storage.rs'), 'utf8');
    const m = /pub const ALLOWED: &\[&str\] = &\[([^\]]*)\]/.exec(rs);
    expect(m, 'ALLOWED not found in storage.rs').toBeTruthy();
    const rust = [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect(rust).toEqual([...STORE_KEYS]);
  });
});
