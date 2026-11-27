// Movements: net contribution per month and every operation, filterable by fund.

import { t } from '../i18n';
import { dayOfMonth } from '../lib/dates';
import type { Movement } from '../lib/movements';
import { axisTooltip, chart, colors, MS_DAY, timeAxis, valueAxis } from '../ui/charts';
import { section } from '../ui/components';
import { date, fundName, money, money0, moneyCompact, moneySigned, monthLong, units } from '../ui/format';
import { el, html, raw } from '../ui/html';
import { table } from '../ui/table';
import type { View } from './types';

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

export const movements: View = {
  id: 'movements',
  title: 'nav.movements',
  icon: 'movements',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const closed = m.closedMonths;
    const avgText = closed.length
      ? t('mov.average', { all: money0(mean(closed)), last: money0(mean(closed.slice(-12))) })
      : '';
    root.append(
      el(html`
        <section class="block">
          ${section(t('mov.monthly.title'), `${t('mov.monthly.sub')}${avgText}`)}
          <div class="chart g-contrib"></div>
        </section>`),
    );
    const c = colors();
    const mc = m.monthlyContributions;
    const x = mc.months.map((k) => dayOfMonth(k) * MS_DAY);
    chart(
      root.querySelector<HTMLElement>('.g-contrib')!,
      {
        grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
        tooltip: axisTooltip(
          (v) => moneySigned(v),
          (ps) => monthLong(mc.months[ps[0]!.dataIndex]!),
        ),
        xAxis: timeAxis(),
        yAxis: valueAxis(moneyCompact),
        series: [
          {
            name: t('mov.net'),
            type: 'bar',
            barMaxWidth: 18,
            data: mc.v.map((v, i) => ({
              value: [x[i], v],
              itemStyle: { color: v >= 0 ? c.up : c.down, borderRadius: 2 },
            })),
            markLine: closed.length
              ? {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: c.neutral, type: [5, 4] },
                  label: { formatter: t('mov.mean'), color: c.text3, position: 'insideEndTop' },
                  data: [{ yAxis: mean(closed) }],
                }
              : undefined,
          },
        ],
      },
      260,
    );

    /* ---------- operations ---------- */
    const funds = [...new Map(m.mov.map((o) => [o.isin, fundName(o.name)]))].sort((a, b) =>
      a[1].localeCompare(b[1]),
    );
    const filter = (ctx.state.filter as string | undefined) ?? '';
    const rows = m.mov.filter((o) => !filter || o.isin === filter).reverse();
    const select = html`<select class="selector" aria-label="${t('mov.filter')}">
      <option value="">${t('mov.allFunds')}</option>
      ${funds.map(([i, n]) => html`<option value="${i}" ${i === filter ? raw('selected') : ''}>${n}</option>`)}
    </select>`;
    const box = el(html`
      <section class="block t-mov">
        ${section(t('mov.ops.title'), t(filter ? 'mov.ops.subFund' : 'mov.ops.sub', { count: rows.length }), select)}
      </section>`);
    root.append(box);
    box.querySelector('select')!.addEventListener('change', (ev) => {
      ctx.state.filter = (ev.target as HTMLSelectElement).value;
      ctx.rerender();
    });
    box.append(
      table<Movement>(
        [
          {
            key: 'day',
            title: t('col.date'),
            num: true,
            fmt: (v) => date(v as number),
            csv: (v) => date(v as number),
          },
          { key: 'name', title: t('col.fund'), fmt: (v) => fundName(v as string) },
          { key: 'isin', title: t('col.isin') },
          { key: 'units', title: t('col.units'), num: true, fmt: (v) => units(v as number) },
          {
            key: 'amount',
            title: t('col.amount'),
            num: true,
            fmt: (v) => money(v as number),
            cellClass: (r) => (r.amount < 0 ? 'down' : ''),
          },
          {
            key: 'transfer',
            title: t('col.transfer'),
            fmt: (v) => (v ? t('col.transfer') : ''),
            csv: (v) => (v ? t('yes') : t('no')),
          },
        ],
        rows,
        { maxHeight: 560, exportAs: t('mov.csv') },
      ),
    );
  },
};
