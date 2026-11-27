// Annualised internal rate of return (XIRR) by bisection.

import type { Day } from './dates';

/**
 * IRR of some movements (a positive amount is money leaving your pocket) plus the current value
 * received on `today`. NaN when the sign does not change in the interval.
 */
export function irr(mov: readonly { day: Day; amount: number }[], currentValue: number, today: Day): number {
  if (!mov.length) return NaN;
  const days = mov.map((o) => o.day).concat(today);
  const amounts = mov.map((o) => -o.amount).concat(currentValue);
  const d0 = Math.min(...days);
  return bisection(
    days.map((d) => (d - d0) / 365),
    amounts,
  );
}

function npv(rate: number, years: number[], amounts: number[]): number {
  let s = 0;
  for (let i = 0; i < years.length; i++) s += amounts[i]! / (1 + rate) ** years[i]!;
  return s;
}

function bisection(years: number[], amounts: number[]): number {
  let low = -0.99;
  let high = 10;
  let vLow = npv(low, years, amounts);
  if (vLow * npv(high, years, amounts) > 0) return NaN;
  for (let k = 0; k < 200 && high - low > 1e-12; k++) {
    const mid = (low + high) / 2;
    const vMid = npv(mid, years, amounts);
    if (vLow * vMid <= 0) high = mid;
    else {
      low = mid;
      vLow = vMid;
    }
  }
  return (low + high) / 2;
}
