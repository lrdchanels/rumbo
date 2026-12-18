// The year's summary as a one-page A4 PDF ("by Rumbo"): the figures of lib/annual.ts drawn with
// jsPDF, loaded only when asked for. Colours come from the --paper-* tokens (always light), money
// through money*() so privacy mode hides it here too.

import { APP } from '../app.config';
import { list, t } from '../i18n';
import type { AnnualReport } from '../lib/annual';
import { yearOf } from '../lib/dates';
import {
  date,
  dateMedium,
  fundName,
  money0,
  moneySigned,
  monthNames,
  percent,
  percentSigned,
} from './format';

const W = 210;
const M = 18;
const CW = W - 2 * M;

function paper() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(`--paper-${n}`).trim();
  return {
    text: v('text'),
    text2: v('text-2'),
    line: v('line'),
    accent: v('accent'),
    up: v('up'),
    down: v('down'),
  };
}

/** The standard PDF fonts only have Windows-1252: what Intl writes outside it is replaced. */
const latin = (s: string): string =>
  s
    .replace(/[\u2212\u2012\u2013]/g, '-')
    .replace(/[\u202f\u2009\u2007]/g, ' ')
    .replace(/[^\u0020-\u00ff€•…›‹–—\u2018\u2019\u201c\u201d]/g, '?');

export async function annualPdf(
  r: AnnualReport,
  version: string,
  today: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const c = paper();
  doc.setProperties({ title: t('report.title', { year: r.year }), creator: APP.name });

  const text = (
    s: string,
    x: number,
    y: number,
    { size = 10, bold = false, color = c.text, align = 'left' as 'left' | 'right' | 'center' } = {},
  ) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.setTextColor(color);
    doc.text(latin(s), x, y, { align });
  };
  /** Cuts `s` with an ellipsis so it fits in `w` mm at the current font. */
  const clip = (s: string, w: number, size: number) => {
    doc.setFontSize(size);
    let out = latin(s);
    while (out.length > 1 && doc.getTextWidth(out) > w) out = out.slice(0, -2);
    return out === latin(s) ? out : `${out.trimEnd()}…`;
  };
  const heading = (s: string, x: number, y: number, w = CW) => {
    text(s, x, y, { size: 11, bold: true });
    doc.setDrawColor(c.line);
    doc.setLineWidth(0.3);
    doc.line(x, y + 2, x + w, y + 2);
  };
  const sign = (v: number) => (Number.isNaN(v) || v === 0 ? c.text : v > 0 ? c.up : c.down);

  /* ---------- header ---------- */
  text(APP.name, M, 20, { size: 11, bold: true, color: c.accent });
  text(t('report.period', { from: dateMedium(r.from), to: dateMedium(r.to) }), W - M, 20, {
    size: 9,
    color: c.text2,
    align: 'right',
  });
  text(t('report.title', { year: r.year }), M, 33, { size: 22, bold: true });

  /* ---------- key figures ---------- */
  const kpi = (i: number, label: string, value: string, note: string, color = c.text) => {
    const x = M + (i % 3) * (CW / 3);
    const y = 48 + Math.floor(i / 3) * 22;
    text(label, x, y, { size: 8.5, color: c.text2 });
    text(value, x, y + 7, { size: 15, bold: true, color });
    if (note) text(clip(note, CW / 3 - 4, 8.5), x, y + 12.5, { size: 8.5, color: c.text2 });
  };
  const vsBench = Number.isNaN(r.benchTwr)
    ? t('report.noBench')
    : t('report.bench', { pct: percentSigned(r.benchTwr) });
  kpi(0, t('report.endValue', { date: date(r.to) }), money0(r.endValue), '');
  kpi(
    1,
    t('report.gain'),
    moneySigned(r.gain),
    Math.abs(r.realised.net) >= 0.5 ? t('report.gain.note', { amount: moneySigned(r.realised.net) }) : '',
    sign(r.gain),
  );
  kpi(2, t('report.twr'), percentSigned(r.twr), vsBench, sign(r.twr));
  // The value the year starts from: the close of the day before.
  kpi(3, t('report.endValue', { date: date(r.from - 1) }), money0(r.startValue), '');
  kpi(4, t('report.contributed'), moneySigned(r.contributed), t('report.contributed.note'));
  kpi(5, t('report.drawdown'), percent(r.maxDrawdown, 1), t('report.drawdown.note'), sign(r.maxDrawdown));

  /* ---------- month by month ---------- */
  heading(t('report.months'), M, 100);
  const top = 108;
  const h = 40;
  const known = r.months.filter((v) => !Number.isNaN(v));
  const span = Math.max(...known.map(Math.abs), 0.01);
  const hasNeg = known.some((v) => v < 0);
  const hasPos = known.some((v) => v >= 0);
  const zero = top + (hasNeg && hasPos ? h / 2 : hasNeg ? 0 : h);
  const unit = (hasNeg && hasPos ? h / 2 : h) / span;
  const slot = CW / 12;
  const names = monthNames();
  doc.setDrawColor(c.line);
  doc.line(M, zero, M + CW, zero);
  r.months.forEach((v, i) => {
    const x = M + i * slot + slot * 0.2;
    const bw = slot * 0.6;
    text(names[i]!, x + bw / 2, top + h + 6, { size: 7.5, color: c.text2, align: 'center' });
    if (Number.isNaN(v)) return;
    const bh = Math.max(Math.abs(v) * unit, 0.4);
    doc.setFillColor(v >= 0 ? c.up : c.down);
    doc.rect(x, v >= 0 ? zero - bh : zero, bw, bh, 'F');
    text(percentSigned(v), x + bw / 2, v >= 0 ? zero - bh - 1.5 : zero + bh + 3.5, {
      size: 6.5,
      color: c.text2,
      align: 'center',
    });
  });

  /* ---------- funds ---------- */
  const colW = CW / 2 - 6;
  const fundRows = (title: string, rows: AnnualReport['funds'], x: number, y: number) => {
    heading(title, x, y, colW);
    if (!rows.length) text(t('report.none'), x, y + 9, { size: 9, color: c.text2 });
    rows.forEach((f, i) => {
      const yy = y + 9 + i * 6;
      text(clip(fundName(f.name), colW - 28, 9), x, yy, { size: 9 });
      text(moneySigned(f.gain), x + colW, yy, { size: 9, bold: true, color: sign(f.gain), align: 'right' });
    });
  };
  const best = r.funds.filter((f) => f.gain > 0).slice(0, 3);
  const worst = r.funds
    .filter((f) => f.gain < 0)
    .slice(-3)
    .reverse();
  fundRows(t('report.best'), best, M, 168);
  fundRows(t('report.worst'), worst, M + CW / 2 + 6, 168);

  /* ---------- savings and taxes ---------- */
  const lines = (title: string, rows: [string, string, string?][], x: number, y: number) => {
    heading(title, x, y, colW);
    rows.forEach(([label, value, color], i) => {
      const yy = y + 9 + i * 6;
      text(label, x, yy, { size: 9, color: c.text2 });
      text(value, x + colW, yy, { size: 9, bold: true, color: color ?? c.text, align: 'right' });
    });
  };
  // The year in progress: today's target, cost and sectors only make sense for it.
  const current = r.year === yearOf(today);
  const p = r.pace;
  const savings: [string, string, string?][] = [[t('report.savings.contributed'), money0(p.contributed)]];
  if (current && p.target) {
    const gap = p.contributed - p.expected;
    savings.push([t('report.savings.target'), money0(p.target)]);
    savings.push([t('report.savings.gap'), moneySigned(gap), sign(gap)]);
  }
  const previous = p.previous[0];
  if (previous) savings.push([t('report.savings.previous', { year: previous.year }), money0(previous.total)]);
  lines(t('report.savings'), savings, M, 203);
  lines(
    t('report.tax'),
    [
      [t('report.tax.gains'), money0(r.realised.gains)],
      [t('report.tax.losses'), money0(r.realised.losses)],
      [t('report.tax.net'), moneySigned(r.realised.net), sign(r.realised.net)],
      [t('report.tax.estimate'), money0(r.realised.tax)],
    ],
    M + CW / 2 + 6,
    203,
  );

  /* ---------- today: cost and sectors (current year, when Yahoo publishes them) ---------- */
  if (current && (r.cost.yearly > 0 || r.sectors.sectors.length)) {
    heading(t('report.today'), M, 240);
    const cost = r.cost.yearly
      ? t('report.today.cost', { ter: percent(r.cost.ter, 2), yearly: money0(r.cost.yearly) })
      : '';
    const sectors = r.sectors.sectors
      .slice(0, 4)
      .map((s) => t('report.today.sector', { sector: t(`sector.${s.sector}`), pct: percent(s.share, 0) }));
    const body = [cost, sectors.length ? t('report.today.sectors', { sectors: list(sectors) }) : '']
      .filter(Boolean)
      .join(' ');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(c.text);
    doc.text(doc.splitTextToSize(latin(body), CW), M, 249);
  }

  /* ---------- footer ---------- */
  doc.setDrawColor(c.line);
  doc.line(M, 280, W - M, 280);
  text(t('report.footer', { app: APP.name, version, date: date(today) }), M, 285, {
    size: 7.5,
    color: c.text2,
  });
  text(`github.com/${APP.repo}`, W - M, 285, { size: 7.5, color: c.accent, align: 'right' });

  return new Uint8Array(doc.output('arraybuffer'));
}
