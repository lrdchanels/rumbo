// Charts with ECharts, tree-shaken (register more chart types in echarts.use below) and rendered
// as SVG. Colours come from the CSS variables of the current theme, so a chart follows light/dark;
// the app repaints the view on theme change. Money on axes and tooltips uses ui/format.ts, so it
// hides in privacy mode. Call clearCharts() before repainting a view (app.ts does it for you).
//
//   chart(el('<div class="chart"></div>'), { xAxis: …, yAxis: valueAxis(moneyCompact), series: […] }, 260);

import { BarChart, LineChart, PieChart, ScatterChart, TreemapChart } from 'echarts/charts';
import {
  DataZoomInsideComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import * as echarts from 'echarts/core';
import EN from 'echarts/lib/i18n/langEN.js';
import ES from 'echarts/lib/i18n/langES.js';
import { SVGRenderer } from 'echarts/renderers';
import { getLocale } from '../i18n';
import type { Calendar } from '../lib/series';
import { dateMedium, percent } from './format';
import { esc } from './html';

echarts.use([
  LineChart,
  BarChart,
  PieChart,
  ScatterChart,
  TreemapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  DataZoomInsideComponent,
  SVGRenderer,
]);
type LocaleOption = Parameters<typeof echarts.registerLocale>[1];
echarts.registerLocale('ES', ES as LocaleOption);
echarts.registerLocale('EN', EN as LocaleOption);

// biome-ignore lint/suspicious/noExplicitAny: ECharts options are deeply dynamic.
export type ChartOption = Record<string, any>;
export type Chart = echarts.ECharts;

/** Colours of the current theme (CSS variables in styles/tokens.css). */
export function colors() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return {
    text: v('--text'),
    text2: v('--text-2'),
    text3: v('--text-3'),
    grid: v('--grid'),
    surface: v('--surface'),
    border: v('--border'),
    accent: v('--accent'),
    accentSoft: v('--accent-soft'),
    neutral: v('--neutral'),
    up: v('--up'),
    down: v('--down'),
  };
}

const live = new Set<{ chart: Chart; ro: ResizeObserver }>();

// Charts animate when a view opens; not when a control repaints it (or all of them would flicker).
let animate = true;
export const animateCharts = (v: boolean): void => {
  animate = !!v;
};

/** Disposes every chart of the previous view. */
export function clearCharts(): void {
  for (const g of live) {
    g.ro.disconnect();
    g.chart.dispose();
  }
  live.clear();
}

function base(): ChartOption {
  const c = colors();
  return {
    useUTC: true,
    animation: animate,
    animationDuration: 350,
    textStyle: {
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font').trim(),
      color: c.text2,
      fontSize: 12,
    },
    tooltip: {
      backgroundColor: c.surface,
      borderColor: c.border,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: c.text, fontSize: 12 },
      extraCssText: 'box-shadow: 0 6px 24px rgba(10,20,40,.14); border-radius: 8px;',
    },
  };
}

const withBase = (option: ChartOption): ChartOption => {
  const b = base();
  return { ...b, ...option, tooltip: { ...b.tooltip, ...option.tooltip } };
};

/** Creates a chart in `node` (a div whose height is set by CSS or by `height`). */
export function chart(node: HTMLElement, option: ChartOption, height?: number): Chart {
  if (height) node.style.height = `${height}px`;
  const c = echarts.init(node, null, { renderer: 'svg', locale: getLocale().toUpperCase() });
  c.setOption(withBase(option));
  const ro = new ResizeObserver(() => c.resize());
  ro.observe(node);
  live.add({ chart: c, ro });
  return c;
}

/**
 * Size in pixels of each item of the first series as last laid out, with the data item it came from
 * (a treemap's rectangles, to fit their labels). ECharts has no public call for it: this reads the
 * series data, and returns nothing if that ever changes.
 */
export function itemRects(c: Chart): { item: unknown; width: number; height: number }[] {
  type Data = {
    count(): number;
    getItemLayout(i: number): { width?: number; height?: number } | null | undefined;
    getRawDataItem(i: number): unknown;
  };
  const model = (
    c as unknown as { getModel?(): { getSeriesByIndex(i: number): { getData(): Data } | null } }
  ).getModel?.();
  const data = model?.getSeriesByIndex(0)?.getData();
  if (!data) return [];
  const out: { item: unknown; width: number; height: number }[] = [];
  for (let i = 0; i < data.count(); i++) {
    const l = data.getItemLayout(i);
    if (l && Number.isFinite(l.width) && Number.isFinite(l.height))
      out.push({ item: data.getRawDataItem(i), width: l.width!, height: l.height! });
  }
  return out;
}

/** Replaces the options of an existing chart without recreating it or animating. */
export function updateChart(c: Chart, option: ChartOption): void {
  c.setOption({ ...withBase(option), animation: false }, true);
}

/* ---------- common pieces ---------- */

export const gridBase = (extra: ChartOption = {}): ChartOption => ({
  left: 4,
  right: 12,
  top: 36,
  bottom: 4,
  containLabel: true,
  ...extra,
});

export function timeAxis(extra: ChartOption = {}): ChartOption {
  const c = colors();
  return {
    type: 'time',
    axisLine: { lineStyle: { color: c.grid } },
    axisTick: { show: false },
    axisLabel: { color: c.text3, hideOverlap: true },
    splitLine: { show: false },
    ...extra,
  };
}

export function categoryAxis(data: string[], extra: ChartOption = {}): ChartOption {
  const c = colors();
  return {
    type: 'category',
    data,
    axisLine: { lineStyle: { color: c.grid } },
    axisTick: { show: false },
    axisLabel: { color: c.text3, hideOverlap: true },
    ...extra,
  };
}

/** Value axis; `fmt` formats the labels (pass moneyCompact for money so it hides in private mode). */
export function valueAxis(fmt: (v: number) => string = String, extra: ChartOption = {}): ChartOption {
  const c = colors();
  return {
    type: 'value',
    // ECharts passes (value, index): only the value reaches fmt (moneyCompact takes a currency next).
    axisLabel: { color: c.text3, formatter: (v: number) => fmt(v) },
    splitLine: { lineStyle: { color: c.grid, type: [3, 4] } },
    ...extra,
  };
}

export const legend = (extra: ChartOption = {}): ChartOption => ({
  top: 0,
  left: 0,
  icon: 'roundRect',
  itemWidth: 12,
  itemHeight: 4,
  itemGap: 18,
  textStyle: { color: colors().text2 },
  ...extra,
});

export interface TooltipParam {
  value: unknown;
  axisValue?: unknown;
  dataIndex: number;
  color: string;
  seriesName: string;
  axisValueLabel?: string;
}

/** Axis tooltip: a heading and one line per series with its colour. `head` overrides the heading
 *  (default: ECharts' axis label; on a time axis pass timeHead). */
export function axisTooltip(fmt: (v: number) => string, head?: (ps: TooltipParam[]) => string): ChartOption {
  return {
    trigger: 'axis',
    axisPointer: { type: 'line', lineStyle: { color: colors().grid } },
    formatter: (ps: TooltipParam[]) => {
      const rows = ps
        .map((p) => ({ p, v: Array.isArray(p.value) ? p.value[1] : p.value }))
        .filter(({ v }) => v !== null && v !== undefined)
        .map(
          ({ p, v }) =>
            `<div class="tt-row"><i style="background:${esc(p.color)}"></i>${esc(p.seriesName)}<b>${esc(fmt(Number(v)))}</b></div>`,
        );
      const title = head ? head(ps) : (ps[0]?.axisValueLabel ?? '');
      return `<div class="tt"><div class="tt-head">${esc(title)}</div>${rows.join('')}</div>`;
    },
  };
}

/* ---------- Rumbo ---------- */

export const MS_DAY = 86_400_000;

/** Heading for a time axis tooltip: the day of the point. */
export const timeHead = (ps: TooltipParam[]): string =>
  dateMedium(Math.round(Number(ps[0]?.axisValue) / MS_DAY));

/** Daily series on a calendar → [ms, value] points from index `from`, skipping NaN. */
export function points(series: ArrayLike<number>, cal: Pick<Calendar, 'd0'>, from = 0): [number, number][] {
  const out: [number, number][] = [];
  for (let i = from; i < series.length; i++) {
    const v = series[i]!;
    if (!Number.isNaN(v)) out.push([(cal.d0 + i) * MS_DAY, v]);
  }
  return out;
}

/** Value axis in percent (fractions on the data). */
export const percentAxis = (decimals = 0, extra: ChartOption = {}): ChartOption =>
  valueAxis((v) => percent(v, decimals), extra);

/** Mixes two #rrggbb colours: t = 1 → `a`, t = 0 → `b` (treemaps do not take transparency). */
export function mix(a: string, b: string, t: number): string {
  const rgb = (h: string) =>
    [1, 3, 5].map((i) =>
      Number.parseInt(
        h
          .replace('#', '')
          .padEnd(7, '0')
          .slice(i - 1, i + 1),
        16,
      ),
    );
  const x = rgb(a);
  const y = rgb(b);
  return `#${x
    .map((v, i) =>
      Math.round(v * t + y[i]! * (1 - t))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** Relative luminance (WCAG) of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The same hue, darkened just enough for white text on it to read (contrast 4.5:1), so labels on
 * coloured tiles are always white whatever the theme or how bright the colour is.
 */
export function underWhite(bg: string): string {
  let c = bg;
  for (let k = 0.92; luminance(c) > 0.183 && k > 0; k -= 0.08) c = mix(bg, '#000000', k);
  return c;
}
