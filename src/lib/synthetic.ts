// Made-up but stable quote series, for the sample portfolio and for the browser build (which has
// no Yahoo). A seeded random walk that always starts on the same day, so a piece requested from
// another date matches what is already cached.

import type { Day } from './dates';
import type { Quote } from './prices';

const ORIGIN: Day = 14_610; // 2010-01-01

export function syntheticSeries(ticker: string, from: Day, to: Day): Quote {
  let s = [...ticker].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const random = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const d: Day[] = [];
  const v: number[] = [];
  let x = 20 + (s % 200);
  for (let k = Math.min(ORIGIN, from); k <= to; k++) {
    x *= 1 + (random() - 0.48) * 0.02;
    // Weekdays only (day 0 was a Thursday).
    if (k >= from && (k + 4) % 7 < 5) {
      d.push(k);
      v.push(+x.toFixed(4));
    }
  }
  return { d, v, currency: 'EUR' };
}
