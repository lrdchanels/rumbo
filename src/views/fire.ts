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
  recommendedSize,
  refillAmounts,
  requiredReturn,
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
export function startPoint(m: Model, cfg: FireConfig): NonNullable<FireConfig['start']> {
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
            <p class="fire-cta"><a class="btn primary" href="#settings/fire">${t('fire.configure.first')}</a></p>
          </section>`),
      );
      return;
    }
    const f = compute(m, cfg);
    root.append(headBlock(m, f));
    root.append(arrivalBlock(m, f, s, ctx));
    bucketsBlock(root, m, f);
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
        t('fire.sub', {
          net: money0(cfg.net),
          rate: number(cfg.rate, 1),
          ceiling: number(Math.max(cfg.ceiling, cfg.rate), 1),
        }),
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

export const BUCKET_NAMES = () => [t('fire.bucket.1'), t('fire.bucket.2'), t('fire.bucket.3')];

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
  // Signed: what bucket 2 holds over its target pays bucket 1 without calling on bucket 3.
  const refill = refillAmounts(toCash, target[1]! - values[1], values[1], deep);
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
  if (cached?.key !== key) {
    const sizes = compareSizes(lots, p, totals);
    // Your own size is usually one of the rows compared: the same runs, not worth repeating.
    const mine = sizes.find(
      (r) => Math.abs(r.total - (p.cashYears + p.bondYears)) < 1e-9 && r.cash === p.cashYears,
    );
    cached = { key, hist: mine ?? history(lots, p), sizes, fixed: fixedMix(lots, p) };
  }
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
        ${fig(t('fire.hist.depleted'), t('fire.hist.depleted.value', { count: h.depleted, periods: h.periods }), ps.maxRate > 0 ? t('fire.hist.depleted.capped', { cap: number(ps.maxRate * 100, 1) }) : t('fire.hist.depleted.note'), h.depleted ? 'down' : 'up')}
        ${fig(t('fire.hist.minSalary'), t('fire.perMonth', { amount: money0(h.minSalary / 12) }), t('fire.hist.minSalary.note', { net: money0(cfg.net) }))}
        ${fig(t('fire.hist.frozen'), number(h.frozen, 1), ps.maxRate > 0 ? t('fire.hist.cut', { cut: number(h.cut, 1) }) : t('fire.hist.perPeriod'))}
        ${fig(t('fire.hist.soldLow'), number(h.soldLow, 1), t('fire.hist.soldLow.note', { limit: number(cfg.drawdownLimit, 0) }))}
        ${fig(t('fire.hist.median', { years: ps.horizon }), money0(h.median), t('fire.hist.from', { year: h.medianYear }))}
        ${fig(t('fire.hist.worst', { years: ps.horizon }), money0(h.worst), t('fire.hist.from', { year: h.worstYear }))}
      </div>
      <p class="note">${t(cfg.wealthRate > 0 ? 'fire.hist.taxWealth' : 'fire.hist.tax', { amount: money0(h.meanTax) })}</p>
      ${f.pos.some((x) => bucketOf(cfg, x.isin) >= 2 && m.isEtf(x.isin)) ? html`<p class="note">${t('fire.robust.etf')}</p>` : ''}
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
      <p class="note">${t(ps.maxRate > 0 ? 'fire.sim.rules.cap' : 'fire.sim.rules', {
        limit: number(cfg.drawdownLimit, 0),
        rate: number(cfg.rate, 1),
        ceiling: number(Math.max(cfg.ceiling, cfg.rate), 1),
        cap: number(ps.maxRate * 100, 1),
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
