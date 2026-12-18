// Summary: a map of the portfolio (treemap by group, colour = return in the period) and a waterfall
// of what moved its value in that same period.

import { list, t } from '../i18n';
import { day, yearOf } from '../lib/dates';
import { OUTSIDE_PLAN } from '../lib/plan';
import { sectorExposure } from '../lib/profiles';
import { contribution, periodReturns } from '../lib/series';
import type { Model } from '../model';
import { type ChartOption, chart, colors, itemRects, mix, underWhite, valueAxis } from '../ui/charts';
import { section, segmented } from '../ui/components';
import { fundName, money0, moneyCompact, moneySigned, percent, percentSigned } from '../ui/format';
import { el, esc, html } from '../ui/html';
import type { View } from './types';

type Period = 'month' | 'year' | '12m' | 'all';

function fromDay(period: Period, m: Model): number {
  if (period === 'all') return m.cal.d0;
  if (period === 'year') return day(`${yearOf(m.today)}-01-01`);
  return m.today - (period === 'month' ? 30 : 365);
}

/** Colour of a return: green or red, more intense up to `cap` (the 90th percentile). */
function returnColour(r: number | null | undefined, cap: number, c: ReturnType<typeof colors>): string {
  if (r === null || r === undefined || Number.isNaN(r)) return c.neutral;
  const k = Math.min(Math.abs(r) / cap, 1);
  // Mixed with the neutral grey: treemaps do not honour transparency.
  return mix(r >= 0 ? c.up : c.down, c.neutral, 0.25 + 0.75 * k);
}

/** How much of a fund's label fits in its rectangle of the map: name, euros and return below it
 *  (the name broken into lines when it needs them and there is height: 'tall'), the name and one line
 *  of figures, the name and return on one smaller line, or nothing. `cut`: the full name is not
 *  readable on the map, so it is listed under it. */
type Fit = 'tall' | 'full' | 'two' | 'one' | 'none';
const LINE = 16;
const PAD = 10;

let measurer: CanvasRenderingContext2D | null = null;
/** Width in pixels of `text` in the map's bold label font. */
function textWidth(text: string, size: number): number {
  measurer ??= document.createElement('canvas').getContext('2d');
  if (!measurer) return text.length * size * 0.6;
  measurer.font = `600 ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return measurer.measureText(text).width;
}

/** Lines `text` takes broken at spaces within `width` (a word wider than the line counts as cut). */
function wrapLines(text: string, width: number, size: number): { lines: number; cut: boolean } {
  let lines = 1;
  let line = '';
  let cut = false;
  for (const word of text.split(/\s+/)) {
    if (textWidth(word, size) > width) cut = true;
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size) > width) {
      lines++;
      line = word;
    } else line = next;
  }
  return { lines, cut };
}

function fitLabel(name: string, w: number, h: number): { fit: Fit; cut: boolean } {
  const inner = w - PAD;
  if (inner < 30 || h < LINE + 4) return { fit: 'none', cut: true };
  const oneLine = textWidth(name, 12.5) <= inner;
  // ECharts leaves a few pixels above the first line: the margins below are measured on the map.
  if (oneLine && h >= 3 * LINE + 14) return { fit: 'full', cut: false };
  // Broken at spaces only: a word wider than the line would break letter by letter, unreadable.
  const wrapped = wrapLines(name, inner, 12.5);
  if (!oneLine && !wrapped.cut && h >= (wrapped.lines + 2) * LINE + 14) return { fit: 'tall', cut: false };
  if (h >= 3 * LINE + 14) return { fit: 'full', cut: !oneLine };
  if (h >= 2 * LINE + 12) return { fit: 'two', cut: !oneLine };
  return { fit: 'one', cut: textWidth(name, 11) > inner };
}

/** Smallest part of the map a fund is drawn with, so that it always has room for its label; the
 *  figures shown are still the real ones. */
const MIN_SHARE = 0.05;

type Leaf = { name: string; value: number; data: { ret: number; real: number } };
const labelFor = (fit: Fit, width?: number) => {
  const box = width === undefined ? {} : { width: Math.max(width - PAD, 1) };
  if (fit === 'none') return { show: false };
  if (fit === 'one')
    return {
      show: true,
      ...box,
      fontSize: 11,
      lineHeight: 14,
      // Name, euros and return when the line has room for them; else name and return.
      formatter: (p: Leaf) => {
        const all = `${p.name}  ${money0(p.data.real)} · ${percentSigned(p.data.ret, 1)}`;
        return width !== undefined && textWidth(all, 11) <= width - PAD
          ? `{n|${p.name}}  ${money0(p.data.real)} · ${percentSigned(p.data.ret, 1)}`
          : `{n|${p.name}}  ${percentSigned(p.data.ret, 1)}`;
      },
      rich: { n: { fontWeight: 600, fontSize: 11 } },
    };
  return {
    show: true,
    ...box,
    // A long name breaks into lines where there is height for them; elsewhere it is cut short.
    ...(fit === 'tall' ? { overflow: 'break', lineOverflow: 'truncate' } : {}),
    formatter: (p: Leaf) =>
      fit !== 'two'
        ? `{n|${p.name}}\n${money0(p.data.real)}\n${percentSigned(p.data.ret)}`
        : `{n|${p.name}}\n${money0(p.data.real)} · ${percentSigned(p.data.ret, 1)}`,
  };
};

/** Split of the money by sector (Yahoo's profiles); null when no fund has sector data. */
function sectorsBlock(m: Model): HTMLElement | null {
  const e = sectorExposure(m.pos, m.profiles);
  if (!e.sectors.length) return null;
  const top = e.sectors[0]!.share;
  const unknown = e.unknownFunds.map((i) => fundName(m.pos.find((p) => p.isin === i)?.name ?? i));
  return el(html`
    <section class="block">
      ${section(t('summary.sectors.title'), t('summary.sectors.sub'))}
      <div class="sector-list">${e.sectors.map(
        (s) => html`
          <div class="sector-row">
            <span class="w-name">${t(`sector.${s.sector}`)}</span>
            <span class="w-track"><i class="w-fill" style="width:${(s.share / top) * 100}%"></i></span>
            <span class="w-now">${percent(s.share)}</span>
            <span class="w-of">${money0(s.value)}</span>
          </div>`,
      )}</div>
      ${unknown.length ? html`<p class="note">${t('summary.sectors.unknown', { funds: list(unknown), amount: money0(e.unknown) })}</p>` : ''}
    </section>`);
}

export const summary: View = {
  id: 'summary',
  title: 'nav.summary',
  icon: 'summary',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const period = (ctx.state.period as Period | undefined) ?? 'month';
    const from = fromDay(period, m);
    const { startValue, contributed, byFund } = contribution(m.mov, m.prices, from);
    const name = (isin: string) => fundName(m.mov.find((o) => o.isin === isin)?.name ?? isin);
    const periods: { value: Period; text: string }[] = [
      { value: 'month', text: t('summary.period.month') },
      { value: 'year', text: t('summary.period.year') },
      { value: '12m', text: t('summary.period.12m') },
      { value: 'all', text: t('summary.period.all') },
    ];

    // Reading of the period for the waterfall's subtitle.
    const funds = [...byFund].filter(([, v]) => Math.abs(v) > 0.005);
    const earned = funds.reduce((s, [, v]) => s + v, 0);
    const when = {
      month: t('summary.when.month'),
      year: t('summary.when.year', { year: yearOf(m.today) }),
      '12m': t('summary.when.12m'),
      all: t('summary.when.all'),
    }[period];
    let reading = t(earned >= 0 ? 'summary.reading.gained' : 'summary.reading.lost', {
      when,
      amount: money0(Math.abs(earned)),
    });
    const best = funds.reduce<[string, number] | null>((a, b) => (b[1] > (a?.[1] ?? 0) ? b : a), null);
    const worst = funds.reduce<[string, number] | null>((a, b) => (b[1] < (a?.[1] ?? 0) ? b : a), null);
    if (best) reading += t('summary.reading.best', { fund: name(best[0]), amount: moneySigned(best[1]) });
    if (worst) reading += t('summary.reading.worst', { fund: name(worst[0]), amount: moneySigned(worst[1]) });

    // Funds drawn larger than they weigh (MIN_SHARE), said under the map.
    const posTotal = m.pos.reduce((s, p) => s + Math.max(p.value, 0), 0);
    const enlarged = m.pos.some((p) => p.value < MIN_SHARE * posTotal);
    root.append(
      el(html`
        <section class="block">
          ${section(t('summary.map.title'), t('summary.map.sub'), segmented('period', periods, period))}
          ${m.pos.length ? html`<div class="chart g-map"></div><p class="note map-hidden" hidden></p>${enlarged ? html`<p class="note">${t('summary.map.enlarged', { share: percent(MIN_SHARE, 0) })}</p>` : ''}` : html`<p class="note">${t('summary.noPositions')}</p>`}
        </section>`),
      el(html`
        <section class="block">
          ${section(t('summary.waterfall.title'), `${reading}.`)}
          <div class="chart g-waterfall"></div>
        </section>`),
    );
    const sectors = sectorsBlock(m);
    if (sectors) root.append(sectors);

    root.querySelector('[data-seg="period"]')!.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-value]');
      if (b) {
        ctx.state.period = b.dataset.value;
        ctx.rerender();
      }
    });

    const c = colors();

    /* ---------- map ---------- */
    if (m.pos.length) {
      const ret =
        period === 'all'
          ? new Map(m.pos.map((p) => [p.isin, p.ret]))
          : periodReturns(
              m.prices,
              from,
              m.pos.map((p) => p.isin),
            );
      const abs = m.pos.map((p) => Math.abs(ret.get(p.isin) ?? 0)).sort((a, b) => a - b);
      const cap = Math.max(abs[Math.floor(0.9 * (abs.length - 1))] ?? 0, 0.005);
      const groups = new Map<string, typeof m.pos>();
      for (const p of m.pos) {
        const g = m.groupOf.size ? (m.groupOf.get(p.isin) ?? OUTSIDE_PLAN) : t('summary.portfolio');
        const label = g === OUTSIDE_PLAN ? t('plan.outside') : g || t('plan.noGroup');
        groups.set(label, [...(groups.get(label) ?? []), p]);
      }
      // Each fund's label is fitted to its rectangle once the map is laid out (and again on resize).
      const fits = new Map<string, { fit: Fit; width: number; cut: boolean }>();
      const drawn = (v: number) => Math.max(v, MIN_SHARE * posTotal);
      const data = () =>
        [...groups].map(([g, ps]) => {
          const value = ps.reduce((s, p) => s + p.value, 0);
          const r = ps.reduce((s, p) => s + (ret.get(p.isin) ?? 0) * p.value, 0) / value;
          return {
            name: g,
            value: ps.reduce((s, p) => s + drawn(p.value), 0),
            real: value,
            ret: r,
            children: ps.map((p) => {
              const colour = underWhite(returnColour(ret.get(p.isin), cap, c));
              const f = fits.get(p.isin);
              return {
                isin: p.isin,
                name: fundName(p.name),
                value: drawn(p.value),
                real: p.value,
                ret: ret.get(p.isin),
                itemStyle: { color: colour },
                label: { color: '#fff', ...labelFor(f?.fit ?? 'full', f?.width) },
              };
            }),
          };
        });
      const hidden = root.querySelector<HTMLElement>('.map-hidden')!;
      const map = chart(
        root.querySelector<HTMLElement>('.g-map')!,
        {
          tooltip: {
            formatter: (p: { name: string; data: { ret: number; real: number } }) =>
              `<div class="tt"><div class="tt-head">${esc(p.name)}</div>${esc(money0(p.data.real))}, ${esc(percentSigned(p.data.ret))}</div>`,
          },
          series: [
            {
              type: 'treemap',
              data: data(),
              roam: false,
              nodeClick: false,
              breadcrumb: { show: false },
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              sort: 'desc',
              levels: [
                {
                  itemStyle: {
                    gapWidth: 8,
                    borderWidth: 0,
                    color: 'transparent',
                    borderColor: 'transparent',
                  },
                },
                {
                  itemStyle: {
                    borderWidth: 0,
                    gapWidth: 6,
                    borderColor: 'transparent',
                    color: 'transparent',
                  },
                  upperLabel: {
                    show: true,
                    height: 22,
                    color: c.text2,
                    fontWeight: 600,
                    fontSize: 12,
                    formatter: (p: { name: string; data: { ret: number } }) =>
                      `${p.name}  ${percentSigned(p.data.ret, 1)}`,
                  },
                },
                {
                  itemStyle: { borderWidth: 0, gapWidth: 2, borderRadius: 4 },
                  label: {
                    show: true,
                    color: '#fff',
                    fontSize: 12,
                    lineHeight: 16,
                    overflow: 'truncate',
                    rich: { n: { fontWeight: 600, fontSize: 12.5 } },
                  },
                },
              ],
            },
          ],
        },
        430,
      );
      map.on('finished', () => {
        const rects = new Map<string, { width: number; height: number }>();
        for (const r of itemRects(map)) {
          const isin = (r.item as { isin?: string } | null)?.isin;
          if (isin) rects.set(isin, r);
        }
        let changed = false;
        for (const p of m.pos) {
          // A fund too small for ECharts to lay out at all has no rectangle.
          const r = rects.get(p.isin) ?? { width: 0, height: 0 };
          const f = { ...fitLabel(fundName(p.name), r.width, r.height), width: r.width };
          const old = fits.get(p.isin);
          if (old?.fit === f.fit && old.cut === f.cut && Math.abs(old.width - f.width) < 1) continue;
          fits.set(p.isin, f);
          changed = true;
        }
        if (!changed) return;
        map.setOption({ animation: false, series: [{ data: data() }] });
        // Funds whose full name the map cannot show still get named, under it.
        const out = m.pos.filter((p) => fits.get(p.isin)?.cut);
        hidden.hidden = !out.length;
        hidden.textContent = out.length
          ? t('summary.map.hidden', {
              funds: out
                .map(
                  (p) =>
                    `${fundName(p.name)} (${money0(p.value)}, ${percentSigned(ret.get(p.isin) ?? Number.NaN, 1)})`,
                )
                .join(' · '),
            })
          : '';
      });
    }

    /* ---------- waterfall ---------- */
    const held = new Set(m.pos.map((p) => p.isin));
    let steps: [string, number][] = funds.filter(([i]) => held.has(i)).map(([i, v]) => [name(i), v]);
    const closedSum = funds.filter(([i]) => !held.has(i)).reduce((s, [, v]) => s + v, 0);
    const totalAbs = Math.max(
      steps.reduce((s, [, v]) => s + Math.abs(v), 0),
      1,
    );
    const small = steps.filter(([, v]) => Math.abs(v) < 0.02 * totalAbs);
    steps = steps.filter(([, v]) => Math.abs(v) >= 0.02 * totalAbs).sort((a, b) => b[1] - a[1]);
    if (Math.abs(closedSum) > 0.005) steps.push([t('summary.closedFunds'), closedSum]);
    if (small.length)
      steps.push([t('summary.rest', { count: small.length }), small.reduce((s, [, v]) => s + v, 0)]);

    interface Row {
      name: string;
      kind: 'total' | 'step' | 'end';
      v: number;
      base: number;
      height: number;
    }
    const rows: Row[] = [];
    if (startValue) rows.push({ name: t('summary.start'), kind: 'total', v: startValue, base: 0, height: 0 });
    rows.push({
      name: t('summary.contributions'),
      kind: startValue ? 'step' : 'total',
      v: contributed,
      base: 0,
      height: 0,
    });
    for (const [n, v] of steps) rows.push({ name: n, kind: 'step', v, base: 0, height: 0 });
    // Base of each bar: the steps float over the running total.
    let acc = 0;
    for (const r of rows) {
      if (r.kind === 'total') {
        r.height = r.v;
        acc = r.v;
        continue;
      }
      r.base = r.v >= 0 ? acc : acc + r.v;
      r.height = Math.abs(r.v);
      acc += r.v;
    }
    rows.push({ name: t('summary.now'), kind: 'end', v: acc, base: 0, height: acc });

    // With the whole starting value, steps of a few hundred euros would not show: the axis is
    // cut to the stretch the portfolio moves in.
    const levels = rows
      .slice(0, -1)
      .flatMap((r) => (r.kind === 'step' ? [r.base, r.base + r.height] : [r.v]));
    const low = Math.min(...levels);
    const high = Math.max(...levels, acc);
    const margin = Math.max((high - low) * 0.35, high * 0.005);
    const axisMin = startValue ? Math.max(0, low - margin) : 0;
    const colour = (r: Row) => (r.kind !== 'step' ? c.accent : r.v >= 0 ? c.up : c.down);
    const label = (r: Row) => (r.kind === 'step' ? moneySigned(r.v) : money0(r.v));
    const option: ChartOption = {
      grid: { left: 4, right: 90, top: 4, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'item',
        formatter: (p: { dataIndex: number }) => {
          const r = rows[p.dataIndex]!;
          return `<div class="tt"><div class="tt-head">${esc(r.name)}</div>${esc(label(r))}</div>`;
        },
      },
      xAxis: { ...valueAxis(moneyCompact), min: axisMin, max: high + margin * 0.2 },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rows.map((r) => r.name),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { color: c.text2, width: 190, overflow: 'truncate' },
      },
      series: [
        {
          type: 'bar',
          stack: 'w',
          silent: true,
          itemStyle: { color: 'transparent' },
          data: rows.map((r) => (r.kind === 'step' ? r.base : axisMin)),
        },
        {
          type: 'bar',
          stack: 'w',
          barCategoryGap: '28%',
          data: rows.map((r) => ({
            value: r.kind === 'step' ? r.height : r.height - axisMin,
            itemStyle: { color: colour(r), borderRadius: 3 },
          })),
          label: {
            show: true,
            position: 'right',
            color: c.text2,
            fontSize: 12,
            formatter: (p: { dataIndex: number }) => label(rows[p.dataIndex]!),
          },
        },
      ],
    };
    chart(root.querySelector<HTMLElement>('.g-waterfall')!, option, 60 + 32 * rows.length);
  },
};
