import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import { normalise } from '../src/lib/movements';
import { pairTransfers, taxReport, yearSummary } from '../src/lib/tax';

type Row = [string, string, number, number, boolean?];
const mov = (rows: Row[]) =>
  normalise(
    rows.map(([d, isin, units, amount, transfer = false]) => ({
      day: d,
      isin,
      name: `Fondo ${isin}`,
      units,
      amount,
      transfer,
    })),
  );

describe('Tax report', () => {
  it('a transfer is not taxed and the destination inherits cost and date', () => {
    const m = mov([
      ['2020-01-10', 'A', 10, 1000],
      ['2023-05-02', 'A', -10, -1500, true], // leaves by transfer with a 500 € gain
      ['2023-05-05', 'B', 30, 1500, true], // arrives at B
      ['2025-03-01', 'B', -30, -1800], // real sale
    ]);
    const rep = taxReport(m);
    expect(rep.warnings).toEqual([]);
    expect(rep.sales).toHaveLength(1);
    const v = rep.sales[0]!;
    expect(v.isin).toBe('B');
    expect(v.buyDay).toBe(day('2020-01-10'));
    expect(v.cost).toBeCloseTo(1000);
    expect(v.result).toBeCloseTo(800);
    expect(yearSummary(rep, 2023).sales).toHaveLength(0);
    expect(yearSummary(rep, 2025).net).toBeCloseTo(800);
  });

  it('a transfer carries lots of several dates and they are sold by source FIFO', () => {
    const m = mov([
      ['2020-01-01', 'A', 10, 100], // 10 €/unit
      ['2021-01-01', 'A', 10, 200], // 20 €/unit
      ['2022-01-01', 'B', 5, 500], // direct buy in B, after A's lots
      ['2023-01-02', 'A', -20, -400, true],
      ['2023-01-03', 'B', 4, 400, true],
      ['2024-06-01', 'B', -3, -300], // sells the 2 of the 2020 lot and 1 of the 2021 one
    ]);
    const rep = taxReport(m);
    expect(rep.sales.map((v) => v.buyDay)).toEqual([day('2020-01-01'), day('2021-01-01')]);
    expect(rep.sales[0]!.units).toBeCloseTo(2);
    expect(rep.sales[0]!.cost).toBeCloseTo(100);
    expect(rep.sales[1]!.cost).toBeCloseTo(100);
  });

  it('normal sales are taxed (FIFO)', () => {
    const m = mov([
      ['2024-01-01', 'E', 10, 1000],
      ['2024-02-01', 'E', 10, 1200],
      ['2025-03-01', 'E', -15, -1650],
    ]);
    const r = yearSummary(taxReport(m), 2025);
    // Each lot is its own disposal: +100 from the first and −50 from half of the second.
    expect(r.gains).toBeCloseTo(100);
    expect(r.losses).toBeCloseTo(-50);
    expect(r.net).toBeCloseTo(1650 - 1000 - 600);
  });

  it('a loss with a repurchase within the window is deferred', () => {
    const fund = mov([
      ['2024-01-01', 'A', 10, 1000],
      ['2025-03-01', 'A', -10, -800], // loss of 200
      ['2025-09-01', 'A', 5, 400], // repurchase 6 months later: a fund has 1 year
    ]);
    // 5 of the 10 sold are bought back: half the loss is deferred.
    let r = yearSummary(taxReport(fund), 2025);
    expect(r.deferred).toBeCloseTo(-100);
    expect(r.losses).toBeCloseTo(-100);
    expect(r.sales[0]!.isDeferred).toBe(true);

    // An ETF has only 2 months: after 6 months the loss counts.
    r = yearSummary(
      taxReport(fund, () => true),
      2025,
    );
    expect(r.losses).toBeCloseTo(-200);
    expect(r.deferred).toBe(0);
  });

  it('the purchase being sold does not count as a repurchase', () => {
    const r = yearSummary(
      taxReport(
        mov([
          ['2025-01-10', 'A', 10, 1000],
          ['2025-03-01', 'A', -10, -800],
        ]),
      ),
      2025,
    );
    expect(r.losses).toBeCloseTo(-200);
    expect(r.deferred).toBe(0);
  });

  it('earlier purchases still held defer the loss', () => {
    const r = yearSummary(
      taxReport(
        mov([
          ['2024-01-10', 'A', 10, 1000],
          ['2025-02-01', 'A', 4, 320], // still held after the sale (FIFO sells the 2024 lot)
          ['2025-03-01', 'A', -10, -800], // loss of 200
        ]),
      ),
      2025,
    );
    expect(r.deferred).toBeCloseTo(-80);
    expect(r.losses).toBeCloseTo(-120);
  });

  it('one repurchase does not defer two sales', () => {
    const r = yearSummary(
      taxReport(
        mov([
          ['2024-01-10', 'A', 20, 2000],
          ['2025-03-01', 'A', -10, -800],
          ['2025-03-05', 'A', -10, -800],
          ['2025-04-01', 'A', 10, 800],
        ]),
      ),
      2025,
    );
    expect(r.deferred).toBeCloseTo(-200);
    expect(r.losses).toBeCloseTo(-200);
  });

  it('a deferred loss is released when the units bought back are sold', () => {
    const rep = taxReport(
      mov([
        ['2024-01-01', 'A', 10, 1000],
        ['2025-03-01', 'A', -10, -800], // loss of 200
        ['2025-09-01', 'A', 5, 400], // defers half of it
        ['2026-11-01', 'A', -5, -450], // gain of 50 and the 100 deferred
      ]),
    );
    const y25 = yearSummary(rep, 2025);
    const y26 = yearSummary(rep, 2026);
    expect(y25.deferred).toBeCloseTo(-100);
    expect(y26.released).toBeCloseTo(-100);
    expect(y26.gains).toBeCloseTo(50);
    expect(y26.net).toBeCloseTo(-50);
    // Over the years the whole loss counts once.
    expect(y25.net + y26.net).toBeCloseTo(-200 + 50);
  });

  it('a deferral held by earlier units is released in proportion to what is sold', () => {
    const rep = taxReport(
      mov([
        ['2024-01-10', 'A', 10, 1000],
        ['2025-02-01', 'A', 4, 320], // held after the sale: defers 80
        ['2025-03-01', 'A', -10, -800], // loss of 200
        ['2026-06-01', 'A', -2, -160], // half of the 4: releases 40
        ['2026-09-01', 'A', -2, -160], // the other half: 40 more
      ]),
    );
    expect(yearSummary(rep, 2025).deferred).toBeCloseTo(-80);
    expect(yearSummary(rep, 2026).released).toBeCloseTo(-80);
    expect(rep.sales.filter((v) => v.year === 2026).map((v) => v.released)).toEqual([
      expect.closeTo(-40),
      expect.closeTo(-40),
    ]);
  });

  it('a deferral follows the units bought back through a transfer', () => {
    const rep = taxReport(
      mov([
        ['2024-01-01', 'A', 10, 1000],
        ['2025-03-01', 'A', -10, -800], // loss of 200
        ['2025-04-01', 'A', 10, 800], // defers all of it
        ['2025-06-02', 'A', -10, -800, true],
        ['2025-06-04', 'B', 20, 800, true],
        ['2026-02-01', 'B', -20, -900], // gain of 100 over the inherited cost, and the 200
      ]),
    );
    expect(rep.warnings).toEqual([]);
    expect(yearSummary(rep, 2025).net).toBeCloseTo(0);
    const y26 = yearSummary(rep, 2026);
    expect(y26.released).toBeCloseTo(-200);
    expect(y26.net).toBeCloseTo(-100);
  });

  it('a repurchase that deferred a loss does not defer another one', () => {
    const rep = taxReport(
      mov([
        ['2024-01-01', 'A', 20, 2000],
        ['2025-03-01', 'A', -10, -800], // loss of 200
        ['2025-04-01', 'A', 10, 800], // defers it
        ['2025-05-01', 'A', -10, -800], // FIFO: the other 2024 units, loss of 200
      ]),
    );
    // The April units are still held, but they already defer the first loss.
    const r = yearSummary(rep, 2025);
    expect(r.deferred).toBeCloseTo(-200);
    expect(r.losses).toBeCloseTo(-200);
  });

  it('an unpaired transfer is treated as a sale and warns', () => {
    const m = mov([
      ['2024-01-01', 'A', 10, 1000],
      ['2024-06-01', 'A', -10, -1100, true],
    ]);
    const rep = taxReport(m);
    expect(rep.warnings[0]).toMatchObject({ code: 'outgoingUnpaired', name: 'Fondo A' });
    expect(yearSummary(rep, 2024).gains).toBeCloseTo(100);
  });

  it('pairs an outgoing leg with the per-lot incoming legs of its destination', () => {
    // As Inversis records it: the arrival is split in one incoming leg per source lot.
    const m = mov([
      ['2024-01-01', 'A', -10, -1000, true],
      ['2024-01-01', 'C', -10, -500, true],
      ['2024-01-04', 'B', 12, 300, true],
      ['2024-01-04', 'B', 8, 200, true],
      ['2024-01-05', 'D', 20, 1000.5, true],
      ['2024-03-01', 'E', 1, 100, true], // out of the window: comes from another broker
    ]);
    const { groups, unpaired } = pairTransfers(m);
    const pairs = Object.fromEntries(
      groups.map((g) => [g.outgoing.map((x) => x.isin).join(), g.incoming.map((x) => x.isin).join()]),
    );
    expect(pairs).toEqual({ A: 'D', C: 'B,B' });
    expect(unpaired.map((o) => o.isin)).toEqual(['E']);
  });

  it('two outgoing legs ending in one incoming leg', () => {
    const m = mov([
      ['2024-01-02', 'A', -10, -300, true],
      ['2024-01-02', 'C', -10, -200, true],
      ['2024-01-05', 'B', 50, 500, true],
    ]);
    const { groups, unpaired } = pairTransfers(m);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.outgoing).toHaveLength(2);
    expect(unpaired).toHaveLength(0);
  });

  it('a transfer split by lots keeps the total cost and the dates', () => {
    const m = mov([
      ['2020-01-01', 'A', 10, 100],
      ['2021-01-01', 'A', 10, 300],
      ['2023-01-02', 'A', -20, -600, true], // worth 600, cost 400
      ['2023-01-04', 'B', 4, 240, true], // two incoming legs, one per lot
      ['2023-01-04', 'B', 6, 360, true],
      ['2024-06-01', 'B', -10, -700],
    ]);
    const rep = taxReport(m);
    expect(rep.warnings).toEqual([]);
    const cost = rep.sales.reduce((s, v) => s + v.cost, 0);
    expect(cost).toBeCloseTo(400);
    expect(yearSummary(rep, 2024).net).toBeCloseTo(300);
    expect(new Set(rep.sales.map((v) => v.buyDay))).toEqual(new Set([day('2020-01-01'), day('2021-01-01')]));
  });

  it('a whole block beats a subset that adds up by chance', () => {
    // A's outgoing leg (223.02) goes to B in two lots; C receives D's in many small lots, and
    // three of them also add up to ~223. A must not take them.
    const m = mov([
      ['2025-11-12', 'A', -17, -223.02, true],
      ['2025-11-14', 'B', 0.47, 169.07, true],
      ['2025-11-14', 'B', 0.15, 53.95, true],
      ['2025-11-25', 'D', -80, -450.11, true],
      ['2025-12-02', 'C', 9, 217.61, true],
      ['2025-12-02', 'C', 1, 2.7, true],
      ['2025-12-02', 'C', 1, 2.73, true],
      ['2025-12-02', 'C', 8, 227.07, true],
    ]);
    const { groups, unpaired } = pairTransfers(m);
    expect(unpaired).toHaveLength(0);
    const dest = Object.fromEntries(
      groups.map((g) => [g.outgoing[0]!.isin, [...new Set(g.incoming.map((e) => e.isin))].join()]),
    );
    expect(dest).toEqual({ A: 'B', D: 'C' });
  });
});
