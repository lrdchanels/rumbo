import { describe, expect, it } from 'vitest';
import { day, monthKey } from '../src/lib/dates';
import { savingsPace } from '../src/lib/series';

describe('savingsPace', () => {
  const k = (s: string) => monthKey(day(s));
  const monthly = {
    months: [k('2025-11-01'), k('2025-12-01'), k('2026-01-01'), k('2026-02-01'), k('2026-03-01')],
    v: [500, 700, 600, -100, 400],
  };

  it('adds up this year and measures it against the monthly target to date', () => {
    const p = savingsPace(monthly, day('2026-03-18'), 500);
    expect(p.year).toBe(2026);
    expect(p.contributed).toBe(900);
    expect(p.expected).toBe(1500);
    expect(p.target).toBe(6000);
    expect(p.previous).toEqual([{ year: 2025, total: 1200 }]);
  });

  it('with no target only adds up', () => {
    const p = savingsPace(monthly, day('2026-12-01'), 0);
    expect([p.expected, p.target]).toEqual([0, 0]);
  });
});
