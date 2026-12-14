// Settings: the target plan, funds and tickers, orders and benchmark, general preferences, data
// and about. Each section is a sub-route (#settings/plan …). Buttons with data-action run
// commands registered in app.ts.

import { APP } from '../app.config';
import { keysLabel } from '../commands';
import { LOCALE_NAMES, LOCALES, type LocalePreference, t } from '../i18n';
import { today } from '../lib/dates';
import { errorMessage } from '../lib/errors';
import { DEFAULT_CURRENCY, ORDERS, type PlanClassConfig, validatePlan } from '../lib/plan';
import { DEAD_DAYS } from '../lib/prices';
import { nameOf } from '../model';
import { platform } from '../platform';
import { type FundConfig, store, type Theme } from '../store';
import { group, row, type Segment, section, segmented, switchRow } from '../ui/components';
import { date, fundName, number, price } from '../ui/format';
import { el, esc, html, raw } from '../ui/html';
import { toast } from '../ui/toast';
import { fireSection } from './fire-settings';
import { planErrorText } from './plan';
import type { View, ViewContext } from './types';

export const GLOBAL_SHORTCUT = 'CommandOrControl+Shift+Space';

const SECTIONS = [
  { id: 'plan', title: 'settings.plan', render: planSection },
  { id: 'funds', title: 'settings.funds', render: fundsSection },
  { id: 'fire', title: 'settings.fire', render: fireSection },
  { id: 'orders', title: 'settings.orders', render: ordersSection },
  { id: 'general', title: 'settings.general', render: general },
  { id: 'data', title: 'settings.data', render: dataSection },
  { id: 'about', title: 'settings.about', render: about },
] as const;

export const settings: View = {
  id: 'settings',
  title: 'nav.settings',
  icon: 'settings',
  nav: 'footer',
  render(root, ctx) {
    const current = SECTIONS.find((s) => s.id === ctx.sub) ?? SECTIONS[0];
    root.append(
      el(html`
        <div class="settings">
          <nav class="settings-nav" aria-label="${t('settings.sections')}">
            ${SECTIONS.map((s) => html`<a href="#settings/${s.id}" aria-current="${s.id === current.id ? 'page' : 'false'}">${t(s.title)}</a>`)}
          </nav>
          <div class="settings-body"></div>
        </div>`),
    );
    current.render(root.querySelector<HTMLElement>('.settings-body')!, ctx);
  },
};

/** Every ISIN the user may refer to: those in the movements and those configured. */
function knownIsins(): string[] {
  return [
    ...new Set([
      ...store.movements.value.movements.map((o) => o.isin),
      ...store.config.value.funds.map((f) => f.isin),
    ]),
  ];
}

/* ---------- plan ---------- */

const emptyClass = (): PlanClassConfig => ({
  group: '',
  name: '',
  kind: 'plan',
  asset: 'fund',
  target: 0,
  isins: [],
  currency: null,
});

function planSection(root: HTMLElement, ctx: ViewContext) {
  // A draft: edited in memory and saved only with Save.
  ctx.state.planDraft ??= structuredClone(store.config.value.plan);
  const plan = ctx.state.planDraft as PlanClassConfig[];
  const m = ctx.model;
  const open = m ? m.open : new Set<string>();
  const changed = () => JSON.stringify(plan) !== JSON.stringify(store.config.value.plan);
  const planSum = () =>
    plan.filter((c) => c.kind === 'plan').reduce((s, c) => s + (Number(c.target) || 0), 0);
  const sumText = () =>
    plan.some((c) => c.kind === 'plan') ? t('settings.plan.sum', { sum: number(planSum(), 1) }) : '';
  const sumClass = () => `sum ${Math.abs(planSum() - 100) < 1e-4 ? 'ok' : 'bad'}`;

  const paint = () => {
    const error = validatePlan(plan);
    const inPlan = new Set(plan.flatMap((c) => c.isins));
    const unclassified = [...open].filter((i) => !inPlan.has(i));
    const groups = [...new Set(plan.map((c) => c.group).filter(Boolean))];
    root.innerHTML = String(html`
      ${section(t('settings.plan'), t('settings.plan.sub'))}
      <datalist id="dl-isins">${knownIsins().map((i) => html`<option value="${i}">${fundName(nameOf(i))}</option>`)}</datalist>
      <datalist id="dl-groups">${groups.map((g) => html`<option value="${g}"></option>`)}</datalist>
      ${
        plan.length
          ? ''
          : html`<div class="plan-empty"><p>${t('settings.plan.none')}</p>${open.size ? html`<button class="btn" data-do="fromPortfolio">${t('settings.plan.fromPortfolio')}</button>` : ''}</div>`
      }
      <div class="classes">${plan.map((c, i) => classRow(c, i, plan.length))}</div>
      <div class="plan-foot">
        <button class="btn" data-do="add">${t('settings.plan.add')}</button>
        <span class="${sumClass()}">${sumText()}</span>
      </div>
      ${error ? html`<p class="warning error">${planErrorText(error)}</p>` : ''}
      ${unclassified.length ? html`<p class="warning">${t('settings.plan.unclassified', { funds: unclassified.map((i) => fundName(nameOf(i))).join(', ') })}</p>` : ''}
      <div class="save-actions">
        <button class="btn primary" data-do="save" ${error || !changed() ? raw('disabled') : ''}>${t('settings.plan.save')}</button>
        ${changed() ? html`<button class="btn" data-do="discard">${t('settings.discard')}</button>` : ''}
      </div>`);
  };

  // Repainting everything would lose the field's focus: only the footer is updated.
  const updateFoot = () => {
    const error = validatePlan(plan);
    const foot = root.querySelector<HTMLElement>('.sum')!;
    foot.textContent = sumText();
    foot.className = sumClass();
    let w = root.querySelector('.warning.error');
    if (error && !w) {
      w = el('<p class="warning error"></p>');
      root.querySelector('.plan-foot')!.after(w);
    }
    if (w) {
      if (error) w.textContent = planErrorText(error);
      else w.remove();
    }
    root.querySelector<HTMLButtonElement>('[data-do="save"]')!.disabled = !!error || !changed();
  };

  root.addEventListener('input', (ev) => {
    const input = ev.target as HTMLInputElement | HTMLSelectElement;
    const row = input.closest<HTMLElement>('[data-i]');
    const k = input.dataset.field;
    if (!row || !k) return;
    const c = plan[Number(row.dataset.i)]!;
    const v = input.type === 'number' ? Number(input.value) : input.value;
    if (k.startsWith('currency.')) {
      if (c.currency) (c.currency as unknown as Record<string, unknown>)[k.slice(9)] = v;
    } else (c as unknown as Record<string, unknown>)[k] = v;
    if (k === 'kind' || k === 'asset') paint();
    else updateFoot();
  });
  const addIsin = (input: HTMLInputElement) => {
    const i = input.closest<HTMLElement>('[data-i]')!.dataset.i!;
    const c = plan[Number(i)]!;
    for (const isin of input.value
      .toUpperCase()
      .split(/[\s,;]+/)
      .filter(Boolean))
      if (!c.isins.includes(isin)) c.isins.push(isin);
    paint();
    root.querySelector<HTMLElement>(`[data-i="${i}"] .new-isin`)?.focus();
  };
  root.addEventListener('keydown', (ev) => {
    const input = ev.target as HTMLInputElement;
    if (ev.key === 'Enter' && input.matches('.new-isin')) {
      ev.preventDefault();
      addIsin(input);
    }
  });
  root.addEventListener('change', (ev) => {
    const input = ev.target as HTMLInputElement;
    if (input.matches('.new-isin') && input.value.trim()) addIsin(input);
  });

  root.addEventListener('click', async (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-do]');
    if (!b) return;
    const i = Number(b.closest<HTMLElement>('[data-i]')?.dataset.i);
    switch (b.dataset.do) {
      case 'add':
        plan.push(emptyClass());
        paint();
        root.querySelector<HTMLElement>(`[data-i="${plan.length - 1}"] input`)?.focus();
        return;
      case 'remove':
        plan.splice(i, 1);
        break;
      case 'up':
        if (i > 0) [plan[i - 1], plan[i]] = [plan[i]!, plan[i - 1]!];
        break;
      case 'down':
        if (i < plan.length - 1) [plan[i + 1], plan[i]] = [plan[i]!, plan[i + 1]!];
        break;
      case 'removeIsin': {
        const c = plan[i]!;
        c.isins = c.isins.filter((x) => x !== b.dataset.isin);
        if (c.currency && !c.isins.includes(c.currency.hedged)) c.currency.hedged = '';
        if (c.currency && !c.isins.includes(c.currency.unhedged)) c.currency.unhedged = '';
        break;
      }
      case 'currency': {
        const c = plan[i]!;
        c.currency = c.currency
          ? null
          : { hedged: c.isins[0] ?? '', unhedged: c.isins[1] ?? '', ...DEFAULT_CURRENCY };
        break;
      }
      case 'fromPortfolio': {
        if (!m?.pos.length) return;
        const total = m.pos.reduce((s, p) => s + p.value, 0);
        const weights = m.pos.map((p) => Math.round((p.value / total) * 100));
        weights[0]! += 100 - weights.reduce((s, x) => s + x, 0);
        plan.push(
          ...m.pos.map((p, k) => ({
            ...emptyClass(),
            group: t('summary.portfolio'),
            name: fundName(p.name).slice(0, 40),
            target: weights[k]!,
            isins: [p.isin],
          })),
        );
        break;
      }
      case 'discard':
        ctx.state.planDraft = structuredClone(store.config.value.plan);
        ctx.rerender();
        return;
      case 'save': {
        const clean = plan.map((c) => ({ ...c, group: c.group.trim(), name: c.name.trim() }));
        await store.config.update((cfg) => {
          cfg.plan = structuredClone(clean);
        });
        ctx.state.planDraft = structuredClone(store.config.value.plan);
        toast(t('settings.plan.saved'));
        ctx.recompute();
        return;
      }
      default:
        return;
    }
    paint();
  });
  paint();
}

function classRow(c: PlanClassConfig, i: number, n: number) {
  const sel = (v: boolean) => (v ? raw('selected') : '');
  return html`
    <div class="class" data-i="${i}">
      <div class="class-row">
        <label class="mini" title="${t('settings.plan.group.hint')}"><span>${t('settings.plan.group')}</span><input data-field="group" value="${c.group}" list="dl-groups" placeholder="${t('settings.plan.group.placeholder')}"></label>
        <label class="mini wide"><span>${t('plan.col.class')}</span><input data-field="name" value="${c.name}" placeholder="${t('settings.plan.class.placeholder')}"></label>
        <label class="mini" title="${t('settings.plan.kind.hint')}"><span>${t('settings.plan.kind')}</span><select data-field="kind">
          <option value="plan" ${sel(c.kind === 'plan')}>${t('settings.plan.kind.plan')}</option>
          <option value="fixed" ${sel(c.kind === 'fixed')}>${t('settings.plan.kind.fixed')}</option>
          <option value="tactical" ${sel(c.kind === 'tactical')}>${t('settings.plan.kind.tactical')}</option>
        </select></label>
        <label class="mini short" title="${t('settings.plan.target.hint')}"><span>${c.kind === 'fixed' ? t('settings.plan.target.fixed') : t('settings.plan.target.pct')}</span>
          <input type="number" step="0.5" min="0" data-field="target" value="${c.kind === 'tactical' ? '' : c.target}" ${c.kind === 'tactical' ? raw('disabled placeholder="—"') : ''}></label>
        <label class="mini" title="${t('settings.plan.asset.hint')}"><span>${t('settings.plan.asset')}</span><select data-field="asset">
          <option value="fund" ${sel(c.asset !== 'etf')}>${t('settings.plan.asset.fund')}</option>
          <option value="etf" ${sel(c.asset === 'etf')}>${t('settings.plan.asset.etf')}</option>
        </select></label>
        <div class="class-buttons">
          <button class="icon-btn" data-do="up" title="${t('settings.plan.up')}" aria-label="${t('settings.plan.up')}" ${i === 0 ? raw('disabled') : ''}>↑</button>
          <button class="icon-btn" data-do="down" title="${t('settings.plan.down')}" aria-label="${t('settings.plan.down')}" ${i === n - 1 ? raw('disabled') : ''}>↓</button>
          <button class="icon-btn danger" data-do="remove" title="${t('settings.plan.remove')}" aria-label="${t('settings.plan.remove')}">×</button>
        </div>
      </div>
      <div class="class-isins">
        ${c.isins.map(
          (isin, k) =>
            html`<span class="isin-chip" title="${nameOf(isin)}">${k === 0 && !c.currency ? html`<em>${t('settings.plan.buys')}</em>` : ''}${fundName(nameOf(isin)).slice(0, 34)}<small>${isin}</small><button data-do="removeIsin" data-isin="${isin}" aria-label="${t('settings.plan.removeIsin', { isin })}">×</button></span>`,
        )}
        <input class="new-isin" list="dl-isins" placeholder="${t('settings.plan.addIsin')}" aria-label="${t('settings.plan.addIsin')}" size="16">
        ${c.isins.length >= 2 && c.asset !== 'etf' ? html`<button class="link" data-do="currency">${c.currency ? t('settings.plan.currency.remove') : t('settings.plan.currency.add')}</button>` : ''}
      </div>
      ${c.currency ? currencyRow(c) : ''}
    </div>`;
}

function currencyRow(c: PlanClassConfig) {
  const d = c.currency!;
  const options = (selected: string) =>
    c.isins.map(
      (i) =>
        html`<option value="${i}" ${i === selected ? raw('selected') : ''}>${fundName(nameOf(i)).slice(0, 40)}</option>`,
    );
  return html`
    <div class="class-currency">
      <p>${t('settings.plan.currency.sub')}</p>
      <div class="class-row">
        <label class="mini wide" title="${t('settings.plan.currency.hedged.hint')}"><span>${t('settings.plan.currency.hedged')}</span><select data-field="currency.hedged">${options(d.hedged)}</select></label>
        <label class="mini wide" title="${t('settings.plan.currency.unhedged.hint')}"><span>${t('settings.plan.currency.unhedged')}</span><select data-field="currency.unhedged">${options(d.unhedged)}</select></label>
        <label class="mini short" title="${t('settings.plan.currency.pair.hint')}"><span>${t('settings.plan.currency.pair')}</span><input data-field="currency.pair" value="${d.pair}"></label>
        <label class="mini short" title="${t('settings.plan.currency.cutoff.hint')}"><span>${t('settings.plan.currency.cutoff')}</span><input type="number" step="0.01" data-field="currency.cutoff" value="${d.cutoff}"></label>
        <label class="mini short" title="${t('settings.plan.currency.toHedged.hint')}"><span>${t('settings.plan.currency.toHedged')}</span><input type="number" step="0.01" data-field="currency.toHedged" value="${d.toHedged}"></label>
        <label class="mini short" title="${t('settings.plan.currency.toUnhedged.hint')}"><span>${t('settings.plan.currency.toUnhedged')}</span><input type="number" step="0.01" data-field="currency.toUnhedged" value="${d.toUnhedged}"></label>
      </div>
    </div>`;
}

/* ---------- funds and prices ---------- */

function fundsSection(root: HTMLElement, ctx: ViewContext) {
  const resolved = new Map((ctx.model?.resolved ?? []).map((r) => [r.isin, r]));
  const name = (isin: string) => fundName(nameOf(isin));
  const isins = knownIsins().sort(
    (a, b) =>
      Number(resolved.get(b)?.open ?? false) - Number(resolved.get(a)?.open ?? false) ||
      name(a).localeCompare(name(b)),
  );
  ctx.state.fundsDraft ??= Object.fromEntries(
    store.config.value.funds.map((f) => [f.isin, { ticker: f.ticker, name: f.name }]),
  );
  const draft = ctx.state.fundsDraft as Record<string, { ticker: string; name: string }>;
  const SOURCE = {
    yahoo: t('settings.funds.source.yahoo'),
    manual: t('settings.funds.source.manual'),
    cost: t('settings.funds.source.cost'),
  };

  root.innerHTML = String(html`
    ${section(t('settings.funds'), t('settings.funds.sub'))}
    <div class="table-box"><div class="table-scroll"><table class="editable">
      <thead><tr><th>${t('col.fund')}</th><th>${t('settings.funds.ticker')}</th><th>${t('settings.funds.prices')}</th><th class="num minor">${t('settings.funds.lastData')}</th><th></th></tr></thead>
      <tbody>${isins.map((isin) => {
        const r = resolved.get(isin);
        const f = draft[isin] ?? { ticker: '', name: '' };
        const old =
          r?.open && r.source === 'yahoo' && r.lastData !== null && today() - r.lastData > DEAD_DAYS;
        return html`<tr data-isin="${isin}" class="${r && !r.open ? 'closed' : ''}">
          <td><input class="fund-name" data-field="name" value="${f.name}" placeholder="${name(isin)}"><small class="isin">${isin}${r && !r.open ? `, ${t('settings.funds.closed')}` : ''}</small></td>
          <td><input class="ticker" data-field="ticker" value="${f.ticker}" placeholder="${r?.ticker ?? t('settings.funds.auto')}" size="14"></td>
          <td class="${r?.open && r.source !== 'yahoo' ? 'down' : ''}">${r ? SOURCE[r.source] : '—'}${r?.currency && r.currency !== 'EUR' ? t('settings.funds.inCurrency', { currency: r.currency }) : ''}</td>
          <td class="num minor ${old ? 'down' : ''}">${r?.lastData ? date(r.lastData) : '—'}</td>
          <td><button class="btn small" data-do="search">${t('settings.funds.search')}</button></td>
        </tr>
        <tr class="candidates" data-for="${isin}" hidden><td colspan="5"></td></tr>`;
      })}</tbody>
    </table></div></div>
    <div class="save-actions">
      <button class="btn primary" data-do="save">${t('settings.funds.save')}</button>
      <button class="btn" data-do="force">${t('settings.funds.force')}</button>
    </div>`);

  root.addEventListener('input', (ev) => {
    const input = ev.target as HTMLInputElement;
    const tr = input.closest<HTMLElement>('tr[data-isin]');
    if (!tr) return;
    draft[tr.dataset.isin!] ??= { ticker: '', name: '' };
    const f = draft[tr.dataset.isin!]!;
    if (input.dataset.field === 'name' || input.dataset.field === 'ticker')
      f[input.dataset.field] = input.value.trim();
  });
  root.addEventListener('click', async (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-do]');
    if (!b) return;
    if (b.dataset.do === 'search') {
      const isin = b.closest<HTMLElement>('tr')!.dataset.isin!;
      const row = root.querySelector<HTMLTableRowElement>(`tr[data-for="${isin}"]`)!;
      const cell = row.firstElementChild!;
      row.hidden = false;
      cell.innerHTML = String(html`<p class="note">${t('settings.funds.searching')}</p>`);
      try {
        let found = await platform.quotes.search(isin);
        if (!found.length)
          found = await platform.quotes.search(nameOf(isin).split(' ').slice(0, 4).join(' '));
        const top = found.slice(0, 6);
        const quotes = await Promise.all(
          top.map((s) => platform.quotes.history(s.symbol, today() - 14).catch(() => null)),
        );
        cell.innerHTML = top.length
          ? String(
              html`<div class="candidate-list">${top.map((s, k) => {
                const p = quotes[k];
                const last = p?.v.length
                  ? t('settings.funds.lastQuote', {
                      price: price(p.v[p.v.length - 1]!, 2, p.currency?.length === 3 ? p.currency : 'EUR'),
                      date: date(p.d[p.d.length - 1]!),
                    })
                  : t('settings.funds.noRecent');
                return html`<button class="candidate" data-do="use" data-ticker="${s.symbol}"><b>${s.symbol}</b><span>${s.name ?? ''}</span><small>${s.exchange ? `${s.exchange}, ` : ''}${last}</small></button>`;
              })}</div>`,
            )
          : String(html`<p class="note">${t('settings.funds.notFound')}</p>`);
      } catch (e) {
        cell.innerHTML = `<p class="warning error">${esc(errorMessage(e))}</p>`;
      }
    }
    if (b.dataset.do === 'use') {
      const row = b.closest<HTMLTableRowElement>('tr')!;
      const isin = row.dataset.for!;
      draft[isin] ??= { ticker: '', name: '' };
      draft[isin]!.ticker = b.dataset.ticker!;
      root.querySelector<HTMLInputElement>(`tr[data-isin="${isin}"] .ticker`)!.value = b.dataset.ticker!;
      row.hidden = true;
    }
    if (b.dataset.do === 'save' || b.dataset.do === 'force') {
      // Only rows with something written are kept.
      const funds: FundConfig[] = Object.entries(draft)
        .filter(([, f]) => f.ticker || f.name)
        .map(([isin, f]) => ({ isin, ticker: f.ticker, name: f.name }));
      await store.config.update((c) => {
        c.funds = funds;
      });
      ctx.state.fundsDraft = undefined;
      await ctx.reloadPrices({ force: b.dataset.do === 'force' });
    }
  });
}

/* ---------- orders and benchmark ---------- */

function ordersSection(root: HTMLElement, ctx: ViewContext) {
  const o = store.config.value.orders;
  const b = store.config.value.benchmark;
  const options = store.config.value.funds.filter((f) => f.ticker);
  const other = !options.some((f) => f.ticker === b.ticker);
  const num = (key: string, label: string, value: number, step: number, suffix: string, hint = '') => html`
    <label class="field"><span>${label}</span><span class="with-suffix"><input type="number" step="${step}" min="0" data-key="${key}" value="${value}"><i>${suffix}</i></span>${hint ? html`<small>${hint}</small>` : ''}</label>`;

  root.innerHTML = String(html`
    ${section(t('settings.bench.title'), t('settings.bench.sub'))}
    <div class="fields">
      <label class="field wide"><span>${t('settings.bench.compare')}</span><select class="bench">
        ${options.map((f) => html`<option value="${f.ticker}" ${f.ticker === b.ticker ? raw('selected') : ''}>${fundName(f.name || nameOf(f.isin))}</option>`)}
        <option value="" ${other ? raw('selected') : ''}>${t('settings.bench.other')}</option>
      </select><small>${t('settings.bench.compare.hint')}</small></label>
      <label class="field other" ${other ? '' : raw('hidden')}><span>${t('settings.funds.ticker')}</span><input class="bench-ticker" value="${other ? b.ticker : ''}" placeholder="IWDA.AS"></label>
    </div>
    ${section(t('settings.orders.title'), t('settings.orders.sub'))}
    <div class="fields">
      ${num('fundMinimum', t('settings.orders.fundMinimum'), o.fundMinimum, 5, '€', t('settings.orders.fundMinimum.hint'))}
      ${num('etfMinimum', t('settings.orders.etfMinimum'), o.etfMinimum, 50, '€', t('settings.orders.etfMinimum.hint'))}
      ${num('etfFee', t('settings.orders.etfFee'), +(o.etfFee * 100).toFixed(4), 0.01, '%', t('settings.orders.etfFee.hint'))}
      ${num('etfMinFee', t('settings.orders.etfMinFee'), o.etfMinFee, 0.5, '€', t('settings.orders.etfMinFee.hint'))}
      ${num('etfOrderMargin', t('settings.orders.margin'), o.etfOrderMargin, 10, '€', t('settings.orders.margin.hint'))}
    </div>
    ${section(t('settings.bands.title'), t('settings.bands.sub'))}
    <div class="fields">
      ${num('absoluteBand', t('settings.bands.absolute'), +(o.absoluteBand * 100).toFixed(2), 0.5, t('settings.bands.points'), t('settings.bands.absolute.hint'))}
      ${num('relativeBand', t('settings.bands.relative'), +(o.relativeBand * 100).toFixed(2), 5, t('settings.bands.ofTarget'), t('settings.bands.relative.hint'))}
    </div>
    <div class="save-actions">
      <button class="btn primary" data-do="save">${t('settings.save')}</button>
      <button class="btn" data-do="defaults">${t('settings.orders.defaults')}</button>
    </div>`);

  root.querySelector('.bench')!.addEventListener('change', (ev) => {
    root.querySelector<HTMLElement>('.other')!.hidden = (ev.target as HTMLSelectElement).value !== '';
  });
  root.addEventListener('click', async (ev) => {
    const bt = (ev.target as Element).closest<HTMLElement>('[data-do]');
    if (!bt) return;
    // The plan keeps the minimums edited there: with new settings they go back to these.
    ctx.forget('plan', ['minFunds', 'minEtf']);
    if (bt.dataset.do === 'defaults') {
      await store.config.update((c) => {
        c.orders = { ...ORDERS };
      });
      ctx.recompute();
      return;
    }
    const n = (k: string) => Number(root.querySelector<HTMLInputElement>(`[data-key="${k}"]`)!.value) || 0;
    const sel = root.querySelector<HTMLSelectElement>('.bench')!;
    const ticker = sel.value || root.querySelector<HTMLInputElement>('.bench-ticker')!.value.trim();
    const name = sel.value ? (sel.selectedOptions[0]?.textContent ?? ticker) : ticker;
    const changes = ticker !== store.config.value.benchmark.ticker;
    await store.config.update((c) => {
      c.orders = {
        fundMinimum: n('fundMinimum'),
        etfMinimum: n('etfMinimum'),
        etfFee: n('etfFee') / 100,
        etfMinFee: n('etfMinFee'),
        etfOrderMargin: n('etfOrderMargin'),
        absoluteBand: n('absoluteBand') / 100,
        relativeBand: n('relativeBand') / 100,
      };
      c.benchmark = { ticker, name };
    });
    toast(t('settings.saved'));
    if (changes) await ctx.reloadBenchmark();
    else ctx.recompute();
  });
}

/* ---------- general ---------- */

function general(root: HTMLElement, ctx: ViewContext) {
  const p = store.config.value.preferences;
  const themes: Segment<Theme>[] = [
    { value: 'system', text: t('settings.theme.system'), label: t('theme.system') },
    { value: 'light', text: t('settings.theme.light'), label: t('theme.light') },
    { value: 'dark', text: t('settings.theme.dark'), label: t('theme.dark') },
  ];
  const locales: LocalePreference[] = ['system', ...LOCALES];
  const shortcut = keysLabel('mod+shift+space', t('keys.shift'));
  root.innerHTML = String(html`
    ${section(t('settings.general'), t('settings.general.sub'))}
    ${group([
      row(t('settings.theme'), '', segmented('theme', themes, p.theme)),
      row(
        t('settings.language'),
        '',
        html`<select name="locale" aria-label="${t('settings.language')}">${locales.map(
          (l) =>
            html`<option value="${l}" ${l === p.locale ? raw('selected') : ''}>${l === 'system' ? t('locale.system') : LOCALE_NAMES[l]}</option>`,
        )}</select>`,
      ),
    ])}
    ${
      platform.isApp && !platform.mobile
        ? group([
            switchRow('updates', t('settings.updates'), p.updates),
            switchRow(
              'globalShortcut',
              t('settings.shortcut', { shortcut }),
              p.globalShortcut,
              t('settings.shortcut.hint'),
            ),
          ])
        : ''
    }`);

  root.querySelector('[data-seg="theme"]')?.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-value]');
    if (b) void ctx.setPreference('theme', b.dataset.value as Theme);
  });
  root.addEventListener('change', (ev) => {
    const input = ev.target as HTMLInputElement | HTMLSelectElement;
    if (input.name === 'locale') void ctx.setPreference('locale', input.value as LocalePreference);
    if (input.name === 'updates') void ctx.setPreference('updates', (input as HTMLInputElement).checked);
    if (input.name === 'globalShortcut')
      void ctx.setPreference('globalShortcut', (input as HTMLInputElement).checked);
  });
}

/* ---------- data ---------- */

function dataSection(root: HTMLElement) {
  const mov = store.movements.value.movements;
  const summary = mov.length
    ? t('settings.data.summary', {
        ops: t('count.operations', { count: mov.length }),
        funds: t('count.funds', { count: new Set(mov.map((o) => o.isin)).size }),
        from: date(mov[0]!.day),
        to: date(mov[mov.length - 1]!.day),
      })
    : t('settings.data.empty');
  root.innerHTML = String(html`
    ${section(t('settings.data'), `${summary} ${t('settings.data.sub')}`)}
    ${store.demo ? html`<p class="warning">${t('settings.data.demo')}</p>` : ''}
    ${group([
      row(
        t('import.title'),
        t('settings.data.import.text'),
        html`<button class="btn" data-action="inversis.open">${t('sidebar.inversis')}</button>
          <button class="btn primary" data-action="statements.import">${t('import.title')}</button>`,
      ),
      row(
        t('settings.data.backup.title'),
        t('settings.data.backup.text'),
        html`<button class="btn" data-action="backup.export">${t('settings.data.backup.export')}</button>
          <button class="btn" data-action="backup.restore">${t('settings.data.backup.restore')}</button>`,
      ),
      // On a phone the app's private folder cannot be opened in a file manager.
      ...(platform.mobile
        ? []
        : [
            row(
              t('settings.data.folder.title'),
              t('settings.data.folder.text'),
              html`<button class="btn" data-action="folder.data">${t('settings.data.folder.open')}</button>
          <button class="btn" data-action="folder.logs">${t('settings.data.logs.open')}</button>`,
            ),
          ]),
    ])}
    ${group([
      row(
        t('settings.data.reset.title'),
        t('settings.data.reset.text'),
        html`<button class="btn danger" data-action="data.reset">${t('reset.action')}</button>`,
        true,
      ),
    ])}`);
}

/* ---------- about ---------- */

function about(root: HTMLElement) {
  root.innerHTML = String(html`
    ${section(t('settings.about'), t('settings.about.sub'))}
    ${group([
      row(
        APP.name,
        html`<span class="version selectable" data-testid="version">…</span>`,
        platform.isApp && !platform.mobile
          ? html`<button class="btn" data-action="updates.check">${t('settings.about.check')}</button>`
          : '',
      ),
      row(
        t('settings.about.privacy.title'),
        t('settings.about.privacy.text', { shortcut: keysLabel('mod+shift+h', t('keys.shift')) }),
      ),
      row(
        t('settings.about.code.title'),
        t('settings.about.code.text'),
        APP.repo
          ? html`<button class="btn" data-action="help.repo">${t('settings.about.code.open')}</button>
              <button class="btn" data-action="help.report">${t('error.report')}</button>`
          : '',
      ),
    ])}
    ${platform.isApp ? '' : html`<p class="note">${t('settings.about.browser')}</p>`}`);
  void platform.version().then((v) => {
    const n = root.querySelector('.version');
    if (n) n.textContent = t('settings.about.version', { version: v });
  });
}
