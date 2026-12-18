// Funds: the sheet of one fund (its buys and sells over the NAV and its FIFO average price), open
// positions and realised gains.

import { t } from '../i18n';
import { type ClosedFund, dailyAverageCost, type Position } from '../lib/fifo';
import { irr } from '../lib/irr';
import type { Movement } from '../lib/movements';
import { portfolioCost } from '../lib/profiles';
import type { Model } from '../model';
import { chart, colors, legend, MS_DAY, points, timeAxis, valueAxis } from '../ui/charts';
import { chip, section } from '../ui/components';
import {
  date,
  dateMedium,
  dateShort,
  fundName,
  isPrivate,
  money,
  money0,
  number,
  percent,
  percentSigned,
  price,
  signClass,
  units,
} from '../ui/format';
import { el, esc, html, type Raw, raw } from '../ui/html';
import { table } from '../ui/table';
import type { View, ViewContext } from './types';

const scrollTop = () => document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' });

export const funds: View = {
  id: 'funds',
  title: 'nav.funds',
  icon: 'list',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const open = m.pos.map((p) => p.isin);
    const closed = m.closed.filter((c) => !open.includes(c.isin)).map((c) => c.isin);
    const all = [...open, ...closed];
    if (!all.includes(ctx.state.fund as string)) ctx.state.fund = all[0];
    const pick = (isin: string) => {
      ctx.state.fund = isin;
      ctx.rerender();
      scrollTop();
    };

    if (ctx.state.fund) sheet(root, m, ctx, open, closed);

    /* ---------- positions ---------- */
    const navDay = new Map(m.resolved.map((r) => [r.isin, r.lastData]));
    type PosRow = Position & { navDay: number | null; ter: number | null };
    const cost = portfolioCost(m.pos, m.profiles);
    // The average only over the funds whose TER Yahoo publishes; with none, only that it is missing.
    const known = cost.missing.length < m.pos.length;
    const missing = cost.missing.length
      ? t('funds.cost.missing', { funds: t('count.funds', { count: cost.missing.length }) })
      : '';
    const costLine =
      m.pos.length && m.profiles.size
        ? html`<p class="note cost-line">${known ? `${t('funds.cost', { ter: percent(cost.ter, 2), yearly: money0(cost.yearly) })} ` : ''}${missing}</p>`
        : '';
    const posBox = el(
      html`<section class="block">${section(t('funds.open.title'), t('funds.open.sub'))}${costLine}</section>`,
    );
    root.append(posBox);
    posBox.append(
      table<PosRow>(
        [
          {
            key: 'name',
            title: t('col.fund'),
            fmt: (v) => fundName(v as string),
            sortBy: (r) => fundName(r.name),
          },
          {
            key: 'units',
            title: t('col.unitsShort'),
            num: true,
            minor: true,
            fmt: (v) => units(v as number),
          },
          { key: 'nav', title: t('col.nav'), num: true, fmt: (v) => price(v as number, 4) },
          {
            key: 'navDay',
            title: t('col.navDate'),
            num: true,
            minor: true,
            fmt: (v) => (v === null || v === undefined ? '—' : dateShort(v as number)),
            csv: (v) => (v ? date(v as number) : ''),
          },
          { key: 'invested', title: t('col.invested'), num: true, fmt: (v) => money(v as number) },
          { key: 'value', title: t('col.value'), num: true, fmt: (v) => money(v as number) },
          {
            key: 'gain',
            title: t('col.unrealised'),
            num: true,
            fmt: (v) => money(v as number),
            cellClass: (r) => signClass(r.gain),
          },
          {
            key: 'ret',
            title: t('col.return'),
            num: true,
            fmt: (v) => percentSigned(v as number | null),
            cellClass: (r) => signClass(r.ret ?? 0),
          },
          { key: 'weight', title: t('col.weight'), num: true, fmt: (v) => percent(v as number) },
          {
            key: 'ter',
            title: t('col.ter'),
            num: true,
            minor: true,
            fmt: (v) => percent(v as number | null, 2),
          },
          { key: 'days', title: t('col.days'), num: true, minor: true, fmt: (v) => number(v as number, 0) },
        ],
        m.pos.map((p) => ({
          ...p,
          navDay: navDay.get(p.isin) ?? null,
          ter: m.profiles.get(p.isin)?.ter ?? null,
        })),
        { exportAs: t('funds.open.csv'), onRowClick: (r) => pick(r.isin), empty: t('summary.noPositions') },
      ),
    );

    /* ---------- realised ---------- */
    if (m.closed.length) {
      const box = el(
        html`<section class="block">${section(t('funds.realised.title'), t('funds.realised.sub'))}</section>`,
      );
      root.append(box);
      box.append(
        table<ClosedFund>(
          [
            { key: 'name', title: t('col.fund'), fmt: (v) => fundName(v as string) },
            { key: 'invested', title: t('funds.col.soldCost'), num: true, fmt: (v) => money(v as number) },
            { key: 'proceeds', title: t('funds.col.recovered'), num: true, fmt: (v) => money(v as number) },
            {
              key: 'realised',
              title: t('col.gain'),
              num: true,
              fmt: (v) => money(v as number),
              cellClass: (r) => signClass(r.realised),
            },
            {
              key: 'ret',
              title: t('col.return'),
              num: true,
              fmt: (v) => percentSigned(v as number | null),
              cellClass: (r) => signClass(r.ret ?? 0),
            },
            {
              key: 'days',
              title: t('col.days'),
              num: true,
              minor: true,
              fmt: (v) => (v === null ? '—' : number(v as number, 0)),
            },
            {
              key: 'lastSell',
              title: t('funds.col.lastSale'),
              num: true,
              minor: true,
              fmt: (v) => date(v as number),
              csv: (v) => date(v as number),
            },
            {
              key: 'open',
              title: t('funds.col.stillOpen'),
              fmt: (v) => (v ? t('yes') : ''),
              csv: (v) => (v ? t('yes') : t('no')),
            },
          ],
          m.closed,
          { exportAs: t('funds.realised.csv'), onRowClick: (r) => pick(r.isin) },
        ),
      );
    }
  },
};

function sheet(root: HTMLElement, m: Model, ctx: ViewContext, open: string[], closed: string[]) {
  const isin = ctx.state.fund as string;
  const name = (i: string) => fundName(m.mov.find((o) => o.isin === i)?.name ?? i);
  const ops = m.mov.filter((o) => o.isin === isin);
  const pos = m.pos.find((p) => p.isin === isin);
  const value = pos?.value ?? 0;
  const invested = pos?.invested ?? 0;
  const unrealised = pos?.gain ?? 0;
  const realised = m.closed.find((c) => c.isin === isin)?.realised ?? 0;
  const gain = unrealised + realised;
  const bought = ops.filter((o) => o.amount > 0).reduce((s, o) => s + o.amount, 0);
  const avg = dailyAverageCost(m.mov, isin, m.cal);
  const nav = m.prices.cols.get(isin)!;
  const navToday = nav[m.cal.n - 1]!;
  const avgToday = avg[m.cal.n - 1]!;
  const fundIrr = irr(ops, value, m.today);
  const res = m.resolved.find((r) => r.isin === isin);
  const option = (i: string) =>
    html`<option value="${i}" ${i === isin ? raw('selected') : ''}>${name(i)}</option>`;

  const fig = (label: string, figure: string, note = '', extra: Raw | string = '') =>
    html`<div class="fig"><span>${label}</span><b>${figure}</b>${extra}${note ? html`<small>${note}</small>` : ''}</div>`;

  const box = el(html`
    <section class="block sheet">
      <header class="sheet-head">
        <select class="selector" aria-label="${t('col.fund')}">
          ${open.map(option)}
          ${closed.length ? html`<optgroup label="${t('funds.closed')}">${closed.map(option)}</optgroup>` : ''}
        </select>
        <span class="isin">${isin}${res?.ticker ? `, ${res.ticker}` : ''}</span>
      </header>
      <div class="figs">
        ${fig(t('col.value'), money(value), pos ? t('funds.units', { units: units(pos.units) }) : t('funds.closedFund'))}
        ${fig(t('col.invested'), money(invested), t('funds.invested.note'))}
        ${fig(
          t('col.gain'),
          money(gain),
          t('header.gain.note', { realised: money0(realised), unrealised: money0(unrealised) }),
          bought ? chip(percentSigned(gain / bought), gain) : '',
        )}
        ${fig(t('funds.irr'), percentSigned(fundIrr), t('funds.since', { date: date(ops[0]!.day) }))}
        ${fig(
          t('funds.avgPrice'),
          Number.isNaN(avgToday) ? '—' : price(avgToday, 4),
          t('funds.navToday', { nav: price(navToday, 4) }),
          Number.isNaN(avgToday)
            ? ''
            : chip(t('funds.navVs', { pct: percentSigned(navToday / avgToday - 1) }), navToday - avgToday),
        )}
      </div>
      <div class="chart g-sheet"></div>
      <div class="t-ops"></div>
    </section>`);
  root.append(box);
  box.querySelector('select')!.addEventListener('change', (ev) => {
    ctx.state.fund = (ev.target as HTMLSelectElement).value;
    ctx.rerender();
  });

  const c = colors();
  const i0 = Math.max(ops[0]!.day - 7 - m.cal.d0, 0);
  const opLabel = (o: Movement) =>
    t(o.units > 0 ? (o.transfer ? 'op.buyTransfer' : 'op.buy') : o.transfer ? 'op.sellTransfer' : 'op.sell');
  const marks = (buy: boolean, colour: string) =>
    ops
      .filter((o) => o.units > 0 === buy)
      .map((o) => ({
        value: [o.day * MS_DAY, Math.abs(o.amount / o.units)],
        symbol: 'triangle',
        symbolRotate: buy ? 0 : 180,
        // The size says how much: in private mode, all the same.
        symbolSize: isPrivate() ? 11 : Math.min(Math.max(Math.sqrt(Math.abs(o.amount)) * 0.8, 8), 22),
        itemStyle: { color: colour },
        op: o,
      }));
  chart(
    box.querySelector<HTMLElement>('.g-sheet')!,
    {
      legend: legend(),
      grid: { left: 4, right: 12, top: 34, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'item',
        formatter: (p: { seriesName: string; value: [number, number]; data?: { op?: Movement } }) => {
          const o = p.data?.op;
          if (o) {
            return `<div class="tt"><div class="tt-head">${esc(opLabel(o))}, ${esc(date(o.day))}</div>${esc(
              t('funds.tooltip.op', {
                amount: money0(Math.abs(o.amount)),
                units: units(Math.abs(o.units)),
                price: price(p.value[1], 4),
              }),
            )}</div>`;
          }
          return `<div class="tt"><div class="tt-head">${esc(dateMedium(Math.round(p.value[0] / MS_DAY)))}</div>${esc(p.seriesName)}: ${esc(price(p.value[1], 4))}</div>`;
        },
      },
      xAxis: timeAxis(),
      yAxis: valueAxis((v) => price(v, v < 10 ? 2 : 0), { scale: true }),
      series: [
        {
          name: t('col.nav'),
          type: 'line',
          data: points(nav, m.cal, i0),
          symbol: 'none',
          lineStyle: { color: c.accent, width: 2 },
          itemStyle: { color: c.accent },
        },
        {
          name: t('funds.avgPrice'),
          type: 'line',
          step: 'end',
          data: points(avg, m.cal, i0),
          symbol: 'none',
          connectNulls: false,
          lineStyle: { color: c.neutral, width: 1.75, type: [5, 4] },
          itemStyle: { color: c.neutral },
        },
        { name: t('funds.buys'), type: 'scatter', data: marks(true, c.up), itemStyle: { color: c.up }, z: 5 },
        {
          name: t('funds.sells'),
          type: 'scatter',
          data: marks(false, c.down),
          itemStyle: { color: c.down },
          z: 5,
        },
      ],
    },
    400,
  );

  type OpRow = Movement & { price: number; kind: string };
  box.querySelector('.t-ops')!.append(
    table<OpRow>(
      [
        {
          key: 'day',
          title: t('col.date'),
          num: true,
          fmt: (v) => date(v as number),
          csv: (v) => date(v as number),
        },
        { key: 'kind', title: t('col.operation') },
        { key: 'units', title: t('col.unitsShort'), num: true, minor: true, fmt: (v) => units(v as number) },
        { key: 'price', title: t('col.price'), num: true, fmt: (v) => price(v as number, 4) },
        {
          key: 'amount',
          title: t('col.amount'),
          num: true,
          fmt: (v) => money(v as number),
          cellClass: (r) => (r.amount < 0 ? 'down' : ''),
        },
      ],
      [...ops].reverse().map((o) => ({ ...o, price: Math.abs(o.amount / o.units), kind: opLabel(o) })),
      { maxHeight: 300, exportAs: t('funds.ops.csv', { isin }) },
    ),
  );
}
