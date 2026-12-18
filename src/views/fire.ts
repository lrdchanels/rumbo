// FIRE: progress towards living off the portfolio by withdrawing each year a share of what it is
// worth, and how that salary would have held up since 1871. Reads config.fire and the FIFO lots of
// the tax report (with the cost transfers carry). The calculations are in lib/fire.ts.

import { t } from '../i18n';
import { addMonths, monthKey, yearOf } from '../lib/dates';
import { errorMessage, toAppError } from '../lib/errors';
import {
  type Accumulation,
  accumulate,
  atGoal,
  contributedSince,
  expectedAt,
  type FireConfig,
  goalForFloor,
  historicalPath,
  history,
  historyStarts,
  type Lot,
  lotsOf,
  MAX_MONTHS,
  monthsBetween,
  netFor,
  objectivePath,
  type Params,
  pace,
  paramsOf,
  requiredReturn,
  type WithdrawalYear,
  withdrawalPhase,
  yearlySale,
} from '../lib/fire';
import { checkHistory, type HistoryProblem, lastYear, newerHistory, parseShiller } from '../lib/history';
import { BUNDLED_HISTORY } from '../lib/history-data';
import { OUTSIDE_PLAN, weightsByClass } from '../lib/plan';
import { valueSeries } from '../lib/series';
import { type Model, nameOf } from '../model';
import { platform } from '../platform';
import { store } from '../store';
import { categoryAxis, chart, colors, legend, MS_DAY, timeAxis, valueAxis } from '../ui/charts';
import { section, segmented } from '../ui/components';
import {
  fundName,
  money0,
  moneyCompact,
  moneySigned,
  monthLong,
  number,
  percent,
  signClass,
  units,
} from '../ui/format';
import { el, esc, html, type Raw } from '../ui/html';
import { table } from '../ui/table';
import { toast } from '../ui/toast';
import type { View, ViewContext } from './types';

/** Withdrawal path drawn: the configured returns, or the median or worst historical period. */
type PathKind = 'objective' | 'median' | 'worst';
const PATHS: readonly PathKind[] = ['objective', 'median', 'worst'];

interface FireState {
  path?: PathKind;
  /** Year in which the user would like to arrive (what-if). */
  byYear?: number;
}

/** Above this return the arrival date is flagged as optimistic (long-run global equity: 7–8 %). */
const OPTIMISTIC = 8;

export const fund = (isin: string) => fundName(nameOf(isin));

/** The record in use: a downloaded one when it is newer and passes the check, else the bundled one. */
const currentHistory = () => newerHistory(BUNDLED_HISTORY, store.history.value.data);
const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);

/** Everything the view paints, from the model and the configuration. */
function compute(m: Model, cfg: FireConfig) {
  const p = paramsOf(cfg, currentHistory(), m.today);
  const excluded = new Set(cfg.excluded);
  const included = (isin: string) => !excluded.has(isin);
  const pos = m.pos.filter((x) => included(x.isin) && Number.isFinite(x.value));
  const capital = sum(pos.map((x) => x.value));
  const nav = new Map(m.pos.map((x) => [x.isin, x.nav]));
  const lots = lotsOf(
    m.tax.open,
    (i) => nav.get(i) ?? Number.NaN,
    (i) => nav.has(i) && included(i),
  );
  const acc = accumulate(lots, p, m.today);
  const coast = accumulate(lots, p, m.today, { contribution: 0 });
  const salaryNow = netFor(p.rate * capital, lots, p) / 12;
  const sale = sellThisYear(m, pos, nav, included, capital, p);
  const start = cfg.start;
  const contributed = start ? contributedSince(m.mov, start.day, included) : 0;
  return {
    p,
    cfg,
    included,
    pos,
    capital,
    lots,
    acc,
    coast,
    salaryNow,
    sale,
    // The pace needs a month to mean anything.
    pace:
      start && monthsBetween(start.day, m.today) >= 1
        ? pace(start, m.today, capital, contributed, acc.fireMonth, p)
        : null,
  };
}
type Fire = ReturnType<typeof compute>;

/** This year's sale: `rate` of the capital over the plan classes (all the funds as one when there is
 *  no plan) and the fixed and tactical ones, each fund with its own FIFO lots. */
function sellThisYear(
  m: Model,
  pos: Model['pos'],
  nav: ReadonlyMap<string, number>,
  included: (isin: string) => boolean,
  capital: number,
  p: Params,
) {
  const fundLots = new Map(
    pos.map((x) => [
      x.isin,
      lotsOf(
        m.tax.open.filter((l) => l.isin === x.isin),
        () => nav.get(x.isin) ?? Number.NaN,
        included,
      ),
    ]),
  );
  const inClass = new Set(m.planClasses.flatMap((c) => c.isins));
  const worthOf = (isins: readonly string[]) =>
    sum(pos.filter((x) => isins.includes(x.isin)).map((x) => x.value));
  // Fixed and tactical classes are apart from the weights: they give their share without a target.
  const apart = m.planClasses
    .filter((c) => c.fixed || c.tactical)
    .map((c) => ({ name: c.name, value: worthOf(c.isins), target: null, isins: c.isins }));
  const classes = m.planClasses.length
    ? [
        ...weightsByClass(pos, m.planClasses, store.config.value.orders).map((c) => ({
          ...c,
          isins: c.name === OUTSIDE_PLAN ? pos.map((x) => x.isin).filter((i) => !inClass.has(i)) : c.isins,
        })),
        ...apart,
      ]
    : [{ name: '', value: capital, target: 1, isins: pos.map((x) => x.isin) }];
  return yearlySale(classes, fundLots, p.rate * capital, capital, p);
}

/** Starting point to measure the pace from: today, with today's capital and expected arrival. */
export function startPoint(m: Model, cfg: FireConfig): NonNullable<FireConfig['start']> {
  const f = compute(m, cfg);
  return { day: m.today, capital: f.capital, fireMonth: f.acc.fireMonth };
}

const arrivalMonth = (m: Model, months: number) => monthKey(addMonths(m.today, months));
const ageAt = (cfg: FireConfig, m: Model, months: number) =>
  cfg.birthYear > 0 ? yearOf(addMonths(m.today, months)) - cfg.birthYear : null;
const yearsMonths = (months: number) => {
  const y = Math.floor(months / 12);
  const mm = months % 12;
  if (!y) return t('fire.months', { count: mm });
  const years = t('fire.years', { count: y });
  return mm ? t('fire.yearsMonths', { years, months: t('fire.months', { count: mm }) }) : years;
};

export const fire: View = {
  id: 'fire',
  title: 'nav.fire',
  icon: 'flag',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const cfg = store.config.value.fire;
    const s = ctx.state as FireState;
    if (!(cfg.net > 0)) {
      root.append(
        el(html`
          <section class="block">
            ${section(t('fire.title'), t('fire.intro'))}
            <p class="note fire-lead">${t('fire.intro.more')}</p>
            <p class="fire-cta"><a class="btn primary" href="#settings/fire">${t('fire.configure.first')}</a></p>
          </section>`),
      );
      return;
    }
    const f = compute(m, cfg);
    root.append(headBlock(m, f));
    if (f.sale.rows.length) root.append(saleBlock(f));
    root.append(arrivalBlock(m, f, s, ctx));
    robustnessBlock(root, m, f, s, ctx);
  },
};

/* ---------- figures at a glance ---------- */

function headBlock(m: Model, f: Fire): HTMLElement {
  const { acc, capital, cfg } = f;
  const reached = capital / acc.target;
  const fig = (label: string, value: string | Raw, note: string | Raw = '', cls = '') =>
    html`<div class="fig"><span>${label}</span><b class="${cls}">${value}</b>${note ? html`<small>${note}</small>` : ''}</div>`;
  const left = acc.target - capital;
  const when =
    acc.fireMonth === null
      ? fig(t('fire.fig.arrival'), t('fire.never'), t('fire.never.note'))
      : acc.fireMonth === 0
        ? fig(t('fire.fig.arrival'), t('fire.now'), t('fire.now.note'), 'up')
        : fig(
            t('fire.fig.arrival'),
            monthLong(arrivalMonth(m, acc.fireMonth)),
            ageAt(cfg, m, acc.fireMonth) !== null
              ? t('fire.inAge', { time: yearsMonths(acc.fireMonth), age: ageAt(cfg, m, acc.fireMonth)! })
              : t('fire.in', { time: yearsMonths(acc.fireMonth) }),
          );
  const pc = f.pace;
  const paceFig = !pc
    ? fig(t('fire.fig.pace'), '—', cfg.start ? t('fire.pace.tooSoon') : t('fire.pace.noStart'))
    : fig(
        t('fire.fig.pace'),
        moneySigned(pc.gap),
        pc.monthsAhead === null
          ? t(pc.gap >= 0 ? 'fire.pace.ahead' : 'fire.pace.behind')
          : pc.monthsAhead === 0
            ? t('fire.pace.onTime')
            : t(pc.monthsAhead > 0 ? 'fire.pace.monthsAhead' : 'fire.pace.monthsBehind', {
                count: Math.abs(pc.monthsAhead),
              }),
        signClass(pc.gap, 0.5),
      );
  return el(html`
    <section class="block">
      ${section(
        t('fire.title'),
        t('fire.sub', { net: money0(cfg.net), rate: number(cfg.rate, 1) }),
        html`<a class="btn small" href="#settings/fire">${t('fire.configure')}</a>`,
      )}
      <div class="figs fire-figs">
        ${fig(t('fire.fig.capital'), money0(capital), t('fire.fig.capital.note', { count: f.pos.length }))}
        ${fig(t('fire.fig.target'), money0(acc.target), t('fire.fig.target.note', { rate: number(cfg.rate, 1) }))}
        ${fig(
          t('fire.fig.reached'),
          percent(Math.min(reached, 9.99), 1),
          left > 0 ? t('fire.fig.left', { amount: money0(left) }) : t('fire.fig.passed'),
        )}
        ${when}
        ${fig(t('fire.fig.salary'), t('fire.perMonth', { amount: money0(f.salaryNow) }), t('fire.fig.salary.note', { rate: number(cfg.rate, 1), net: money0(cfg.net) }))}
        ${paceFig}
      </div>
      <div class="fire-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(reached, 1) * 100)}" aria-label="${t('fire.fig.reached')}">
        <i style="width:${Math.min(reached, 1) * 100}%"></i>
      </div>
    </section>`);
}

/* ---------- this year's withdrawal ---------- */

function saleBlock(f: Fire): HTMLElement {
  const { sale, cfg, acc } = f;
  const nav = new Map(f.pos.map((x) => [x.isin, x.nav]));
  const className = (c: string) => (c === OUTSIDE_PLAN ? t('plan.outside') : c || '—');
  const rows = sale.rows.map((r) => ({ ...r, units: r.amount / (nav.get(r.isin) ?? Number.NaN) }));
  const saving = sale.taxFifo - sale.tax;
  const box = el(html`
    <section class="block">
      ${section(t('fire.sale.title'), t(acc.fireMonth === 0 ? 'fire.sale.reached' : 'fire.sale.before', { rate: number(cfg.rate, 1) }))}
      <div class="sale-table"></div>
      <p class="fire-line">${t('fire.sale.total', {
        gross: money0(sale.gross),
        tax: money0(sale.tax),
        net: money0(sale.net / 12),
      })}${saving > 1 ? html` ${t('fire.sale.saving', { amount: money0(saving) })}` : ''}</p>
      <p class="note">${t('fire.sale.note')}</p>
    </section>`);
  box.querySelector('.sale-table')!.replaceWith(
    table(
      [
        { key: 'isin', title: t('fire.sale.col.fund'), fmt: (v) => fund(v as string) },
        { key: 'group', title: t('fire.sale.col.class'), fmt: (v) => className(v as string) },
        { key: 'amount', title: t('fire.sale.col.amount'), num: true, fmt: (v) => money0(v as number) },
        {
          key: 'units',
          title: t('fire.sale.col.units'),
          num: true,
          minor: true,
          fmt: (v) => units(v as number),
        },
        { key: 'gain', title: t('fire.sale.col.gain'), num: true, fmt: (v) => money0(v as number) },
      ],
      rows,
    ),
  );
  return box;
}

/* ---------- when you arrive ---------- */

function arrivalBlock(m: Model, f: Fire, s: FireState, ctx: ViewContext): HTMLElement {
  const { acc, coast, cfg, p } = f;
  const lines: (string | Raw)[] = [];
  if (acc.fireMonth !== null && acc.fireMonth > 0) {
    const level = (1 + p.inflation) ** (acc.fireMonth / 12);
    lines.push(
      t('fire.arrival.reading', {
        ret: number(cfg.ret, 1),
        contribution: money0(cfg.contribution),
        nominal: money0(acc.target * level),
        tax: percent(acc.taxRate, 1),
      }),
    );
    lines.push(
      coast.fireMonth === null
        ? t('fire.coast.never')
        : t('fire.coast', { month: monthLong(arrivalMonth(m, coast.fireMonth)) }),
    );
  } else if (acc.fireMonth === 0) {
    lines.push(t('fire.arrival.now', { tax: percent(acc.taxRate, 1) }));
  } else {
    lines.push(t('fire.arrival.never', { ret: number(cfg.ret, 1) }));
  }
  if (f.pace && cfg.start) {
    const pc = f.pace;
    lines.push(
      t('fire.pace.reading', {
        date: monthLong(monthKey(cfg.start.day)),
        expected: money0(pc.expected),
        capital: money0(f.capital),
        contributions: moneySigned(pc.byContributions),
        market: moneySigned(pc.byMarket),
      }),
    );
  }
  if (cfg.ret > OPTIMISTIC) lines.push(t('fire.optimistic', { ret: number(cfg.ret, 1) }));

  // What-if: the return needed to arrive in a given year.
  const thisYear = yearOf(m.today);
  s.byYear ??= acc.fireMonth ? yearOf(addMonths(m.today, acc.fireMonth)) - 2 : thisYear + 10;
  const months = Math.max((s.byYear - thisYear) * 12, 1);
  const needed = months <= MAX_MONTHS ? requiredReturn(f.lots, p, m.today, months) : null;

  const box = el(html`
    <section class="block">
      ${section(t('fire.arrival.title'))}
      ${lines.map((l) => html`<p class="fire-line">${l}</p>`)}
      <div class="fields fire-whatif">
        <label class="field"><span>${t('fire.whatif.year')}</span><input type="number" class="by-year" value="${s.byYear}" min="${thisYear + 1}" max="${thisYear + 50}" step="1"><small>${t('fire.whatif.year.hint')}</small></label>
        <p class="fire-whatif-result">${
          needed === null
            ? t('fire.whatif.impossible')
            : needed <= -0.2
              ? t('fire.whatif.any')
              : t('fire.whatif.result', { ret: percent(needed, 1) })
        }</p>
      </div>
      <div class="chart g-fire"></div>
    </section>`);
  box.querySelector('.by-year')!.addEventListener('change', (e) => {
    const v = Math.round(Number((e.target as HTMLInputElement).value));
    if (v > thisYear && v <= thisYear + 50) {
      s.byYear = v;
      ctx.rerender();
    }
  });
  requestAnimationFrame(() => projectionChart(box.querySelector<HTMLElement>('.g-fire')!, m, f, acc));
  return box;
}

function projectionChart(node: HTMLElement, m: Model, f: Fire, acc: Accumulation) {
  if (!node.isConnected) return;
  const c = colors();
  const { p, cfg } = f;
  const at = (months: number) => addMonths(m.today, months) * MS_DAY;
  const deflate = (v: number, day: number) => v * (1 + p.inflation) ** ((m.today - day) / 365.25);
  const series: object[] = [
    {
      name: t('fire.chart.projected'),
      type: 'line',
      data: acc.real.map((v, i) => [at(i), v]),
      symbol: 'none',
      lineStyle: { color: c.accent, width: 2.5 },
      itemStyle: { color: c.accent },
      markLine: {
        silent: true,
        symbol: 'none',
        lineStyle: { color: c.neutral, type: 'dashed' },
        label: { formatter: t('fire.chart.target'), color: c.text2, position: 'insideStartTop' },
        data: [{ yAxis: acc.target }],
      },
    },
  ];
  const start = cfg.start;
  if (start && start.day < m.today) {
    const value = valueSeries(
      m.mov.filter((o) => f.included(o.isin)),
      m.prices,
    );
    const real: [number, number][] = [];
    for (let i = Math.max(start.day - m.cal.d0, 0); i < value.length; i += 7) {
      const d = m.cal.d0 + i;
      if (Number.isFinite(value[i]!)) real.push([d * MS_DAY, deflate(value[i]!, d)]);
    }
    const months = Math.floor(monthsBetween(start.day, m.today));
    const expected: [number, number][] = [];
    for (let k = 0; k <= months; k++) {
      const d = addMonths(start.day, k);
      expected.push([d * MS_DAY, deflate(expectedAt(start, p, k).expected, d)]);
    }
    series.push(
      {
        name: t('fire.chart.actual'),
        type: 'line',
        data: real,
        symbol: 'none',
        lineStyle: { color: c.up, width: 2 },
        itemStyle: { color: c.up },
      },
      {
        name: t('fire.chart.expected'),
        type: 'line',
        data: expected,
        symbol: 'none',
        lineStyle: { color: c.neutral, width: 1.5, type: [2, 4] },
        itemStyle: { color: c.neutral },
      },
    );
  }
  chart(
    node,
    {
      legend: legend(),
      grid: { left: 4, right: 16, top: 36, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        valueFormatter: (v: number) => money0(v),
      },
      xAxis: timeAxis(),
      yAxis: valueAxis(moneyCompact),
      series,
    },
    340,
  );
}

/* ---------- the plan in history ---------- */

/** The historical record takes a moment: kept while nothing changes. */
let cached: { key: string; hist: ReturnType<typeof history> } | null = null;
let cachedFloor: { key: string; acc: Accumulation | null } | null = null;

const keyOf = (lots: readonly Lot[], p: Params, ...more: unknown[]) =>
  JSON.stringify([
    { ...p, history: [p.history.from, lastYear(p.history)] },
    lots.map((l) => [l.day, l.cost, l.value]),
    more,
  ]);

function historical(lots: readonly Lot[], p: Params) {
  const key = keyOf(lots, p);
  if (cached?.key !== key) cached = { key, hist: history(lots, p) };
  return cached.hist;
}

/** The goal whose worst period still pays the fixed expenses (several runs of the record). */
function floorGoal(m: Model, f: Fire) {
  const key = keyOf(f.lots, f.p, f.cfg.fixed, f.cfg.birthYear, m.today);
  if (cachedFloor?.key !== key)
    cachedFloor = {
      key,
      acc: goalForFloor(f.lots, f.p, m.today, f.cfg.fixed * 12, (months) => goalParams(m, f, months)),
    };
  return cachedFloor.acc;
}

/** The parameters of the withdrawal phase for a goal `months` away: the tax limits as they will be
 *  then and, with a known age, the simulation stopped at 100. */
function goalParams(m: Model, f: Fire, months: number): Params {
  const age = ageAt(f.cfg, m, months);
  const { horizon } = f.p;
  return {
    ...atGoal(f.p, months),
    horizon: age === null ? horizon : Math.max(Math.min(horizon, 100 - age), 1),
  };
}

/** What the fixed expenses need, or the general warning when none are given. */
function expensesLine(m: Model, f: Fire, minSalary: number): string {
  const { cfg, acc } = f;
  if (!(cfg.fixed > 0))
    return minSalary >= f.p.net - 0.5
      ? t('fire.hist.expenses.never')
      : t('fire.hist.expenses', { amount: money0(minSalary / 12), net: money0(cfg.net) });
  const amount = money0(cfg.fixed);
  if (minSalary >= cfg.fixed * 12 - 0.5) return t('fire.hist.fixed.fits', { amount });
  const g = floorGoal(m, f);
  if (!g || g.fireMonth === null) return t('fire.hist.fixed.never', { amount });
  if (g.fireMonth === 0) return t('fire.hist.fixed.now', { amount, target: money0(g.target) });
  return t('fire.hist.fixed.need', {
    amount,
    target: money0(g.target),
    month: monthLong(arrivalMonth(m, g.fireMonth)),
    later: yearsMonths(Math.max(g.fireMonth - (acc.fireMonth ?? 0), 0)),
  });
}

/** Why a downloaded record is not used, in words. */
const problemText = (p: HistoryProblem): string =>
  ({
    start: t('fire.data.problem.start'),
    short: t('fire.data.problem.short'),
    shape: t('fire.data.problem.shape'),
    values: t('fire.data.problem.values'),
    changed: t('fire.data.problem.changed'),
    means: t('fire.data.problem.means'),
  })[p];

/** Downloads Shiller's data and keeps it when it is newer and passes the check. */
async function updateHistory(
  current: Params['history'],
): Promise<{ text: string; error?: boolean; updated?: boolean }> {
  let next: Params['history'];
  try {
    next = parseShiller(await platform.fetchHistory());
  } catch (e) {
    if (toAppError(e).kind === 'offline') return { text: t('fire.data.offline'), error: true };
    return { text: t('fire.data.failed', { error: errorMessage(e) }), error: true };
  }
  const problem = checkHistory(next, current);
  if (problem) return { text: t('fire.data.rejected', { reason: problemText(problem) }), error: true };
  if (lastYear(next) <= lastYear(current))
    return { text: t('fire.data.upToDate', { year: lastYear(current) }) };
  await store.history.update((d) => {
    d.data = next;
  });
  return { text: t('fire.data.updated', { year: lastYear(next) }), updated: true };
}

/** Which years the record covers, with the button that looks for newer ones. */
function dataLine(current: Params['history'], ctx: ViewContext): HTMLElement {
  const line = el(
    html`<p class="note fire-data">${t('fire.data', { from: current.from, to: lastYear(current) })} <button class="btn small" data-do="fetchHistory">${t('fire.data.fetch')}</button></p>`,
  );
  line.querySelector('[data-do="fetchHistory"]')!.addEventListener('click', async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    const result = await updateHistory(current);
    b.disabled = false;
    toast(result.text, result.error ? 'error' : 'ok');
    if (result.updated) ctx.rerender();
  });
  return line;
}

function robustnessBlock(root: HTMLElement, m: Model, f: Fire, s: FireState, ctx: ViewContext) {
  const { p, cfg, acc } = f;
  if (acc.fireMonth === null || !acc.lots.length) {
    const box = el(
      html`<section class="block">${section(t('fire.robust.title'), t('fire.robust.never'))}</section>`,
    );
    box.append(dataLine(p.history, ctx));
    root.append(box);
    return;
  }
  const ageStart = ageAt(cfg, m, acc.fireMonth);
  const ps = goalParams(m, f, acc.fireMonth);
  const h = historical(acc.lots, ps);
  const starts = historyStarts(ps.history);
  const fig = (label: string, value: string, note = '', cls = '') =>
    html`<div class="fig"><span>${label}</span><b class="${cls}">${value}</b>${note ? html`<small>${note}</small>` : ''}</div>`;
  const perMonth = (v: number) => t('fire.perMonth', { amount: money0(v / 12) });

  const kind = PATHS.includes(s.path as PathKind) ? (s.path as PathKind) : 'worst';
  const startYear = kind === 'median' ? h.medianYear : h.minYear;
  const path =
    kind === 'objective' ? objectivePath(ps, ps.horizon) : historicalPath(ps, startYear, ps.horizon);
  // Year of the phase in which a historical period runs past the record and starts again from its first year.
  const wrapAt = kind === 'objective' ? null : lastYear(ps.history) - startYear + 1;
  const wraps = wrapAt !== null && wrapAt < ps.horizon;
  const w = withdrawalPhase(acc.lots, ps, path);
  const pathNames: Record<PathKind, string> = {
    objective: t('fire.path.objective', { ret: number(cfg.ret, 1) }),
    median: t('fire.path.median', { year: h.medianYear }),
    worst: t('fire.path.worst', { year: h.minYear }),
  };
  const yearLabel = (y: number) =>
    ageStart !== null ? t('fire.age', { age: ageStart + y }) : t('fire.yearN', { n: y + 1 });

  const box = el(html`
    <section class="block">
      ${section(
        t('fire.robust.title'),
        t('fire.robust.sub', {
          from: ps.history.from,
          to: starts.at(-1)!,
          periods: h.periods,
          years: ps.horizon,
          haircut: number(cfg.equityHaircut, 1),
        }),
      )}
      <div class="figs fire-figs">
        ${fig(t('fire.hist.minSalary'), perMonth(h.minSalary), t('fire.hist.from', { year: h.minYear }), h.minSalary < ps.net - 0.5 ? 'down' : 'up')}
        ${fig(t('fire.hist.medianSalary'), perMonth(h.medianSalary), t('fire.hist.from', { year: h.medianYear }))}
        ${fig(t('fire.hist.below'), number(h.below, 1), t('fire.hist.below.note', { years: ps.horizon }))}
        ${fig(t('fire.hist.end', { years: ps.horizon }), money0(h.medianEnd), t('fire.hist.end.worst', { amount: money0(h.worstEnd) }))}
      </div>
      <p class="fire-line fire-expenses">${expensesLine(m, f, h.minSalary)}</p>
      <p class="note">${t(cfg.wealthRate > 0 ? 'fire.hist.taxWealth' : 'fire.hist.tax', { rate: percent(h.taxRate, 1) })}</p>
    </section>`);
  box.append(dataLine(ps.history, ctx));

  const sim = el(html`
    <section class="block">
      ${section(
        t('fire.sim.title'),
        t('fire.sim.sub', { years: ps.horizon }),
        segmented(
          'path',
          PATHS.map((q) => ({ value: q, text: pathNames[q] })),
          kind,
        ),
      )}
      <div class="chart g-sim"></div>
      <p class="note">${t('fire.sim.rule', { rate: number(cfg.rate, 1) })}${kind === 'worst' ? ` ${t('fire.sim.worst')}` : ''}${
        wraps ? ` ${t('fire.sim.wrap', { to: lastYear(ps.history), from: ps.history.from })}` : ''
      }</p>
    </section>`);
  root.append(box, sim);
  sim.querySelector('[data-seg="path"]')!.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-value]');
    if (b) {
      s.path = b.dataset.value as PathKind;
      ctx.rerender();
    }
  });
  requestAnimationFrame(() =>
    simChart(sim.querySelector<HTMLElement>('.g-sim')!, w.years, yearLabel, wraps ? wrapAt : null),
  );
}

/** Capital and salary year by year along one withdrawal path, in today's euros; a dashed line where
 *  the record starts again (`wrapAt`). */
function simChart(
  node: HTMLElement,
  years: WithdrawalYear[],
  yearLabel: (y: number) => string,
  wrapAt: number | null,
) {
  if (!node.isConnected) return;
  const c = colors();
  const row = (colour: string, name: string, text: string) =>
    `<div class="tt-row"><i style="background:${esc(colour)}"></i>${esc(name)}<b>${esc(text)}</b></div>`;
  chart(
    node,
    {
      legend: legend(),
      grid: { left: 4, right: 4, top: 36, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        formatter: (ps: { dataIndex: number }[]) => {
          const y = years[ps[0]!.dataIndex]!;
          return `<div class="tt"><div class="tt-head">${esc(yearLabel(y.year))}</div>${row(
            c.accent,
            t('fire.sim.capital'),
            money0(y.capital),
          )}${row(c.up, t('fire.sim.salary'), t('fire.perMonth', { amount: money0(y.salary / 12) }))}${row(
            c.text3,
            t('fire.sim.tax'),
            money0(y.tax),
          )}</div>`;
        },
      },
      xAxis: categoryAxis(years.map((y) => yearLabel(y.year))),
      yAxis: [valueAxis(moneyCompact), valueAxis(moneyCompact, { splitLine: { show: false } })],
      series: [
        {
          name: t('fire.sim.capital'),
          type: 'line',
          symbol: 'none',
          data: years.map((y) => y.capital),
          lineStyle: { width: 0 },
          itemStyle: { color: c.accent },
          areaStyle: { color: c.accentSoft, opacity: 0.85 },
          markLine:
            wrapAt === null
              ? undefined
              : {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: c.neutral, type: 'dashed' },
                  label: { show: false },
                  data: [{ xAxis: wrapAt }],
                },
        },
        {
          name: t('fire.sim.salaryMonth'),
          type: 'line',
          yAxisIndex: 1,
          symbol: 'none',
          data: years.map((y) => y.salary / 12),
          lineStyle: { color: c.up, width: 2 },
          itemStyle: { color: c.up },
        },
      ],
    },
    300,
  );
}
