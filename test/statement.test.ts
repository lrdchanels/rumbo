import { describe, expect, it } from 'vitest';
import { day } from '../src/lib/dates';
import { type Movement, oldStatement } from '../src/lib/movements';

const buy = (d: string, transfer = false): Movement => ({
  day: day(d),
  isin: 'A',
  name: 'A',
  units: 1,
  amount: 100,
  transfer,
});

describe('oldStatement', () => {
  const monthly = [buy('2026-08-03'), buy('2026-09-02'), buy('2026-10-01')];

  it('asks a monthly contributor once the last operation is over 35 days old', () => {
    expect(oldStatement(monthly, day('2026-11-05'))).toBeNull();
    expect(oldStatement(monthly, day('2026-11-06'))).toBe(day('2026-10-01'));
  });

  it('never asks someone who does not contribute every month', () => {
    expect(oldStatement([buy('2026-06-03'), buy('2026-10-01')], day('2026-12-18'))).toBeNull();
    // Transfers are not contributions.
    const transfers = [buy('2026-08-03', true), buy('2026-09-02', true), buy('2026-10-01')];
    expect(oldStatement(transfers, day('2026-12-18'))).toBeNull();
    expect(oldStatement([], day('2026-12-18'))).toBeNull();
  });
});
