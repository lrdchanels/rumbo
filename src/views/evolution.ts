// Evolution: value against contributions, portfolio against the benchmark and drawdown (with a
// period and zoom; the drawdown with its recovery), return month by month and per year against the
// benchmark (heat map, in % or €), and the snowball.

import { t } from '../i18n';
import { reportYears } from '../lib/annual';
import { day, dayOfMonth, yearOf } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import {
  drawdown,
  drawdownStats,
  monthlyMarketGain,
  monthlyTable,
  movingAverage,
  rebase,
  sumByYear,
} from '../lib/series';
import type { Model } from '../model';
import { saveAnnualReport } from '../report';
import { store } from '../store';
import {
  axisTooltip,
  type Chart,
  type ChartOption,
  chart,
  colors,
  legend,
  MS_DAY,
  mix,
  percentAxis,
  points,
  timeAxis,
  timeHead,
  updateChart,
  valueAxis,
} from '../ui/charts';
import { section, segmented } from '../ui/components';
import {
  dateMedium,
  money0,
  moneyCompact,
  moneySigned,
  monthLong,
  monthNames,
  number,
  percent,
  percentSigned,
  pp,
} from '../ui/format';
import { el, html } from '../ui/html';
import { toast } from '../ui/toast';
import type { View } from './types';

type Period = 'year' | '1y' | '3y' | '5y' | 'all';
const PERIODS: { value: Period; days: number | null }[] = [
  { value: 'year', days: null },
  { value: '1y', days: 365 },
  { value: '3y', days: 3 * 365 },
  { value: '5y', days: 5 * 365 },
  { value: 'all', days: null },
];

/** Index of the first day of the period on the calendar. */
function periodStart(period: Period, m: Model): number {
  const p = PERIODS.find((x) => x.value === period)!;
  const from = period === 'year' ? day(`${yearOf(m.today)}-01-01`) : p.days ? m.today - p.days + 1 : m.cal.d0;
  return Math.min(Math.max(from - m.cal.d0, 0), m.cal.n - 1);
}

const ZOOM = [
  {
    type: 'inside',
    filterMode: 'none',
    zoomOnMouseWheel: 'ctrl',
    moveOnMouseMove: true,
    moveOnMouseWheel: false,
  },
];
const GRID = { left: 4, right: 12, top: 34, bottom: 4, containLabel: true };

/** Marks the chosen button of a segmented control without repainting the view. */
function check(root: HTMLElement, seg: string, chosen: Element) {
  for (const x of root.querySelectorAll<HTMLElement>(`[data-seg="${seg}"] button`)) {
    x.setAttribute('aria-checked', String(x === chosen));
    x.tabIndex = x === chosen ? 0 : -1;
  }
}

export const evolution: View = {
  id: 'evolution',
  title: 'nav.evolution',
  icon: 'chart',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const s = ctx.state as { period?: Period; unit?: '%' | '€' };
    const c = colors();
    const b = m.bench;
    const benchName = benchmarkName();
    // Only the periods that fit in your history (plus «All»).
    const periods = PERIODS.filter((p) => !p.days || p.days < m.cal.n || p.value === '1y');
    if (!periods.some((p) => p.value === s.period)) s.period = 'all';
    s.unit ??= '%';

    /* ---------- value, benchmark and drawdown: with a period ---------- */
    root.append(
      el(html`
        <section class="block">
          ${section(
            t('evo.title'),
            // A touch screen has no Ctrl key nor wheel: it pinches.
            t(matchMedia('(pointer: coarse)').matches ? 'evo.subTouch' : 'evo.sub'),
            segmented(
              'period',
              periods.map((p) => ({ value: p.value, text: t(`evo.period.${p.value}`) })),
              s.period!,
            ),
          )}
          <div class="two-cols">
            <div><h3 class="sub">${t('evo.value.title')}</h3><p class="sec-sub r-value"></p><div class="chart g-value"></div></div>
            <div><h3 class="sub">${t('evo.bench.title')}</h3><p class="sec-sub r-bench"></p><div class="chart g-bench"></div></div>
          </div>
          <h3 class="sub dd-title">${t('evo.dd.title')}</h3><p class="sec-sub r-dd"></p><div class="chart g-dd"></div>
        </section>`),
    );

    const charts: Record<string, Chart> = {};
    const put = (key: string, selector: string, option: ChartOption, height: number) => {
      const existing = charts[key];
      if (existing) updateChart(existing, option);
      else charts[key] = chart(root.querySelector<HTMLElement>(selector)!, option, height);
    };
    const text = (selector: string, v: string) => {
      root.querySelector(selector)!.textContent = v;
    };

    const paintLines = () => {
      const i0 = periodStart(s.period!, m);
      const last = m.cal.n - 1;
      const ib = Math.max(i0 - 1, 0);
      const since = i0 === 0 ? t('evo.sinceStart') : t('evo.since', { date: dateMedium(m.cal.d0 + i0) });

      const earned = m.value[last]! - m.value[ib]! - (m.contributed[last]! - m.contributed[ib]!);
      text(
        '.r-value',
        i0 === 0
          ? t('evo.value.readingAll', { gain: money0(m.gain) })
          : t(earned >= 0 ? 'evo.value.readingGained' : 'evo.value.readingLost', {
              amount: money0(Math.abs(earned)),
            }),
      );
      put(
        'value',
        '.g-value',
        {
          legend: legend(),
          grid: GRID,
          tooltip: axisTooltip(money0, timeHead),
          dataZoom: ZOOM,
          xAxis: timeAxis(),
          yAxis: valueAxis(moneyCompact, { scale: i0 > 0 }),
          series: [
            {
              name: t('evo.value'),
              type: 'line',
              data: points(m.value, m.cal, i0),
              symbol: 'none',
              lineStyle: { color: c.accent, width: 2 },
              itemStyle: { color: c.accent },
              areaStyle: { color: c.accent, opacity: 0.08 },
            },
            {
              name: t('evo.contributed'),
              type: 'line',
              data: points(m.contributed, m.cal, i0),
              symbol: 'none',
              step: 'end',
              lineStyle: { color: c.neutral, width: 1.75, type: [2, 4] },
              itemStyle: { color: c.neutral },
            },
          ],
        },
        320,
      );

      // Base 100 at the start of the period: compares what each one did in that stretch.
      const idx = rebase(m.index, i0);
      const cal = { d0: m.cal.d0 + ib };
      if (b) {
        const idxB = rebase(b.index, i0);
        const dif = idx[idx.length - 1]! - idxB[idxB.length - 1]!;
        text(
          '.r-bench',
          t(dif >= 0 ? 'evo.bench.readingAbove' : 'evo.bench.readingBelow', {
            bench: benchName,
            since,
            points: number(Math.abs(dif), 1),
          }),
        );
        put(
          'bench',
          '.g-bench',
          {
            legend: legend(),
            grid: GRID,
            tooltip: axisTooltip((v) => number(v, 1), timeHead),
            dataZoom: ZOOM,
            xAxis: timeAxis(),
            yAxis: valueAxis((v) => number(v, 0), { scale: true }),
            series: [
              {
                name: t('evo.portfolio'),
                type: 'line',
                data: points(idx, cal),
                symbol: 'none',
                lineStyle: { color: c.accent, width: 2 },
                itemStyle: { color: c.accent },
              },
              {
                name: benchName,
                type: 'line',
                data: points(idxB, cal),
                symbol: 'none',
                lineStyle: { color: c.neutral, width: 2 },
                itemStyle: { color: c.neutral },
              },
            ],
          },
          320,
        );
      } else {
        text('.r-bench', t('evo.bench.none'));
      }

      // The drawdown is measured from the maximum within the period.
      const dd = drawdown(idx);
      const st = drawdownStats(dd);
      const at = (i: number) => m.cal.d0 + ib + i;
      let reading = t(i0 === 0 ? 'evo.dd.reading' : 'evo.dd.readingPeriod', {
        pct: percentSigned(st.worst, 1),
        date: dateMedium(at(st.worstAt)),
      });
      if (st.worst < -0.001) {
        reading +=
          st.recoveredAt === null
            ? t('evo.dd.notRecovered')
            : t('evo.dd.recovered', {
                count: Math.max(Math.round((st.recoveredAt - st.worstAt) / 30.44), 1),
              });
      }
      if (st.underSince !== null && st.recoveredAt !== null)
        reading += t('evo.dd.under', {
          count: dd.length - 1 - st.underSince,
          pct: percentSigned(dd[dd.length - 1]!, 1),
        });
      text('.r-dd', reading);
      const ddB = b ? drawdown(rebase(b.index, i0)) : null;
      put(
        'dd',
        '.g-dd',
        {
          ...(ddB ? { legend: legend() } : {}),
          grid: { ...GRID, top: ddB ? 34 : 12 },
          tooltip: axisTooltip((v) => percentSigned(v, 1), timeHead),
          dataZoom: ZOOM,
          xAxis: timeAxis(),
          yAxis: percentAxis(0),
          series: [
            {
              name: t('evo.portfolio'),
              type: 'line',
              data: points(dd, cal),
              symbol: 'none',
              lineStyle: { color: c.down, width: 1.5 },
              itemStyle: { color: c.down },
              areaStyle: { color: c.down, opacity: 0.1 },
              // The worst fall, from its maximum to the recovery (or today).
              markArea:
                st.worst < -0.001
                  ? {
                      silent: true,
                      itemStyle: { color: c.text2, opacity: 0.08 },
                      data: [
                        [
                          { xAxis: at(st.peakAt) * MS_DAY },
                          { xAxis: at(st.recoveredAt ?? dd.length - 1) * MS_DAY },
                        ],
                      ],
                    }
                  : undefined,
            },
            ...(ddB
              ? [
                  {
                    name: benchName,
                    type: 'line',
                    data: points(ddB, cal),
                    symbol: 'none',
                    lineStyle: { color: c.neutral, width: 1.25 },
                    itemStyle: { color: c.neutral },
                  },
                ]
              : []),
          ],
        },
        240,
      );
    };

    root.querySelector('[data-seg="period"]')!.addEventListener('click', (ev) => {
      const bt = (ev.target as Element).closest<HTMLElement>('[data-value]');
      if (!bt || bt.dataset.value === s.period) return;
      s.period = bt.dataset.value as Period;
      check(root, 'period', bt);
      paintLines();
    });
    paintLines();

    /* ---------- return: month by month and per year ---------- */
    const market = monthlyMarketGain(m.value, m.flows, m.cal);
    const marketB = b ? monthlyMarketGain(b.value, b.flows, m.cal) : null;

    root.append(
      el(html`
        <section class="block">
          ${section(
            t('evo.return.title'),
            '',
            segmented(
              'unit',
              [
                { value: '%', text: '%' },
                { value: '€', text: '€' },
              ],
              s.unit,
            ),
          )}
          <p class="sec-sub r-return"></p>
          <h3 class="sub">${t('evo.monthByMonth')}</h3>
          <div class="heat"></div>
          <p class="report-row">
            <select class="report-year" aria-label="${t('report.year')}">${reportYears(m.cal).map((y) => html`<option value="${y}">${y}</option>`)}</select>
            <button class="btn small" data-do="report">${t('report.action')}</button>
          </p>
        </section>`),
    );

    root.querySelector('[data-do="report"]')!.addEventListener('click', () => {
      const year = Number(root.querySelector<HTMLSelectElement>('.report-year')!.value);
      saveAnnualReport(m, year).catch((e) => toast(errorMessage(e), 'error'));
    });

    const paintReturns = () => {
      const euros = s.unit === '€';
      const perMonth = euros ? market : m.monthly;
      const perMonthB = b ? (euros ? marketB! : b.monthly) : null;
      const perYear = euros ? sumByYear(market) : m.yearly;
      const perYearB = b ? (euros ? sumByYear(marketB!) : b.yearly) : null;
      const fmt = euros ? (v: number) => moneySigned(v) : (v: number) => percentSigned(v, 1);
      const dif = euros ? (v: number) => moneySigned(v) : (v: number) => pp(v, 1);
      text('.r-return', t(euros ? 'evo.return.subEuros' : 'evo.return.subPct'));

      // Heat map: the colour saturates at the 90th percentile of the months.
      const rows = monthlyTable(perMonth, perYear);
      const cap = (v: number[]) => {
        const a = v
          .filter((x) => !Number.isNaN(x))
          .map(Math.abs)
          .sort((x, y) => x - y);
        return Math.max(a[Math.floor(0.9 * (a.length - 1))] ?? 0, euros ? 1 : 0.001);
      };
      const capMonth = cap(perMonth.v);
      const capYear = cap(perYear.v);
      const bg = (v: number, k: number) =>
        `background:${mix(v >= 0 ? c.up : c.down, c.surface, 0.1 + 0.55 * Math.min(Math.abs(v) / k, 1))}`;
      const bMonth = new Map(perMonthB ? perMonthB.months.map((k, i) => [k, perMonthB.v[i]!]) : []);
      const bYear = new Map(perYearB ? perYearB.years.map((a, i) => [a, perYearB.v[i]!]) : []);
      const vs = (v: number, vb: number | undefined) =>
        vb === undefined ? '' : t('evo.heat.vs', { dif: dif(v - vb), bench: benchName });
      const cell = (v: number, k: number) => {
        if (Number.isNaN(v)) return html`<td class="blank"></td>`;
        const title = `${monthLong(k)}: ${fmt(v)}${vs(v, bMonth.get(k))}`;
        return html`<td class="num" style="${bg(v, capMonth)}" title="${title}">${fmt(v)}${k === m.currentMonth ? '*' : ''}</td>`;
      };
      // Per year: portfolio, benchmark and the difference, side by side at the end of each row.
      const yearDif = (year: number, v: number) => {
        const vb = bYear.get(year);
        return vb === undefined || Number.isNaN(v) || Number.isNaN(vb) ? NaN : v - vb;
      };
      const capDif = cap(rows.map((r) => yearDif(r.year, r.total)));
      const yearCell = (v: number | undefined, k: number, show: (v: number) => string, title: string) =>
        v === undefined || Number.isNaN(v)
          ? html`<td class="blank total"></td>`
          : html`<td class="num total" style="${bg(v, k)}" title="${`${title}: ${show(v)}`}">${show(v)}</td>`;
      const yearCells = (year: number, v: number) => [
        yearCell(v, capYear, fmt, String(year)),
        ...(perYearB
          ? [
              yearCell(bYear.get(year), capYear, fmt, `${benchName} ${year}`),
              yearCell(yearDif(year, v), capDif, dif, `${year}: ${t('evo.heat.dif')}`),
            ]
          : []),
      ];
      root.querySelector('.heat')!.innerHTML = String(html`
        <div class="table-box"><div class="table-scroll"><table class="heat-table">
          <thead><tr><th></th>${monthNames().map((n) => html`<th class="num">${n}</th>`)}<th class="num total">${t('evo.heat.year')}</th>${
            perYearB
              ? html`<th class="num total bench-col" title="${benchName}">${benchName}</th><th class="num total">${t('evo.heat.dif')}</th>`
              : ''
          }</tr></thead>
          <tbody>${rows.map(
            (r) =>
              html`<tr><th scope="row">${r.year}</th>${r.months.map((v, i) => cell(v, r.year * 12 + i))}${yearCells(r.year, r.total)}</tr>`,
          )}</tbody>
        </table></div></div>
        ${rows.some((r) => r.year === yearOf(m.today)) ? html`<p class="note">${t('evo.heat.note', { bench: benchName })}</p>` : ''}`);
    };

    root.querySelector('[data-seg="unit"]')!.addEventListener('click', (ev) => {
      const bt = (ev.target as Element).closest<HTMLElement>('[data-value]');
      if (!bt || bt.dataset.value === s.unit) return;
      s.unit = bt.dataset.value as '%' | '€';
      check(root, 'unit', bt);
      paintReturns();
    });
    paintReturns();

    /* ---------- snowball ---------- */
    const closed = market.months.map((k, i) => [k, i] as const).filter(([k]) => k < m.currentMonth);
    const vMarket = closed.map(([, i]) => market.v[i]!);
    const vContrib = closed.map(([, i]) => m.monthlyContributions.v[i]!);
    const avgMarket = movingAverage(vMarket, 12, 3);
    const avgContrib = movingAverage(vContrib, 12, 3);
    const cross = closed.findIndex((_, i) => avgMarket[i]! > avgContrib[i]! && avgContrib[i]! > 0);
    let reading = t('evo.snow.none');
    if (vMarket.length) {
      const lastM = vMarket.slice(-12);
      const lastC = vContrib.slice(-12);
      const g12 = lastM.reduce((a, x) => a + x, 0) / lastM.length;
      const a12 = lastC.reduce((a, x) => a + x, 0) / lastC.length;
      reading = t('evo.snow.generated', { count: lastM.length, amount: money0(g12) });
      reading +=
        a12 > 0
          ? t('evo.snow.contribute', { amount: money0(a12), pct: percent(g12 / a12, 0) }) +
            (g12 >= a12 ? t('evo.snow.already') : t('evo.snow.missing', { amount: money0(a12 - g12) }))
          : '.';
      if (cross >= 0) reading += t('evo.snow.first', { month: monthLong(closed[cross]![0]) });
    }
    root.append(
      el(
        html`<section class="block">${section(t('evo.snow.title'), reading)}<div class="chart g-snow"></div></section>`,
      ),
    );
    const x = closed.map(([k]) => dayOfMonth(k) * MS_DAY);
    const nameMarket = t('evo.snow.market');
    const nameContrib = t('evo.snow.contrib');
    chart(
      root.querySelector<HTMLElement>('.g-snow')!,
      {
        legend: legend({ data: [nameMarket, nameContrib] }),
        grid: GRID,
        tooltip: axisTooltip(money0, (ps) => monthLong(closed[ps[0]!.dataIndex]![0])),
        xAxis: timeAxis(),
        yAxis: valueAxis(moneyCompact),
        series: [
          {
            name: t('evo.snow.monthly'),
            type: 'bar',
            data: vMarket.map((v, i) => ({
              value: [x[i], v],
              itemStyle: { color: v >= 0 ? c.up : c.down, opacity: 0.3 },
            })),
            barMaxWidth: 14,
          },
          {
            name: nameMarket,
            type: 'line',
            data: avgMarket.map((v, i) => [x[i], Number.isNaN(v) ? null : v]),
            symbol: 'none',
            lineStyle: { color: c.accent, width: 2.5 },
            itemStyle: { color: c.accent },
            markLine:
              cross >= 0
                ? {
                    silent: true,
                    symbol: 'none',
                    lineStyle: { color: c.accent, type: [2, 3] },
                    label: { formatter: t('evo.snow.title'), color: c.accent, position: 'insideEndTop' },
                    data: [{ xAxis: x[cross] }],
                  }
                : undefined,
          },
          {
            name: nameContrib,
            type: 'line',
            data: avgContrib.map((v, i) => [x[i], Number.isNaN(v) ? null : v]),
            symbol: 'none',
            lineStyle: { color: c.neutral, width: 2, type: [5, 4] },
            itemStyle: { color: c.neutral },
          },
        ],
      },
      360,
    );
  },
};

function benchmarkName(): string {
  const b = store.config.value.benchmark;
  return b.name || b.ticker || t('evo.benchmark');
}
