// Plan: what to buy this month, weights against the target, rebalancing and projection.

import { list, t } from '../i18n';
import { addMonths, monthKey } from '../lib/dates';
import {
  bandWidth,
  type ClassWeight,
  currencyTransfer,
  etfFee,
  fixedContribution,
  isinForCurrency,
  monthsToBand,
  type Orders,
  OUTSIDE_PLAN,
  optimalEtfOrder,
  projection,
  splitContribution,
  type Transfer,
  toUnits,
  transfers,
  wholeEuros,
} from '../lib/plan';
import { type Model, nameOf } from '../model';
import { store } from '../store';
import { type Chart, chart, colors, legend, MS_DAY, timeAxis, updateChart, valueAxis } from '../ui/charts';
import { chip, section } from '../ui/components';
import {
  fundName,
  money,
  money0,
  moneyCompact,
  monthLong,
  number,
  percent,
  pp,
  price,
  units,
} from '../ui/format';
import { el, esc, html, type Raw } from '../ui/html';
import { table } from '../ui/table';
import type { View, ViewContext } from './types';

const PROJECTION_MARGIN = 0.02;

interface PlanState {
  contribution?: number;
  minFunds?: number;
  minEtf?: number;
  projContribution?: number;
  projReturn?: number;
  projYears?: number;
  projGoal?: number;
}

const numberField = (
  id: string,
  label: string,
  value: number,
  {
    step = 1,
    min = 0,
    max = '',
    hint = '',
  }: { step?: number; min?: number; max?: number | ''; hint?: string } = {},
): Raw => html`
  <label class="field" title="${hint}">
    <span>${label}</span>
    <input type="number" id="${id}" value="${value}" step="${step}" min="${min}" max="${max}" inputmode="decimal">
  </label>`;

/** Name of a class row (the «outside the plan» row has a fixed one). */
export const className = (name: string): string => (name === OUTSIDE_PLAN ? t('plan.outside') : name);
const fund = (isin: string) => fundName(nameOf(isin));

export const plan: View = {
  id: 'plan',
  title: 'nav.plan',
  icon: 'target',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const s = ctx.state as PlanState;
    if (m.planError || !m.classes) {
      root.append(
        el(html`
          <section class="block">
            ${section(t('plan.title'), m.planError ? t('plan.hasError') : t('plan.empty'))}
            ${m.planError ? html`<p class="warning error">${planErrorText(m.planError)}</p>` : ''}
            <a class="btn primary" href="#settings/plan">${m.planError ? t('plan.fix') : t('plan.create')}</a>
          </section>`),
      );
    } else {
      orders(root, m, ctx, store.config.value.orders, s);
    }
    projectionBlock(root, m, s);
  },
};

export function planErrorText(e: NonNullable<Model['planError']>): string {
  switch (e.code) {
    case 'unnamed':
      return t('plan.err.unnamed');
    case 'repeated':
      return t('plan.err.repeated', { name: e.name });
    case 'noIsin':
      return t('plan.err.noIsin', { name: e.name });
    case 'badTarget':
      return t('plan.err.badTarget', { name: e.name });
    case 'currencyIsins':
      return t('plan.err.currencyIsins', { name: e.name });
    case 'isinTwice':
      return t('plan.err.isinTwice', { isin: e.isin });
    case 'notHundred':
      return t('plan.err.notHundred', { sum: number(e.sum, 1) });
  }
}

/* ---------- this month's orders, weights and rebalancing ---------- */

function orders(root: HTMLElement, m: Model, ctx: ViewContext, o: Orders, s: PlanState) {
  const previous = m.closedMonths;
  const lastMonth = previous[previous.length - 1];
  const suggested = lastMonth !== undefined && lastMonth > 0 ? lastMonth : 500;
  s.contribution ??= Math.round(suggested);
  s.minFunds ??= o.fundMinimum;
  s.minEtf ??= o.etfMinimum;

  // Currency rules: one exchange rate per pair, downloaded apart.
  const rateBoxes = m
    .classes!.filter((c) => c.currency)
    .map((c) => {
      const rule = c.currency!;
      const v = ctx.rate(rule.pair);
      const pair = rule.pair.replace('=X', '').replace(/^(\w{3})(\w{3})$/, '$1/$2');
      if (v === undefined) return html`<div class="rate-box"><span>${pair}</span><b>…</b></div>`;
      if (v === null)
        return html`<div class="rate-box"><span>${pair}</span><b>${t('plan.rate.none')}</b></div>`;
      const target = isinForCurrency(rule, v);
      return html`<div class="rate-box" title="${t('plan.rate.hint', { name: c.name, cutoff: number(rule.cutoff, 2) })}">
        <span>${pair}</span><b>${number(v, 4)}</b>${chip(t(target === rule.hedged ? 'plan.rate.hedged' : 'plan.rate.unhedged', { name: c.name }))}</div>`;
    });

  const feeAtMin = etfFee(s.minEtf, o) / Math.max(s.minEtf, 1);
  root.append(
    el(html`
      <section class="block">
        ${section(t('plan.month.title'), t('plan.month.sub'))}
        <div class="fields">
          ${numberField('p-contribution', t('plan.field.contribution'), s.contribution, { step: 50, hint: t('plan.field.contribution.hint') })}
          ${numberField('p-minfunds', t('plan.field.minFunds'), s.minFunds, { step: 5, hint: t('plan.field.minFunds.hint') })}
          ${numberField('p-minetf', t('plan.field.minEtf'), s.minEtf, {
            step: 50,
            hint: t('plan.field.minEtf.hint', {
              fee: percent(o.etfFee, 2),
              minFee: price(o.etfMinFee),
              amount: money0(s.minEtf),
              effective: percent(feeAtMin, 2),
              optimal: money0(optimalEtfOrder(o)),
            }),
          })}
          ${rateBoxes}
        </div>
        <div class="plan-result"></div>
      </section>`),
  );

  const result = root.querySelector<HTMLElement>('.plan-result')!;
  const read = () => {
    const n = (id: string) => Math.max(Number(root.querySelector<HTMLInputElement>(id)!.value) || 0, 0);
    s.contribution = n('#p-contribution');
    s.minFunds = n('#p-minfunds');
    s.minEtf = n('#p-minetf');
    result.replaceChildren();
    computeAndPaint(result, m, ctx, o, s);
  };
  let wait: ReturnType<typeof setTimeout> | undefined;
  for (const i of root.querySelectorAll('.fields input')) {
    i.addEventListener('input', () => {
      clearTimeout(wait);
      wait = setTimeout(read, 250);
    });
  }
  computeAndPaint(result, m, ctx, o, s);
}

interface OrderRow extends ClassWeight {
  amount: number;
  units: number | null;
  price: number | null;
  isin: string;
  weightAfter: number | null;
  fixed: boolean;
  fixedIsins: string[];
}

function computeAndPaint(root: HTMLElement, m: Model, ctx: ViewContext, o: Orders, s: PlanState) {
  const classes = m.classes!.map((c) => ({ ...c }));
  const last = m.prices.n - 1;
  const fixed = fixedContribution(m.planClasses);
  const fixedSum = fixed.reduce((a, f) => a + f.amount, 0);
  const contribution = s.contribution ?? 0;
  const rest = Math.max(contribution - fixedSum, 0);

  const isinToBuy = (c: ClassWeight) => {
    if (c.currency) {
      const v = ctx.rate(c.currency.pair);
      if (typeof v === 'number') return isinForCurrency(c.currency, v);
    }
    return c.isins[0] ?? '';
  };
  const isEtf = classes.map((c) => c.etf);
  const minimum = classes.map((c) => (c.etf ? s.minEtf! : s.minFunds!));
  const buy = classes.map(isinToBuy);
  const priceToday = buy.map((i) => m.prices.cols.get(i)?.[last] ?? NaN);
  const { adjusted, units: whole } = toUnits(splitContribution(classes, rest, minimum), priceToday, isEtf);
  const inEuros = adjusted.map((_, i) => whole[i] === null);
  const rounded = wholeEuros(adjusted.filter((_, i) => inEuros[i]));
  let k = 0;
  const rows: OrderRow[] = classes.map((c, i) => ({
    ...c,
    amount: inEuros[i] ? rounded[k++]! : adjusted[i]!,
    units: whole[i]!,
    price: whole[i] === null ? null : priceToday[i]!,
    isin: buy[i]!,
    weightAfter: null,
    fixed: false,
    fixedIsins: [],
  }));
  const newTotal = rows.reduce((a, c) => a + c.value + c.amount, 0);
  for (const c of rows) c.weightAfter = newTotal ? (c.value + c.amount) / newTotal : 0;

  const orderRows: OrderRow[] = [
    ...rows.filter((c) => c.amount > 0),
    ...fixed
      .filter((f) => f.amount > 0)
      .map((f) => ({
        group: f.group,
        name: f.name,
        target: Number.NaN,
        etf: f.etf,
        isins: f.isins,
        currency: null,
        value: 0,
        weight: Number.NaN,
        deviation: 0,
        outOfBand: false,
        toTarget: 0,
        amount: f.amount,
        units: null,
        price: null,
        isin: '',
        weightAfter: null,
        fixed: true,
        fixedIsins: f.isins,
      })),
  ].sort((a, b) => Number(b.etf) - Number(a.etf)); // ETFs first: their market order holds cash

  const notes: Raw[] = [];
  if (contribution < fixedSum)
    notes.push(html`<p class="warning">${t('plan.fixedNotReached', { amount: money0(fixedSum) })}</p>`);

  // Currency transfers (at the extremes everything moves from one class to the other).
  for (const c of rows.filter((x) => x.currency)) {
    const v = ctx.rate(c.currency!.pair);
    if (typeof v !== 'number') continue;
    const tr = currencyTransfer(c.currency!, v);
    const p = tr && m.pos.find((x) => x.isin === tr.from);
    if (tr && p) {
      notes.push(
        html`<p class="warning">${t('plan.currencyTransfer', {
          rate: number(v, 4),
          name: c.name,
          from: fund(tr.from),
          to: fund(tr.to),
          amount: money0(p.value),
          units: units(p.units),
        })}</p>`,
      );
    }
  }

  const etfOrders = orderRows.filter((x) => x.units !== null);
  const total = orderRows.reduce((a, x) => a + x.amount, 0);
  root.append(el(html`<div>${notes}</div>`));
  if (!orderRows.length) {
    root.append(el(html`<p class="note">${t('plan.noOrders')}</p>`));
  } else {
    root.append(
      el(
        html`<p class="orders-total"><b>${money0(total)}</b> ${t('plan.inOrders', { count: orderRows.length })}</p>`,
      ),
    );
    root.append(
      table<OrderRow>(
        [
          { key: 'name', title: t('plan.col.class'), fmt: (v) => className(v as string) },
          {
            key: 'amount',
            title: t('plan.col.amount'),
            num: true,
            fmt: (v) => html`<b>${money0(v as number)}</b>`,
          },
          ...(etfOrders.length
            ? [
                {
                  key: 'units' as const,
                  title: t('plan.col.units'),
                  num: true,
                  fmt: (v: unknown) => (v === null || v === undefined ? '' : units(v as number, 0)),
                },
                {
                  key: 'price' as const,
                  title: t('col.price'),
                  num: true,
                  fmt: (v: unknown) => (v ? price(v as number) : ''),
                },
              ]
            : []),
          {
            key: 'isin',
            title: t('col.fund'),
            fmt: (v, r) =>
              r.fixed
                ? html`<span class="muted">${t('plan.youChoose', { funds: r.fixedIsins.map(fund).join(' / ') })}</span>`
                : html`${fund(v as string)}<span class="isin">${v as string}</span>`,
          },
          {
            key: 'weight',
            title: t('plan.col.now'),
            num: true,
            fmt: (v) => (Number.isNaN(v) ? '' : percent(v as number)),
          },
          {
            key: 'weightAfter',
            title: t('plan.col.after'),
            num: true,
            fmt: (v) => (v === null ? '' : percent(v as number)),
          },
          {
            key: 'target',
            title: t('plan.col.target'),
            num: true,
            fmt: (v) => (Number.isNaN(v) ? '' : percent(v as number)),
          },
        ],
        orderRows,
        { exportAs: t('plan.csv') },
      ),
    );
  }

  const foot: string[] = [];
  if (etfOrders.length) {
    const need = etfOrders.reduce((a, x) => a + x.amount, 0) + etfOrders.length * o.etfOrderMargin;
    foot.push(t('plan.foot.etf', { margin: money0(o.etfOrderMargin), need: money0(need) }));
  }
  const inCash = rest - rows.reduce((a, c) => a + c.amount, 0);
  if (inCash >= 1) foot.push(t('plan.foot.cash', { amount: money0(inCash) }));
  const fee = orderRows.filter((x) => x.etf).reduce((a, x) => a + etfFee(x.amount, o), 0);
  if (fee) foot.push(t('plan.foot.fee', { amount: money(fee) }));
  if (fixed.length)
    foot.push(
      t('plan.foot.fixed', {
        count: fixed.length,
        classes: list(fixed.map((f) => `${f.name} (${money0(f.amount)})`)),
      }),
    );
  const waiting = rows.filter((c) => c.etf && c.amount === 0 && c.toTarget > 0).map((c) => c.name);
  if (contribution > 0 && waiting.length)
    foot.push(
      t('plan.foot.waiting', { count: waiting.length, classes: list(waiting), min: money0(s.minEtf!) }),
    );
  const tactical = m.planClasses.filter((c) => c.tactical);
  if (tactical.length) {
    const totalPos = m.pos.reduce((a, p) => a + p.value, 0);
    const v = (c: (typeof tactical)[number]) =>
      m.pos.filter((p) => c.isins.includes(p.isin)).reduce((a, p) => a + p.value, 0);
    foot.push(
      t('plan.foot.tactical', {
        count: tactical.length,
        classes: list(
          tactical.map((c) => `${c.name} (${money0(v(c))}, ${percent(totalPos ? v(c) / totalPos : 0)})`),
        ),
      }),
    );
  }
  if (foot.length) root.append(el(html`<div class="footnotes">${foot.map((p) => html`<p>${p}</p>`)}</div>`));

  /* ---------- weights ---------- */
  root.append(weightsBlock(rows, o));

  /* ---------- rebalancing ---------- */
  const out = rows.filter((x) => x.outOfBand && !x.etf);
  const etfOut = rows.filter((x) => x.outOfBand && x.etf).map((x) => className(x.name));
  const moves = transfers(rows);
  const lead = moves.length
    ? t('plan.rebalance.transfers')
    : !out.length && !etfOut.length
      ? t('plan.rebalance.inBand')
      : !out.length
        ? t('plan.rebalance.fundsInBand')
        : t('plan.rebalance.noDonor');
  const rbNotes: string[] = [];
  if (etfOut.length) rbNotes.push(t('plan.rebalance.etf', { count: etfOut.length, classes: list(etfOut) }));
  if (rows.some((x) => x.outOfBand) && rest > 0) {
    const months = monthsToBand(rows, rest, minimum, 120, o);
    rbNotes.push(
      months
        ? t('plan.rebalance.months', { amount: money0(rest), count: months })
        : t('plan.rebalance.never', { amount: money0(rest) }),
    );
  }
  const rb = el(html`
    <div class="sub-block">
      ${section(t('plan.rebalance.title'), lead)}
      ${rbNotes.length ? html`<ul class="rb-notes">${rbNotes.map((n) => html`<li>${n.trim()}</li>`)}</ul>` : ''}
    </div>`);
  root.append(rb);
  if (moves.length) {
    rb.append(
      table<Transfer>(
        [
          { key: 'from', title: t('plan.col.from'), fmt: (v) => className(v as string) },
          { key: 'to', title: t('plan.col.to'), fmt: (v) => className(v as string) },
          {
            key: 'amount',
            title: t('col.amount'),
            num: true,
            fmt: (v) => html`<b>${money0(v as number)}</b>`,
          },
        ],
        moves,
      ),
    );
  }
  rb.append(
    el(
      html`<p class="note band-note">${t('plan.rebalance.criteria', {
        abs: number(o.absoluteBand * 100, 0),
        rel: number(o.relativeBand * 100, 0),
      })} <a class="link" href="#settings/orders">${t('plan.rebalance.change')}</a></p>`,
    ),
  );
}

/** One row per class: a bar with the allowed band shaded and the target marked, the figures and
 *  what is missing or over. Classes go under their group when the plan uses groups. */
function weightsBlock(rows: readonly ClassWeight[], o: Orders): HTMLElement {
  const top = Math.max(...rows.map((x) => Math.max(x.weight, x.target + bandWidth(x.target, o))), 0.01);
  const scale = top * 1.05;
  const pos = (v: number) => (Math.min(Math.max(v, 0), scale) / scale) * 100;
  const status = (x: ClassWeight) =>
    x.outOfBand
      ? html`<span class="w-status bad">${t(x.toTarget > 0 ? 'plan.weights.under' : 'plan.weights.over', { amount: money0(Math.abs(x.toTarget)) })}</span>`
      : html`<span class="w-status">${t('plan.weights.inBand')}</span>`;
  const row = (x: ClassWeight) => {
    const w = bandWidth(x.target, o);
    const from = pos(x.target - w);
    const name = className(x.name);
    return html`
      <div class="w-row${x.outOfBand ? ' out' : ''}">
        <span class="w-name" title="${name}">${name}</span>
        <span class="w-track">
          <i class="w-band" style="left:${from}%;width:${pos(x.target + w) - from}%"></i>
          <i class="w-fill" style="width:${pos(x.weight)}%"></i>
          ${x.target > 0 ? html`<i class="w-target" style="left:${pos(x.target)}%"></i>` : ''}
        </span>
        <span class="w-now">${percent(x.weight)}</span>
        <span class="w-of">${t('plan.weights.of', { target: percent(x.target) })}</span>
        <span class="w-dev">${pp(x.deviation)}</span>
        ${status(x)}
      </div>`;
  };
  const grouped = rows.some((x) => x.group && x.group !== OUTSIDE_PLAN);
  const groups = new Map<string, ClassWeight[]>();
  for (const x of rows) {
    const label = x.group === OUTSIDE_PLAN ? t('plan.outside') : x.group || t('plan.noGroup');
    groups.set(label, [...(groups.get(label) ?? []), x]);
  }
  const body = grouped
    ? [...groups].map(([label, xs]) => {
        const weight = xs.reduce((a, x) => a + x.weight, 0);
        const target = xs.reduce((a, x) => a + x.target, 0);
        return html`
          <div class="w-group">
            <span class="w-name">${label}</span><span></span>
            <span class="w-now">${percent(weight)}</span>
            <span class="w-of">${t('plan.weights.of', { target: percent(target) })}</span>
            <span class="w-dev">${pp(weight - target)}</span><span></span>
          </div>
          ${xs.map(row)}`;
      })
    : rows.map(row);
  return el(html`
    <div class="sub-block weights">
      ${section(t('plan.weights.title'), t('plan.weights.legend'))}
      <div class="w-list${grouped ? ' grouped' : ''}">${body}</div>
    </div>`);
}

/* ---------- projection ---------- */

function projectionBlock(root: HTMLElement, m: Model, s: PlanState) {
  const last12 = m.closedMonths.slice(-12);
  const mean12 = last12.length ? Math.max(last12.reduce((a, x) => a + x, 0) / last12.length, 0) : 0;
  s.projContribution ??= Math.round(mean12 / 10) * 10;
  s.projReturn ??= 10;
  s.projYears ??= 15;
  s.projGoal ??= 0;

  const box = el(html`
    <section class="block proj">
      <div class="proj-head"></div>
      <div class="fields">
        ${numberField('y-contribution', t('plan.proj.contribution'), s.projContribution, { step: 50, hint: t('plan.proj.contribution.hint') })}
        ${numberField('y-return', t('plan.proj.return'), s.projReturn, { step: 0.5, min: -10, max: 20, hint: t('plan.proj.return.hint') })}
        ${numberField('y-years', t('plan.proj.years'), s.projYears, { step: 1, min: 1, max: 50 })}
        ${numberField('y-goal', t('plan.proj.goal'), s.projGoal, { step: 10000, hint: t('plan.proj.goal.hint') })}
      </div>
      <div class="chart g-proj"></div>
    </section>`);
  root.append(box);
  let ch: Chart | null = null;

  const paint = () => {
    const months = Math.round(s.projYears!) * 12;
    const [central, low, high] = [0, -PROJECTION_MARGIN, PROJECTION_MARGIN].map((d) =>
      projection(m.currentValue, s.projContribution!, s.projReturn! / 100 + d, months),
    ) as [number[], number[], number[]];
    const days = central.map((_, i) => addMonths(m.today, i));
    const contributed = central.map((_, i) => m.invested + s.projContribution! * i);
    let reading = t('plan.proj.reading', {
      contribution: money0(s.projContribution),
      ret: number(s.projReturn, 1),
      count: s.projYears!,
      value: money0(central[months]),
      contributed: money0(contributed[months]),
      margin: number(PROJECTION_MARGIN * 100, 0),
      low: money0(low[months]),
      high: money0(high[months]),
    });
    const goal = s.projGoal!;
    if (goal > 0) {
      if (m.currentValue >= goal) reading += t('plan.proj.goalPassed', { goal: money0(goal) });
      else {
        const i = central.findIndex((v) => v >= goal);
        reading +=
          i >= 0
            ? t('plan.proj.goalReached', { goal: money0(goal), month: monthLong(monthKey(days[i]!)) })
            : t('plan.proj.goalMissed', { goal: money0(goal) });
      }
    }
    box.querySelector('.proj-head')!.innerHTML = String(section(t('plan.proj.title'), reading));
    const c = colors();
    const pts = (a: number[]) => a.map((v, i) => [days[i]! * MS_DAY, v]);
    const nValue = t('evo.value');
    const nContrib = t('evo.contributed');
    const row = (colour: string, name: string, text: string) =>
      `<div class="tt-row"><i style="background:${esc(colour)}"></i>${esc(name)}<b>${esc(text)}</b></div>`;
    const option = {
      legend: legend({ data: [nValue, nContrib] }),
      grid: { left: 4, right: 16, top: 36, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        formatter: (ps: { dataIndex: number }[]) => {
          const i = ps[0]!.dataIndex;
          return `<div class="tt"><div class="tt-head">${esc(monthLong(monthKey(days[i]!)))}</div>${row(c.accent, nValue, money0(central[i]))}${row(c.accentSoft, t('plan.proj.range'), `${money0(low[i])} – ${money0(high[i])}`)}${row(c.neutral, nContrib, money0(contributed[i]))}</div>`;
        },
      },
      xAxis: timeAxis(),
      yAxis: valueAxis(moneyCompact),
      series: [
        {
          name: 'low',
          type: 'line',
          data: pts(low),
          stack: 'range',
          symbol: 'none',
          lineStyle: { opacity: 0 },
          silent: true,
        },
        {
          name: 'range',
          type: 'line',
          data: high.map((v, i) => [days[i]! * MS_DAY, v - low[i]!]),
          stack: 'range',
          symbol: 'none',
          lineStyle: { opacity: 0 },
          areaStyle: { color: c.accent, opacity: 0.12 },
          silent: true,
        },
        {
          name: nValue,
          type: 'line',
          data: pts(central),
          symbol: 'none',
          lineStyle: { color: c.accent, width: 2.5 },
          itemStyle: { color: c.accent },
          markLine:
            goal > 0 && goal <= Math.max(...high) * 1.2
              ? {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: c.neutral, type: 'dashed' },
                  label: { formatter: t('plan.proj.goalLine'), color: c.text2, position: 'insideStartTop' },
                  data: [{ yAxis: goal }],
                }
              : undefined,
        },
        {
          name: nContrib,
          type: 'line',
          data: pts(contributed),
          symbol: 'none',
          lineStyle: { color: c.neutral, width: 2, type: [2, 4] },
          itemStyle: { color: c.neutral },
        },
      ],
    };
    if (ch) updateChart(ch, option);
    else ch = chart(box.querySelector<HTMLElement>('.g-proj')!, option, 380);
  };
  let wait: ReturnType<typeof setTimeout> | undefined;
  for (const i of box.querySelectorAll('.fields input')) {
    i.addEventListener('input', () => {
      clearTimeout(wait);
      wait = setTimeout(() => {
        const n = (id: string) => Number(box.querySelector<HTMLInputElement>(id)!.value) || 0;
        s.projContribution = Math.max(n('#y-contribution'), 0);
        s.projReturn = Math.min(Math.max(n('#y-return'), -10), 20);
        s.projYears = Math.min(Math.max(Math.round(n('#y-years')), 1), 50);
        s.projGoal = Math.max(n('#y-goal'), 0);
        paint();
      }, 250);
    });
  }
  paint();
}
