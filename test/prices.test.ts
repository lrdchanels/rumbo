// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { type Day, day, iso, monthKey } from '../src/lib/dates';
import { htmlRows, importStatements } from '../src/lib/import';
import { normalise } from '../src/lib/movements';
import {
  benchmarkSeries,
  type DaySeries,
  emptyCache,
  history,
  join,
  onCalendar,
  type QuoteSource,
} from '../src/lib/prices';
import {
  drawdown,
  drawdownStats,
  index,
  monthlyReturns,
  monthlyTable,
  rebase,
  yearlyReturns,
} from '../src/lib/series';

const today = day('2025-01-10');
const series = (from: string, values: number[]): DaySeries => ({
  d: values.map((_, i) => day(from) + i),
  v: values,
});

/** Fake Yahoo: ticker → series (and currency); counts the calls. */
function fakeYahoo(
  data: Record<string, DaySeries & { currency?: string }>,
  search: Record<string, string[]> = {},
) {
  const calls: string[] = [];
  const src: QuoteSource & { calls: string[] } = {
    calls,
    async history(ticker: string, from: Day) {
      calls.push(ticker);
      const s = data[ticker];
      if (!s) return null;
      const i = s.d.findIndex((d) => d >= from);
      return i < 0 ? null : { d: s.d.slice(i), v: s.v.slice(i), currency: s.currency ?? 'EUR' };
    },
    async search(q: string) {
      return (search[q] ?? []).map((symbol) => ({ symbol }));
    },
  };
  return src;
}

const mov = normalise([
  { day: '2025-01-02', isin: 'A', name: 'Fondo A', units: 10, amount: 100 },
  { day: '2025-01-02', isin: 'U', name: 'Acción USD', units: 1, amount: 90 },
  { day: '2025-01-03', isin: 'M', name: 'Sin Yahoo', units: 1, amount: 50 },
  { day: '2025-01-03', isin: 'C', name: 'Nada', units: 2, amount: 40 },
]);
const lastOf = (a: Float64Array | undefined) => a?.[a.length - 1];

describe('Prices', () => {
  it('resolves by ticker, by search, by hand and at cost; converts currencies', async () => {
    const yahoo = fakeYahoo(
      {
        'TA.F': series('2025-01-01', [10, 10, 11, 11, 11, 12, 12, 12, 12, 12]),
        USX: { ...series('2025-01-01', Array(10).fill(100)), currency: 'USD' },
        'USDEUR=X': series('2024-12-01', Array(41).fill(0.9)),
      },
      { U: ['USX'] },
    );
    const cache = emptyCache();
    const r = await history(mov, {
      funds: { A: { ticker: 'TA.F' } },
      manual: [{ day: day('2025-01-03'), isin: 'M', nav: 55 }],
      cache,
      yahoo,
      today,
    });
    const by = Object.fromEntries(r.resolved.map((x) => [x.isin, x]));
    expect(by.A!.source).toBe('yahoo');
    expect(by.U).toMatchObject({ source: 'yahoo', ticker: 'USX', currency: 'USD' });
    expect(by.M!.source).toBe('manual');
    expect(by.C!.source).toBe('cost');
    expect(r.unquoted).toEqual(['C', 'M']);
    expect(lastOf(r.prices.cols.get('A'))).toBe(12);
    expect(lastOf(r.prices.cols.get('U'))).toBeCloseTo(90);
    expect(lastOf(r.prices.cols.get('C'))).toBe(20);
    expect(r.prices.cols.get('M')![0]).toBe(55); // before the first data, the first one

    // Same day: nothing is asked to Yahoo again.
    yahoo.calls.length = 0;
    await history(mov, { funds: { A: { ticker: 'TA.F' } }, manual: [], cache, yahoo, today });
    expect(yahoo.calls.filter((t) => t !== 'M' && t !== 'C')).toEqual([]);

    // «Update prices» does force the download.
    await history(mov, { funds: { A: { ticker: 'TA.F' } }, manual: [], cache, yahoo, today, force: true });
    expect(yahoo.calls).toContain('TA.F');
  });

  it('changing the ticker in Settings looks it up again despite the cache', async () => {
    const yahoo = fakeYahoo({
      T1: series('2025-01-01', Array(10).fill(10)),
      T2: series('2025-01-01', Array(10).fill(20)),
    });
    const cache = emptyCache();
    const m = mov.filter((o) => o.isin === 'A');
    await history(m, { funds: { A: { ticker: 'T1' } }, cache, yahoo, today });
    const r = await history(m, { funds: { A: { ticker: 'T2' } }, cache, yahoo, today });
    expect(lastOf(r.prices.cols.get('A'))).toBe(20);
  });

  it('a dead line with an open position is discarded', async () => {
    const yahoo = fakeYahoo({
      OLD: series('2024-10-01', [10, 10]),
      A: series('2025-01-01', Array(10).fill(15)),
    });
    const r = await history(
      mov.filter((o) => o.isin === 'A'),
      { funds: { A: { ticker: 'OLD' } }, cache: emptyCache(), yahoo, today },
    );
    expect(r.resolved[0]!.ticker).toBe('A');
  });

  it('with only the cache it asks nothing of Yahoo and leaves the cache alone', async () => {
    const yahoo = fakeYahoo({ 'TA.F': series('2025-01-01', Array(10).fill(10)) });
    const cache = emptyCache();
    const m = mov.filter((o) => o.isin === 'A' || o.isin === 'C');
    // Nothing stored: incomplete.
    let r = await history(m, { funds: { A: { ticker: 'TA.F' } }, cache, yahoo, today, cacheOnly: true });
    expect(r.complete).toBe(false);
    expect(yahoo.calls).toEqual([]);
    expect(cache.meta).toEqual({});
    // Everything stored (even from another day): complete and offline.
    await history(m, { funds: { A: { ticker: 'TA.F' } }, cache, yahoo, today });
    yahoo.calls.length = 0;
    r = await history(m, {
      funds: { A: { ticker: 'TA.F' } },
      cache,
      yahoo,
      today: today + 3,
      cacheOnly: true,
    });
    expect(r.complete).toBe(true);
    expect(yahoo.calls).toEqual([]);
    expect(lastOf(r.prices.cols.get('A'))).toBe(10);
  });

  it('does not use search when the configured ticker works', async () => {
    const yahoo = fakeYahoo({ 'TA.F': series('2025-01-01', Array(10).fill(10)) });
    let searches = 0;
    const search = yahoo.search;
    yahoo.search = (q) => {
      searches++;
      return search(q);
    };
    await history(
      mov.filter((o) => o.isin === 'A'),
      { funds: { A: { ticker: 'TA.F' } }, cache: emptyCache(), yahoo, today },
    );
    expect(searches).toBe(0);
  });

  it('a series in dollars is never stored as euros when the exchange rate fails', async () => {
    const data: Record<string, DaySeries & { currency?: string }> = {
      USX: { ...series('2025-01-01', Array(20).fill(100)), currency: 'USD' },
    };
    const yahoo = fakeYahoo(data);
    const cache = emptyCache();
    const m = mov.filter((o) => o.isin === 'U');
    const opts = { funds: { U: { ticker: 'USX' } }, cache, yahoo };
    // No rate: nothing stored, and no «no quote» note that would skip Yahoo for a week.
    await history(m, { ...opts, today });
    expect(cache.series.U).toBeUndefined();
    expect(cache.meta.U).toBeUndefined();
    // With the rate the series is converted.
    data['USDEUR=X'] = series('2024-12-01', Array(50).fill(0.9));
    let r = await history(m, { ...opts, today, force: true });
    expect(lastOf(r.prices.cols.get('U'))).toBeCloseTo(90);
    // The rate fails again on an update: the stored euros are kept as they are.
    delete data['USDEUR=X'];
    delete cache.series['USDEUR=X'];
    r = await history(m, { ...opts, today: today + 5, force: true });
    expect(cache.series.U!.v.every((v) => Math.abs(v - 90) < 1e-9)).toBe(true);
    expect(lastOf(r.prices.cols.get('U'))).toBeCloseTo(90);
  });

  it('benchmark on the calendar', async () => {
    const yahoo = fakeYahoo({ IDX: series('2024-12-30', [1, 2, 3, 4, 5]) });
    const s = await benchmarkSeries(
      'IDX',
      { d0: day('2025-01-01'), n: 5 },
      { cache: emptyCache(), yahoo, today },
    );
    expect([...s!]).toEqual([3, 4, 5, 5, 5]);
  });

  it('join and on calendar', () => {
    const u = join(series('2025-01-02', [9, 9]), series('2025-01-01', [1, 1, 1, 1]));
    expect(u.v).toEqual([1, 9, 9, 1]);
    expect([...onCalendar(series('2025-01-03', [5]), { d0: day('2025-01-01'), n: 4 })]).toEqual([5, 5, 5, 5]);
  });
});

describe('Evolution by period', () => {
  it('rebases the index to 100 at the start of the period', () => {
    const idx = Float64Array.from([100, 110, 121, 133.1]);
    expect([...rebase(idx, 2)].map((x) => +x.toFixed(6))).toEqual([100, 110, 121]);
    expect([...rebase(idx, 0)].map((x) => +x.toFixed(6))).toEqual([100, 110, 121, 133.1]);
  });

  it('the heat map has the same months as the monthly return', () => {
    const cal = { d0: day('2024-11-15'), n: 90 };
    const daily = Float64Array.from({ length: cal.n }, (_, i) => ((i % 7) - 3) / 1000);
    const monthly = monthlyReturns(daily, cal);
    const yearly = yearlyReturns(monthly);
    const t = monthlyTable(monthly, yearly);
    expect(t.map((f) => f.year)).toEqual([2025, 2024]);
    expect(t[1]!.months.slice(0, 10).every(Number.isNaN)).toBe(true);
    monthly.months.forEach((k, i) => {
      const row = t.find((f) => f.year === Math.floor(k / 12))!;
      expect(row.months[k % 12]).toBe(monthly.v[i]);
    });
    expect(t[0]!.total).toBe(yearly.v[yearly.years.indexOf(2025)]);
    expect(monthKey(cal.d0 + cal.n - 1) % 12).toBe(1); // reaches February 2025
    expect(index(daily).length).toBe(cal.n);
  });
});

// The Inversis statement is HTML with the header on two rows and merged cells.
const STATEMENT = `<html><body><table border="1">
  <TR>
    <th colspan="2">Fechas</th><th rowspan="2">Operación</th><th rowspan="2">Mercado</th><th rowspan="2">Operación</th>
    <th rowspan="2">ISIN</th><th rowspan="2">Valor</th><th rowspan="2">Títulos/NOMINAL</th><th rowspan="2">Divisa</th>
    <th rowspan="2">Precio Neto</th><th rowspan="2">Importe neto</th>
  </TR>
  <tr><th>Operación</th><th>Liquidación</th></TR>
  <tr><td>2025-06-04&nbsp;</td><td>2025-06-05&nbsp;</td><td> 1</td><td>FONDOS EXTRANJEROS</td><td>SUSCRIPCION</td>
    <td>XX0000000001</td><td>FONDO UNO</td><td x:num="10.50000000">10.50000000</td><td>EUR</td><td x:num="9.5">9.5</td><td x:num="99.75">99.75</td></tr>
  <tr><td>2025-06-10&nbsp;</td><td>2025-06-11&nbsp;</td><td> 2</td><td>FONDOS EXTRANJEROS</td><td>REEMB.POR TRASPASO I</td>
    <td>XX0000000001</td><td>FONDO UNO</td><td x:num="4">4.00000000</td><td>EUR</td><td x:num="10">10</td><td x:num="40">40.00</td></tr>
  <tr><td>2025-06-10&nbsp;</td><td>2025-06-11&nbsp;</td><td> 3</td><td>VALORES</td><td>BLOQUEO IICS</td>
    <td>XX0000000001</td><td>FONDO UNO</td><td x:num="6">6</td><td>EUR</td><td x:num="0">0</td><td x:num="0">0</td></tr>
</table></body></html>`;

describe('Inversis HTML statement', () => {
  it('expands the merged header cells like pandas', () => {
    const rows = htmlRows(STATEMENT);
    expect(rows[0]!.slice(0, 3)).toEqual(['Fechas', 'Fechas', 'Operación']);
    expect(rows[1]!.slice(0, 6)).toEqual([
      'Operación',
      'Liquidación',
      'Operación',
      'Mercado',
      'Operación',
      'ISIN',
    ]);
    expect(rows[2]![7]).toBe('10.50000000');
  });

  it('imports dates, types, signs and transfers', () => {
    const { movements, prices } = importStatements([htmlRows(STATEMENT)]);
    expect(movements.map((o) => [iso(o.day), o.units, o.amount, o.transfer])).toEqual([
      ['2025-06-04', 10.5, 99.75, false],
      ['2025-06-10', -4, -40, true],
    ]);
    expect(prices).toHaveLength(2);
  });
});

describe('drawdown stats', () => {
  it('finds the worst fall, its peak and its recovery', () => {
    const dd = drawdown([100, 110, 99, 88, 95, 110, 120, 114]);
    const st = drawdownStats(dd);
    expect(st.worst).toBeCloseTo(-0.2, 10);
    expect(st.worstAt).toBe(3);
    expect(st.peakAt).toBe(1);
    expect(st.recoveredAt).toBe(5);
    expect(st.underSince).toBe(6);
  });

  it('reports no recovery and no time under water when there is none', () => {
    expect(drawdownStats(drawdown([100, 90, 80, 85])).recoveredAt).toBeNull();
    expect(drawdownStats(drawdown([100, 90, 80, 85])).underSince).toBe(0);
    expect(drawdownStats(drawdown([100, 101, 102])).underSince).toBeNull();
  });
});
