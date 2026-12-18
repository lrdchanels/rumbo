// Tax: capital gains and losses per year, with untaxed transfers and the anti-abuse rule.
// Orientative: the broker's tax report is the real figure.

import { t } from '../i18n';
import { csvNumber } from '../lib/csv';
import { type Sale, type TaxWarning, taxYears, yearSummary } from '../lib/tax';
import { section, segmented } from '../ui/components';
import { date, fundName, money, number, signClass, units } from '../ui/format';
import { el, html } from '../ui/html';
import { table } from '../ui/table';
import type { View } from './types';

export function warningText(w: TaxWarning): string {
  if (w.code === 'missingCost')
    return t('tax.warn.missingCost', { fund: fundName(w.name), units: number(w.units, 4) });
  return t(w.code === 'outgoingUnpaired' ? 'tax.warn.outgoing' : 'tax.warn.incoming', {
    fund: fundName(w.name),
    date: date(w.day),
  });
}

export const tax: View = {
  id: 'tax',
  title: 'nav.tax',
  icon: 'tax',
  nav: 'main',
  data: true,
  render(root, ctx) {
    const m = ctx.model!;
    const report = m.tax;
    const years = taxYears(report);
    if (!years.length) {
      root.append(el(html`<section class="block">${section(t('nav.tax'), t('tax.none'))}</section>`));
      return;
    }
    const year = years.includes(ctx.state.year as number) ? (ctx.state.year as number) : years[0]!;
    ctx.state.year = year;
    const r = yearSummary(report, year);
    const fig = (label: string, value: number, note = '', cls = signClass(value)) =>
      html`<div class="fig"><span>${label}</span><b class="${cls}">${money(value)}</b>${note ? html`<small>${note}</small>` : ''}</div>`;

    root.append(
      el(html`
        <section class="block">
          ${section(
            t('tax.title', { year }),
            t('tax.sub'),
            segmented(
              'year',
              years.map((a) => ({ value: String(a), text: String(a) })),
              String(year),
            ),
          )}
          <div class="figs figs-4">
            ${fig(t('tax.gains'), r.gains)}
            ${fig(t('tax.losses'), r.losses)}
            ${fig(t('tax.net'), r.net, t('tax.net.note'))}
            ${r.deferred ? fig(t('tax.deferred'), r.deferred, t('tax.deferred.note'), '') : ''}
            ${r.released ? fig(t('tax.released'), r.released, t('tax.released.note'), '') : ''}
          </div>
          ${report.warnings.length ? html`<div class="tax-warnings">${report.warnings.map((w) => html`<p class="warning">${warningText(w)}</p>`)}</div>` : ''}
          <div class="t-tax"></div>
          <p class="note legal">${t('tax.legal')}</p>
        </section>`),
    );

    root.querySelector('[data-seg="year"]')!.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest<HTMLElement>('[data-value]');
      if (b) {
        ctx.state.year = Number(b.dataset.value);
        ctx.rerender();
      }
    });

    root.querySelector('.t-tax')!.append(
      table<Sale>(
        [
          {
            key: 'sellDay',
            title: t('tax.col.sale'),
            num: true,
            fmt: (v) => date(v as number),
            csv: (v) => date(v as number),
          },
          { key: 'name', title: t('col.fund'), fmt: (v) => fundName(v as string) },
          {
            key: 'buyDay',
            title: t('tax.col.purchase'),
            num: true,
            fmt: (v) => date(v as number | null),
            csv: (v) => date(v as number | null),
          },
          { key: 'units', title: t('col.units'), num: true, minor: true, fmt: (v) => units(v as number) },
          { key: 'cost', title: t('tax.col.cost'), num: true, fmt: (v) => money(v as number) },
          { key: 'proceeds', title: t('tax.col.proceeds'), num: true, fmt: (v) => money(v as number) },
          {
            key: 'result',
            title: t('tax.col.result'),
            num: true,
            fmt: (v) => money(v as number),
            cellClass: (s) => signClass(s.result),
          },
          {
            key: 'isDeferred',
            title: '',
            fmt: (v, s) =>
              v
                ? Math.abs(s.deferred - s.result) < 0.005
                  ? t('tax.deferredAll')
                  : t('tax.deferredPart', { amount: money(s.deferred) })
                : s.released
                  ? t('tax.releasedRow', { amount: money(s.released) })
                  : '',
            csv: (v, s) =>
              v
                ? t('tax.deferredCsv', { amount: csvNumber(s.deferred, 2) })
                : s.released
                  ? t('tax.releasedCsv', { amount: csvNumber(s.released, 2) })
                  : '',
          },
        ],
        r.sales,
        { exportAs: t('tax.csv', { year }), maxHeight: 520 },
      ),
    );
  },
};
