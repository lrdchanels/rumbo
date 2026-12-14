// Builds src/lib/history.ts, the yearly real returns the FIRE simulation replays, from Robert
// Shiller's monthly US data as published in https://github.com/datasets/s-and-p-500 (data.csv).
//   node scripts/history.mjs path/to/data.csv > src/lib/history.ts && npm run format
// A year runs from January to January, as in Shiller's own return series. Bonds: a 10-year bond
// bought at par in January and sold as a 9-year bond a year later (the usual reconstruction from
// the long rate). Cash: the long rate minus one point, at least 0 (the file has no bill rates).
import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => l.split(','));
const month = new Map(
  rows.map(([date, , , , cpi, rate, price, dividend]) => [
    date.slice(0, 7),
    { cpi: +cpi, rate: +rate / 100, price: +price, dividend: dividend === '' ? null : +dividend },
  ]),
);
const at = (y, m) => month.get(`${y}-${String(m).padStart(2, '0')}`);

const out = { equity: [], bonds: [], cash: [], inflation: [] };
const first = 1871;
let year = first;
for (; at(year + 1, 1); year++) {
  const months = Array.from({ length: 12 }, (_, i) => at(year, i + 1));
  if (months.some((m) => !m || m.dividend === null)) break;
  const a = at(year, 1);
  const b = at(year + 1, 1);
  const inflation = b.cpi / a.cpi - 1;
  const dividends = months.reduce((s, m) => s + m.dividend / 12, 0);
  const real = (nominal) => (1 + nominal) / (1 + inflation) - 1;
  const left = (1 + b.rate) ** -9;
  out.equity.push((b.price + dividends) / a.price - 1);
  out.bonds.push(real(a.rate + (a.rate / b.rate) * (1 - left) + left - 1));
  out.cash.push(real(Math.max(a.rate - 0.01, 0)));
  out.inflation.push(inflation);
}

const list = (xs) => xs.map((x) => Number(x.toFixed(4))).join(', ');
process.stdout.write(`// Yearly real returns from ${first} to ${year - 1} (January to January), and inflation, built by
// scripts/history.mjs from Robert Shiller's US data (shillerdata.com, via
// github.com/datasets/s-and-p-500). Equity: S&P total return; bonds: a 10-year Treasury rebuilt from
// the long rate; cash: the long rate minus one point. Regenerate it, don't edit it.

export const HISTORY = {
  from: ${first},
  equity: [${list(out.equity)}],
  bonds: [${list(out.bonds)}],
  cash: [${list(out.cash)}],
  inflation: [${list(out.inflation)}],
} as const;
`);
