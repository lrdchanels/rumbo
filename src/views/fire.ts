// FIRE: progress towards living off the portfolio, and the three buckets (1 cash, 2 bonds,
// 3 equity). Reads config.fire, the FIFO lots of the tax report (with the cost transfers carry) and
// the plan classes, which make up bucket 3. The calculations are in lib/fire.ts.

import { t } from '../i18n';
import { addMonths, monthKey, yearOf } from '../lib/dates';
import { errorMessage, toAppError } from '../lib/errors';
import {
  type Accumulation,
  accumulate,
  atGoal,
  type Bracket,
  type Bucket,
  bucketMoves,
  bucketOf,
  bucketTargets,
  compareSizes,
  contributedSince,
  expectedAt,
  type FireConfig,
  fixedMix,
  gainFor,
  grossFor,
  historicalPath,
  history,
  historyStarts,
  holdingsDrawdown,
  type Lot,
  lotsOf,
  lowGainSplit,
  MAX_MONTHS,
  type Move,
  monthsBetween,
  netFor,
  objectivePath,
  type Params,
  pace,
  paramsOf,
  planChanged,
  recommendedSize,
  refillAmounts,
  requiredReturn,
  SAVINGS_BRACKETS,
  type SizeComparison,
  type SourceFund,
  splitMoves,
  type WithdrawalYear,
  withdrawalPhase,
} from '../lib/fire';
import { checkHistory, type HistoryProblem, lastYear, newerHistory, parseShiller } from '../lib/history';
import { BUNDLED_HISTORY } from '../lib/history-data';
import { OUTSIDE_PLAN } from '../lib/plan';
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
} from '../ui/format';
import { el, esc, html, type Raw, raw } from '../ui/html';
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
  /** Tax brackets being edited. */
  brackets?: Bracket[];
}

/** Above this return the arrival date is flagged as optimistic (long-run global equity: 7–8 %). */
const OPTIMISTIC = 8;

const fund = (isin: string) => fundName(nameOf(isin));

/** The record in use: a downloaded one when it is newer and passes the check, else the bundled one. */
const currentHistory = () => newerHistory(BUNDLED_HISTORY, store.history.value.data);
const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);

/** Everything the view paints, from the model and the configuration. */
function compute(m: Model, cfg: FireConfig) {
  const p = paramsOf(cfg, currentHistory());
  const included = (isin: string) => bucketOf(cfg, isin) !== 0;
  const pos = m.pos.filter((x) => included(x.isin) && Number.isFinite(x.value));
  const capital = sum(pos.map((x) => x.value));
  const nav = new Map(m.pos.map((x) => [x.isin, x.nav]));
  const open = m.tax.open;
  const lots = lotsOf(
    open,
    (i) => nav.get(i) ?? Number.NaN,
    (i) => (nav.has(i) ? bucketOf(cfg, i) : 0),
  );
  const values = ([1, 2, 3] as const).map((b) =>
    sum(pos.filter((x) => bucketOf(cfg, x.isin) === b).map((x) => x.value)),
  ) as [number, number, number];
  const acc = accumulate(lots, p, m.today);
  const coast = accumulate(lots, p, m.today, { contribution: 0 });
  // What paying the salary takes today (gross, with the tax of today's lots).
  const grossNow = grossFor(p.net, lots, p);
  const salaryNow = netFor(p.rate * capital, lots, p) / 12;
  const start = cfg.start;
  const contributed = start ? contributedSince(m.mov, start.day, included) : 0;
  return {
    p,
    cfg,
    included,
    pos,
    capital,
    lots,
    open,
    nav,
    values,
    acc,
    coast,
    grossNow,
    salaryNow,
    // The pace needs a month to mean anything.
    pace:
      start && monthsBetween(start.day, m.today) >= 1
        ? pace(start, m.today, capital, contributed, acc.fireMonth, p)
        : null,
  };
}
type Fire = ReturnType<typeof compute>;

/** Starting point to measure the pace from: today, with today's capital and expected arrival. */
function startPoint(m: Model, cfg: FireConfig): NonNullable<FireConfig['start']> {
  const f = compute(m, cfg);
  return { day: m.today, capital: f.capital, fireMonth: f.acc.fireMonth, values: f.values };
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
          </section>`),
      );
      root.append(settingsBlock(m, ctx, s, true));
      return;
    }
    const f = compute(m, cfg);
    root.append(headBlock(m, f));
    root.append(arrivalBlock(m, f, s, ctx));
    bucketsBlock(root, m, f);
    robustnessBlock(root, m, f, s, ctx);
    root.append(settingsBlock(m, ctx, s, false));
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
        t('fire.sub', {
          net: money0(cfg.net),
          rate: number(cfg.rate, 1),
          ceiling: number(Math.max(cfg.ceiling, cfg.rate), 1),
        }),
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

/* ---------- buckets and transfers ---------- */

const BUCKET_NAMES = () => [t('fire.bucket.1'), t('fire.bucket.2'), t('fire.bucket.3')];

function bucketsBlock(root: HTMLElement, m: Model, f: Fire) {
  const { values, capital, grossNow, acc, p, cfg } = f;
  const target = bucketTargets(acc.target, acc.gross, p);
  const names = BUCKET_NAMES();
  const bar = (label: string, parts: readonly number[]) => {
    const total = sum(parts);
    return html`
      <div class="fire-bar-row">
        <span>${label}</span>
        <span class="fire-bar">${parts.map((v, i) => (v > 0 ? html`<i class="b${i + 1}" style="width:${(v / total) * 100}%" title="${names[i]!}: ${percent(v / total, 0)}"></i>` : ''))}</span>
      </div>`;
  };
  const rows = names.map((name, i) => ({
    name,
    i,
    value: values[i]!,
    share: capital ? values[i]! / capital : 0,
    years: i < 2 && grossNow ? values[i]! / grossNow : Number.NaN,
    target: target[i]!,
    targetShare: target[i]! / acc.target,
    targetYears: i < 2 ? [cfg.cashYears, cfg.bondYears][i]! : Number.NaN,
  }));
  type Row = (typeof rows)[number];
  const years = (v: unknown) => (Number.isNaN(v) ? '—' : number(v as number, 1));
  const box = el(html`<section class="block"></section>`);
  box.append(
    el(html`
      <div>
        ${section(
          t('fire.buckets.title'),
          t('fire.buckets.sub', {
            gross: money0(grossNow),
            years: number(cfg.cashYears + cfg.bondYears, 0),
          }),
        )}
        <div class="fire-bars">
          ${bar(t('fire.buckets.today'), values)}
          ${bar(t('fire.buckets.atGoal'), target)}
        </div>
        <div class="t-buckets"></div>
      </div>`),
  );
  box.querySelector('.t-buckets')!.append(
    table<Row>(
      [
        {
          key: 'name',
          title: t('fire.col.bucket'),
          fmt: (v, r) => html`<i class="fire-dot b${r.i + 1}"></i>${v as string}`,
        },
        { key: 'value', title: t('fire.col.today'), num: true, fmt: (v) => money0(v as number) },
        { key: 'share', title: '%', num: true, fmt: (v) => percent(v as number, 0) },
        { key: 'years', title: t('fire.col.years'), num: true, fmt: years },
        { key: 'target', title: t('fire.col.atGoal'), num: true, fmt: (v) => money0(v as number) },
        { key: 'targetShare', title: '%', num: true, fmt: (v) => percent(v as number, 0) },
        { key: 'targetYears', title: t('fire.col.years'), num: true, fmt: years },
      ],
      rows,
    ),
  );
  root.append(box, transfersBlock(m, f, target));
}

function transfersBlock(m: Model, f: Fire, target: readonly number[]): HTMLElement {
  const { values, cfg, acc } = f;
  const toCash = Math.max(target[0]! - values[0], 0);
  const toBonds = Math.max(target[1]! - values[1], 0);
  const box = el(html`<section class="block"></section>`);
  if (acc.fireMonth === null) {
    box.append(el(html`<div>${section(t('fire.moves.title'), t('fire.moves.never'))}</div>`));
    return box;
  }
  if (toCash + toBonds < 1) {
    box.append(el(html`<div>${section(t('fire.moves.title'), t('fire.moves.none'))}</div>`));
    return box;
  }
  // Bucket 3 today, with the plan weights of its classes; the amounts are scaled to today's size and
  // back, so the split follows today's composition.
  const classOf = new Map(
    m.planClasses
      .filter((c) => !c.fixed && !c.tactical)
      .flatMap((c) => c.isins.map((i) => [i, c.name] as const)),
  );
  const funds: SourceFund[] = f.pos
    .filter((x) => bucketOf(cfg, x.isin) === 3)
    .map((x) => ({ isin: x.isin, value: x.value, cls: classOf.get(x.isin) ?? null, etf: m.isEtf(x.isin) }));
  const weights = new Map(
    (m.classes ?? []).filter((c) => c.name !== OUTSIDE_PLAN).map((c) => [c.name, c.target] as const),
  );
  const equityAtGoal = Math.max(acc.target - values[0] - values[1], 1);
  const k = Math.min(values[2] / equityAtGoal, 1);
  const dest = (b: Bucket) =>
    f.pos.filter((x) => bucketOf(cfg, x.isin) === b).map((x) => ({ isin: x.isin, value: x.value }));
  const lotsFor = (isin: string) =>
    lotsOf(
      f.open,
      (i) => f.nav.get(i) ?? Number.NaN,
      (i) => (i === isin ? 3 : 0),
    );
  // Bucket 1 is refilled from bucket 2, and bucket 2 from bucket 3 unless it is deep in a drawdown.
  const drop = holdingsDrawdown(
    m.prices,
    f.pos.filter((x) => bucketOf(cfg, x.isin) === 3),
  );
  const deep = drop < -f.p.drawdownLimit;
  const refill = refillAmounts(toCash, toBonds, values[1], deep);
  const bondFunds = f.pos.filter((x) => bucketOf(cfg, x.isin) === 2);
  const fromBonds = splitMoves(
    bondFunds.map((x) => ({ isin: x.isin, value: x.value, cls: null, etf: m.isEtf(x.isin) })),
    lowGainSplit(
      bondFunds.map((x) => ({ isin: x.isin, lots: lotsFor(x.isin) })),
      refill.fromBonds,
    ),
    refill.fromBonds,
    0,
    { 1: dest(1), 2: [] },
  ).map((mv) => ({ ...mv, source: 2 as const }));
  const fromEquity = bucketMoves(funds, weights, refill.cashFromEquity * k, refill.bondsFromEquity * k, {
    1: dest(1),
    2: dest(2),
  }).map((mv) => ({ ...mv, amount: mv.amount / k, source: 3 as const }));
  // Gain each transfer carries: the next FIFO lots of its source fund, after the previous transfers.
  const taken = new Map<string, number>();
  const moves = [...fromBonds, ...fromEquity].map((mv) => {
    const lots = lotsFor(mv.from);
    const before = taken.get(mv.from) ?? 0;
    taken.set(mv.from, before + mv.amount);
    const gain = gainFor(lots, before + mv.amount) - gainFor(lots, before);
    // Neither out of nor into an ETF is a transfer.
    const sale = mv.sale || (mv.to !== null && m.isEtf(mv.to));
    return { ...mv, sale, gain: mv.amount > 0 ? gain / mv.amount : 0 };
  });
  const names = BUCKET_NAMES();
  const notes: string[] = [t('fire.moves.art94')];
  if (acc.fireMonth > 0) notes.unshift(t('fire.moves.future'));
  if (fromBonds.length) notes.unshift(t('fire.moves.fromBonds'));
  if (deep) notes.unshift(t('fire.moves.deep', { drop: percent(-drop, 0) }));
  if (moves.some((x) => x.sale)) notes.push(t('fire.moves.etf'));
  if (moves.some((x) => x.to === null)) notes.push(t('fire.moves.noDest'));
  notes.push(t('fire.moves.bonds'));
  box.append(
    el(
      html`<div>${section(
        t('fire.moves.title'),
        t('fire.moves.sub', { cash: money0(toCash), bonds: money0(toBonds) }),
      )}</div>`,
    ),
    table<Move & { source: Bucket; gain: number }>(
      [
        {
          key: 'from',
          title: t('fire.col.from'),
          fmt: (v, r) => `${names[r.source - 1]}: ${fund(v as string)}`,
        },
        {
          key: 'to',
          title: t('fire.col.to'),
          fmt: (v, r) => `${names[r.bucket - 1]}: ${v ? fund(v as string) : t('fire.moves.toChoose')}`,
        },
        { key: 'amount', title: t('col.amount'), num: true, fmt: (v) => html`<b>${money0(v as number)}</b>` },
        { key: 'gain', title: t('fire.col.gain'), num: true, fmt: (v) => percent(v as number, 0) },
        {
          key: 'sale',
          title: t('fire.col.kind'),
          fmt: (v) => (v ? t('fire.moves.sale') : t('fire.moves.transfer')),
        },
      ],
      moves,
    ),
    el(html`<ul class="rb-notes">${notes.map((n) => html`<li>${n}</li>`)}</ul>`),
    el(
      html`<p class="note">${t('fire.moves.plan')} <a class="link" href="#plan">${t('nav.plan')}</a> · <a class="link" href="#tax">${t('nav.tax')}</a></p>`,
    ),
  );
  return box;
}

/* ---------- robustness ---------- */

/** The historical record and the comparison of sizes take a moment: kept while nothing changes. */
let cached: {
  key: string;
  hist: ReturnType<typeof history>;
  sizes: SizeComparison[];
  fixed: SizeComparison;
} | null = null;

function historical(lots: readonly Lot[], p: Params, totals: readonly number[]) {
  const key = JSON.stringify([
    { ...p, history: [p.history.from, lastYear(p.history)] },
    totals,
    lots.map((l) => [l.day, l.cost, l.value, l.bucket]),
  ]);
  if (cached?.key !== key)
    cached = {
      key,
      hist: history(lots, p),
      sizes: compareSizes(lots, p, totals),
      fixed: fixedMix(lots, p),
    };
  return cached;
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
  // The tax limits as they will be at the goal; with a known age the simulation stops at 100.
  const ageStart = ageAt(cfg, m, acc.fireMonth);
  const ps: Params = {
    ...atGoal(p, acc.fireMonth),
    horizon: ageStart === null ? p.horizon : Math.max(Math.min(p.horizon, 100 - ageStart), 1),
  };
  const { hist: h, sizes, fixed } = historical(acc.lots, ps, cfg.compareYears);
  const starts = historyStarts(ps.history);
  const fig = (label: string, value: string, note = '', cls = '') =>
    html`<div class="fig"><span>${label}</span><b class="${cls}">${value}</b>${note ? html`<small>${note}</small>` : ''}</div>`;

  const kind = PATHS.includes(s.path as PathKind) ? (s.path as PathKind) : 'worst';
  const path =
    kind === 'objective'
      ? objectivePath(ps, ps.horizon)
      : historicalPath(ps, kind === 'median' ? h.medianYear : h.worstYear, ps.horizon);
  const w = withdrawalPhase(acc.lots, ps, path);
  const pathNames: Record<PathKind, string> = {
    objective: t('fire.path.objective', { ret: number(cfg.ret, 1) }),
    median: t('fire.path.median', { year: h.medianYear }),
    worst: t('fire.path.worst', { year: h.worstYear }),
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
        ${fig(t('fire.hist.depleted'), t('fire.hist.depleted.value', { count: h.depleted, periods: h.periods }), t('fire.hist.depleted.note'), h.depleted ? 'down' : 'up')}
        ${fig(t('fire.hist.minSalary'), t('fire.perMonth', { amount: money0(h.minSalary / 12) }), t('fire.hist.minSalary.note', { net: money0(cfg.net) }))}
        ${fig(t('fire.hist.frozen'), number(h.frozen, 1), t('fire.hist.perPeriod'))}
        ${fig(t('fire.hist.soldLow'), number(h.soldLow, 1), t('fire.hist.soldLow.note', { limit: number(cfg.drawdownLimit, 0) }))}
        ${fig(t('fire.hist.median', { years: ps.horizon }), money0(h.median), t('fire.hist.from', { year: h.medianYear }))}
        ${fig(t('fire.hist.worst', { years: ps.horizon }), money0(h.worst), t('fire.hist.from', { year: h.worstYear }))}
      </div>
      <p class="note">${t(cfg.wealthRate > 0 ? 'fire.hist.taxWealth' : 'fire.hist.tax', { amount: money0(h.meanTax) })}</p>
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
      <p class="note">${t('fire.sim.rules', {
        limit: number(cfg.drawdownLimit, 0),
        rate: number(cfg.rate, 1),
        ceiling: number(Math.max(cfg.ceiling, cfg.rate), 1),
      })}</p>
    </section>`);
  root.append(box, sim);
  sim.querySelector('[data-seg="path"]')!.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-value]');
    if (b) {
      s.path = b.dataset.value as PathKind;
      ctx.rerender();
    }
  });
  requestAnimationFrame(() => simChart(sim.querySelector<HTMLElement>('.g-sim')!, w.years, yearLabel));

  // Size of the defensive buckets over the same periods: what each total costs and what it protects.
  const mine = cfg.cashYears + cfg.bondYears;
  const best = recommendedSize(sizes);
  const chip = (text: string, cls: string) => html` <span class="chip ${cls}">${text}</span>`;
  const cmp = el(
    html`<section class="block">${section(
      t('fire.cmp.title'),
      t('fire.cmp.sub', { cash: number(cfg.cashYears, 1), periods: h.periods }),
    )}</section>`,
  );
  root.append(cmp);
  cmp.append(
    table<SizeComparison>(
      [
        {
          key: 'total',
          title: t('fire.cmp.years'),
          fmt: (v, r) =>
            r.fixed
              ? t('fire.cmp.fixed', { total: number(v as number, 1) })
              : html`${t('fire.cmp.split', { total: number(v as number, 1), cash: number(r.cash, 1), bonds: number(r.bonds, 1) })}${r.total === best ? chip(t('fire.cmp.best'), 'up') : ''}${Math.abs(r.total - mine) < 1e-9 ? chip(t('fire.cmp.yours'), 'neutral') : ''}`,
        },
        { key: 'defensive', title: t('fire.cmp.defensive'), num: true, fmt: (v) => percent(v as number, 0) },
        { key: 'soldLow', title: t('fire.cmp.soldLow'), num: true, fmt: (v) => number(v as number, 1) },
        {
          key: 'minSalary',
          title: t('fire.cmp.minSalary'),
          num: true,
          fmt: (v) => money0((v as number) / 12),
        },
        { key: 'median', title: t('fire.cmp.median'), num: true, fmt: (v) => money0(v as number) },
        { key: 'worst', title: t('fire.cmp.worst'), num: true, fmt: (v) => money0(v as number) },
      ],
      [...sizes, fixed],
    ),
    el(html`<p class="note">${t('fire.cmp.note')}</p>`),
    el(html`<p class="note">${t('fire.cmp.fixed.note')}</p>`),
  );
}

/** The buckets year by year along one withdrawal path, in today's euros. */
function simChart(node: HTMLElement, years: WithdrawalYear[], yearLabel: (y: number) => string) {
  if (!node.isConnected) return;
  const c = colors();
  const shades = [c.accentSoft, c.neutral, c.accent];
  const names = BUCKET_NAMES();
  const keys = ['cash', 'bonds', 'equity'] as const;
  const row = (colour: string, name: string, text: string) =>
    `<div class="tt-row"><i style="background:${esc(colour)}"></i>${esc(name)}<b>${esc(text)}</b></div>`;
  chart(
    node,
    {
      legend: legend(),
      grid: { left: 4, right: 16, top: 36, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        formatter: (ps: { dataIndex: number }[]) => {
          const y = years[ps[0]!.dataIndex]!;
          return `<div class="tt"><div class="tt-head">${esc(yearLabel(y.year))}</div>${keys
            .map((k, i) => row(shades[i]!, names[i]!, money0(y[k])))
            .join(
              '',
            )}${row(c.up, t('fire.sim.salary'), t('fire.perMonth', { amount: money0(y.salary / 12) }))}${row(
            c.text3,
            t('fire.sim.rate'),
            percent(y.rate, 2),
          )}${row(c.text3, t('fire.sim.covered'), number(y.covered, 1))}</div>`;
        },
      },
      xAxis: categoryAxis(years.map((y) => yearLabel(y.year))),
      yAxis: valueAxis(moneyCompact),
      series: keys.map((k, i) => ({
        name: names[i],
        type: 'line',
        stack: 'b',
        symbol: 'none',
        data: years.map((y) => y[k]),
        lineStyle: { width: 0 },
        itemStyle: { color: shades[i] },
        areaStyle: { color: shades[i], opacity: 0.85 },
      })),
    },
    300,
  );
}

/* ---------- configuration ---------- */

type NumKey = {
  [K in keyof FireConfig]: FireConfig[K] extends number ? K : never;
}[keyof FireConfig];

function settingsBlock(m: Model, ctx: ViewContext, s: FireState, open: boolean): HTMLElement {
  const cfg = store.config.value.fire;
  const lastMonths = m.closedMonths.slice(-12);
  const suggested = lastMonths.length
    ? Math.max(Math.round(sum(lastMonths) / lastMonths.length / 10) * 10, 0)
    : 0;
  const value = (k: NumKey) => (k === 'contribution' && !cfg.net && !cfg.contribution ? suggested : cfg[k]);
  const num = (k: NumKey, label: string, step: number, suffix: string, hint = '') => html`
    <label class="field"><span>${label}</span><span class="with-suffix"><input type="number" step="${step}" min="0" data-key="${k}" value="${value(k)}" inputmode="decimal"><i>${suffix}</i></span>${hint ? html`<small>${hint}</small>` : ''}</label>`;
  s.brackets ??= cfg.taxBrackets.map((b) => ({ ...b }));
  const brackets = s.brackets;

  const box = el(html`
    <section class="block fire-settings">
      <details ${open ? raw('open') : ''}>
        <summary>${section(t('fire.cfg.title'), t('fire.cfg.sub'))}</summary>
        <h3 class="sub">${t('fire.cfg.goal')}</h3>
        <div class="fields">
          ${num('net', t('fire.cfg.net'), 50, t('fire.unit.month'), t('fire.cfg.net.hint'))}
          ${num('rate', t('fire.cfg.rate'), 0.1, '%', t('fire.cfg.rate.hint'))}
          ${num('ceiling', t('fire.cfg.ceiling'), 0.1, '%', t('fire.cfg.ceiling.hint'))}
          ${num('contribution', t('fire.cfg.contribution'), 50, t('fire.unit.month'), t('fire.cfg.contribution.hint'))}
          ${num('ret', t('fire.cfg.ret'), 0.5, '%', t('fire.cfg.ret.hint'))}
          ${num('inflation', t('fire.cfg.inflation'), 0.1, '%', t('fire.cfg.inflation.hint'))}
          ${num('birthYear', t('fire.cfg.birthYear'), 1, '', t('fire.cfg.birthYear.hint'))}
        </div>
        <h3 class="sub">${t('fire.cfg.buckets')}</h3>
        <div class="fields">
          ${num('cashYears', t('fire.cfg.cashYears'), 0.5, t('fire.unit.years'), t('fire.cfg.cashYears.hint'))}
          ${num('bondYears', t('fire.cfg.bondYears'), 0.5, t('fire.unit.years'), t('fire.cfg.bondYears.hint'))}
          ${num('drawdownLimit', t('fire.cfg.drawdownLimit'), 1, '%', t('fire.cfg.drawdownLimit.hint'))}
          ${num('cashReturn', t('fire.cfg.cashReturn'), 0.1, '%', t('fire.cfg.nominal.hint'))}
          ${num('bondReturn', t('fire.cfg.bondReturn'), 0.1, '%', t('fire.cfg.nominal.hint'))}
        </div>
        <h3 class="sub">${t('fire.cfg.sim')}</h3>
        <div class="fields">
          ${num('horizon', t('fire.cfg.horizon'), 1, t('fire.unit.years'), t('fire.cfg.horizon.hint'))}
          ${num('equityHaircut', t('fire.cfg.equityHaircut'), 0.5, '%', t('fire.cfg.equityHaircut.hint'))}
          <label class="field"><span>${t('fire.cfg.compareYears')}</span><input class="compare-years" value="${cfg.compareYears.join(', ')}"><small>${t('fire.cfg.compareYears.hint')}</small></label>
        </div>
        <h3 class="sub">${t('fire.cfg.tax')}</h3>
        <p class="note fire-tax-note">${t('fire.cfg.tax.hint')}</p>
        <div class="fire-brackets">
          ${brackets.map(
            (b, i) => html`
              <div class="fire-bracket">
                ${
                  b.upTo === null
                    ? html`<span class="fire-bracket-rest">${t('fire.cfg.bracket.rest')}</span>`
                    : html`<label class="with-suffix"><span class="muted">${t('fire.cfg.bracket.upTo')}</span><input type="number" min="0" step="1000" data-bracket="${i}" data-part="upTo" value="${b.upTo}"><i>€</i></label>`
                }
                <label class="with-suffix"><input type="number" min="0" max="100" step="0.5" data-bracket="${i}" data-part="rate" value="${b.rate}"><i>%</i></label>
                ${b.upTo !== null && brackets.length > 1 ? html`<button class="link" data-do="removeBracket" data-index="${i}" aria-label="${t('fire.cfg.bracket.remove')}">×</button>` : ''}
              </div>`,
          )}
          <div class="fire-bracket-actions">
            <button class="btn small" data-do="addBracket">${t('fire.cfg.bracket.add')}</button>
            <button class="btn small" data-do="resetBrackets">${t('fire.cfg.bracket.reset')}</button>
          </div>
        </div>
        <div class="fields">
          ${num('wealthExempt', t('fire.cfg.wealthExempt'), 10000, '€', t('fire.cfg.wealthExempt.hint'))}
          ${num('wealthRate', t('fire.cfg.wealthRate'), 0.05, '%', t('fire.cfg.wealthRate.hint'))}
        </div>
        <h3 class="sub">${t('fire.cfg.assign')}</h3>
        <p class="note">${t('fire.cfg.assign.hint')}</p>
        ${assignTable(m, cfg)}
        <div class="save-actions">
          <button class="btn primary" data-do="save">${t('fire.cfg.save')}</button>
          ${cfg.start ? html`<button class="btn" data-do="restart">${t('fire.cfg.restart')}</button>` : ''}
          ${cfg.start ? html`<span class="note">${t('fire.cfg.startedOn', { date: monthLong(monthKey(cfg.start.day)) })}</span>` : ''}
        </div>
      </details>
    </section>`);

  // Bracket drafts survive repaints in ctx.state until saved.
  box.addEventListener('input', (e) => {
    const i = e.target as HTMLInputElement;
    if (!i.dataset.bracket) return;
    const b = brackets[Number(i.dataset.bracket)]!;
    const v = Number(i.value);
    if (i.dataset.part === 'rate') b.rate = v;
    else b.upTo = v;
  });

  box.addEventListener('click', async (e) => {
    const target = e.target as Element;
    const seg = target.closest<HTMLElement>('[data-seg^="bucket:"], [data-seg^="class:"]');
    const option = target.closest<HTMLElement>('[data-value]');
    if (seg && option) {
      const [kind, id] = [
        seg.dataset.seg!.split(':')[0],
        seg.dataset.seg!.slice(seg.dataset.seg!.indexOf(':') + 1),
      ];
      const b = Number(option.dataset.value) as Bucket;
      const isins = kind === 'class' ? (m.planClasses.find((c) => c.name === id)?.isins ?? []) : [id];
      const before = { ...cfg, buckets: { ...cfg.buckets } };
      await store.config.update((c) => {
        for (const i of isins) {
          if (b === 3) delete c.fire.buckets[i];
          else c.fire.buckets[i] = b;
        }
        // Another bucket is another plan: the pace starts again (on the next paint's model).
        if (c.fire.start && planChanged(before, c.fire)) c.fire.start = startPoint(m, c.fire);
      });
      ctx.recompute();
      return;
    }
    const b = target.closest<HTMLElement>('[data-do]');
    if (!b) return;
    const what = b.dataset.do;
    if (what === 'addBracket') {
      const last = brackets.filter((x) => x.upTo !== null).at(-1);
      brackets.splice(brackets.length - 1, 0, { upTo: (last?.upTo ?? 0) + 10000, rate: last?.rate ?? 0 });
      ctx.rerender();
    } else if (what === 'removeBracket') {
      brackets.splice(Number(b.dataset.index), 1);
      ctx.rerender();
    } else if (what === 'resetBrackets') {
      s.brackets = SAVINGS_BRACKETS.map((x) => ({ ...x }));
      ctx.rerender();
    } else if (what === 'save') {
      const next = readSettings(box, cfg, brackets);
      if (typeof next === 'string') {
        toast(next, 'error');
        return;
      }
      const restart = cfg.start !== null && planChanged(cfg, next);
      await store.config.update((c) => {
        c.fire = next;
        if ((!c.fire.start || restart) && c.fire.net > 0) c.fire.start = startPoint(m, c.fire);
      });
      s.brackets = undefined;
      toast(t(restart ? 'fire.cfg.savedRestarted' : 'fire.cfg.saved'));
      ctx.rerender();
    } else if (what === 'restart') {
      await store.config.update((c) => {
        c.fire.start = startPoint(m, c.fire);
      });
      ctx.rerender();
    }
  });
  return box;
}

/** The form's values, or the text of what is wrong. */
function readSettings(box: HTMLElement, cfg: FireConfig, brackets: Bracket[]): FireConfig | string {
  const next: FireConfig = { ...cfg, buckets: { ...cfg.buckets }, taxBrackets: [] };
  for (const i of box.querySelectorAll<HTMLInputElement>('input[data-key]')) {
    const v = Number(i.value);
    if (i.value.trim() === '' || !Number.isFinite(v) || v < 0) return t('fire.cfg.invalid');
    (next as unknown as Record<string, number>)[i.dataset.key!] = v;
  }
  next.birthYear = Math.round(next.birthYear);
  next.horizon = Math.min(Math.max(Math.round(next.horizon), 1), 80);
  next.ceiling = Math.max(next.ceiling, next.rate);
  if (next.rate <= 0) return t('fire.cfg.invalid');
  const years = box
    .querySelector<HTMLInputElement>('.compare-years')!
    .value.split(/[;,\s]+/)
    .filter(Boolean)
    .map(Number);
  if (!years.length || years.some((y) => !Number.isFinite(y) || y < 0 || y > 40))
    return t('fire.cfg.invalid');
  next.compareYears = [...new Set(years)].sort((a, b) => a - b);
  const sorted = brackets.filter((b) => b.upTo !== null).sort((a, b) => a.upTo! - b.upTo!);
  const rest = brackets.find((b) => b.upTo === null) ?? { upTo: null, rate: sorted.at(-1)?.rate ?? 0 };
  next.taxBrackets = [...sorted, rest].map((b) => ({ upTo: b.upTo, rate: b.rate }));
  if (next.taxBrackets.some((b) => !(b.rate >= 0 && b.rate <= 100) || (b.upTo !== null && !(b.upTo > 0))))
    return t('fire.cfg.invalid');
  return next;
}

/** Bucket of each open fund, grouped by plan class; a class can be moved at once. */
function assignTable(m: Model, cfg: FireConfig): Raw {
  const names = BUCKET_NAMES();
  const options = ([0, 1, 2, 3] as const).map((b) => ({
    value: String(b),
    text: b === 0 ? t('fire.assign.out') : String(b),
    label: b === 0 ? t('fire.assign.out') : names[b - 1]!,
  }));
  const open = m.pos.filter((x) => x.units > 0);
  const groups: { name: string; cls: string | null; isins: string[] }[] = [];
  const seen = new Set<string>();
  for (const c of m.planClasses) {
    const isins = open.map((x) => x.isin).filter((i) => c.isins.includes(i));
    if (!isins.length) continue;
    groups.push({ name: c.name, cls: c.name, isins });
    for (const i of isins) seen.add(i);
  }
  const rest = open.map((x) => x.isin).filter((i) => !seen.has(i));
  if (rest.length) groups.push({ name: t('plan.outside'), cls: null, isins: rest });
  const value = (isin: string) => open.find((x) => x.isin === isin)?.value ?? 0;
  return html`
    <div class="fire-assign">
      ${groups.map((g) => {
        const buckets = new Set(g.isins.map((i) => bucketOf(cfg, i)));
        const common = buckets.size === 1 ? [...buckets][0]! : null;
        return html`
          <div class="fire-assign-group">
            <div class="fire-assign-row head">
              <span>${g.name}</span>
              ${g.cls !== null && g.isins.length > 1 ? segmented(`class:${g.cls}`, options, common === null ? '' : String(common)) : html`<span></span>`}
            </div>
            ${g.isins.map(
              (i) => html`
                <div class="fire-assign-row">
                  <span title="${i}">${fund(i)} <small class="muted">${money0(value(i))}</small></span>
                  ${segmented(`bucket:${i}`, options, String(bucketOf(cfg, i)))}
                </div>`,
            )}
          </div>`;
      })}
    </div>`;
}
