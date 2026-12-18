// The app shell: sidebar, hash routing (#view or #view/sub), the header with the portfolio's
// figures, warnings, the update and sample-portfolio bands, preferences (theme, language, privacy),
// the native menu and the commands (import, prices, backup, restore, reset, updates, folders).
// Views live in src/views/ and only paint their own area.

import { APP } from './app.config';
import { accelerator, installShortcuts, keysLabel, registerCommand, runCommand } from './commands';
import { list, setLocale, t } from './i18n';
import { today, yearOf } from './lib/dates';
import { toAppError } from './lib/errors';
import { addImported, importStatements, rowsFromBytes, StatementError } from './lib/import';
import {
  computeModel,
  demoPortfolio,
  exchangeRate,
  type LoadedPrices,
  loadBenchmark,
  loadPrices,
  type Model,
  nameOf,
} from './model';
import { platform, type Update } from './platform';
import { saveAnnualReport } from './report';
import { type Config, InvalidBackupError, NewerVersionError, store, THEMES } from './store';
import { animateCharts, clearCharts } from './ui/charts';
import { chip, icon, installSegmentedKeys } from './ui/components';
import { installCrashHandler } from './ui/crash';
import {
  date,
  dateShort,
  fundName,
  money,
  money0,
  moneySigned,
  percent,
  percentSigned,
  pp,
  setPrivate,
} from './ui/format';
import { $, el, html, type Raw } from './ui/html';
import { toast } from './ui/toast';
import { DEFAULT_VIEW, findView, VIEWS } from './views';
import { className } from './views/plan';
import { GLOBAL_SHORTCUT } from './views/settings';
import type { ViewContext } from './views/types';

const INVERSIS_URL = 'https://www.inversis.com/index.html?cobranding=cbmyinvestor';

const app = {
  route: DEFAULT_VIEW,
  sub: null as string | null,
  /** Per-view UI state (see ViewContext.state). */
  state: {} as Record<string, Record<string, unknown>>,
  update: null as Update | null,
  model: null as Model | null,
  lastPrices: null as LoadedPrices | null,
  /** Exchange pair → last close (undefined while downloading). */
  rates: new Map<string, number | null | undefined>(),
  loading: false,
  /** A load asked for while another was running. */
  pending: null as { force: boolean } | null,
  /** Cached prices on screen while new ones arrive. */
  refreshing: false,
};

const PRIVATE_KEYS = 'mod+shift+h';

/** Turns an error into a message for the user (network errors from Yahoo have their own). */
function errorText(e: unknown): string {
  const err = toAppError(e);
  if (err.kind === 'offline') return t('prices.offline');
  if (err.kind === 'rate_limited') return t('prices.rateLimited');
  return err.message;
}

/* ---------- shell ---------- */

// public/icon.svg under the build's base path (/ in the app, /rumbo/ in the web demo)
const ICON = `${import.meta.env.BASE_URL}icon.svg`;

function shell() {
  document.body.replaceChildren(
    el(html`
      <div class="app">
        <aside class="sidebar">
          <div class="brand"><img src="${ICON}" alt=""><span>${APP.name}</span></div>
          <nav class="nav" aria-label="${t('nav.sections')}">
            ${VIEWS.filter((v) => v.nav === 'main').map((v) => html`<a href="#${v.id}" data-route="${v.id}" aria-label="${t(v.title)}" title="${t(v.title)}">${icon(v.icon)}<span>${t(v.title)}</span></a>`)}
          </nav>
          <div class="sidebar-foot">
            <button class="side-btn" data-action="inversis.open" title="${t('sidebar.inversis.title')}">${icon('external')}<span>${t('sidebar.inversis')}</span></button>
            <button class="side-btn" data-action="statements.import" title="${t('sidebar.import.title')}">${icon('download')}<span>${t('import.title')}</span></button>
            <button class="side-btn needs-data" data-action="prices.refresh" title="${t('sidebar.refresh.title')}">${icon('refresh')}<span>${t('sidebar.refresh')}</span></button>
            <button class="side-btn" data-action="private.toggle" aria-pressed="false" title="${t('sidebar.private.title', { shortcut: keysLabel(PRIVATE_KEYS, t('keys.shift')) })}">${icon('eye')}<span class="private-text"></span></button>
            <button class="side-btn" data-action="theme.toggle" title="${t('sidebar.theme.title')}">${icon('theme')}<span class="theme-text"></span></button>
            ${VIEWS.filter((v) => v.nav === 'footer').map((v) => html`<a class="side-btn" href="#${v.id}" data-route="${v.id}" aria-label="${t(v.title)}" title="${t(v.title)}">${icon(v.icon)}<span>${t(v.title)}</span></a>`)}
          </div>
        </aside>
        <main tabindex="-1">
          <div class="band"></div>
          <header class="header"></header>
          <div class="warnings"></div>
          <div class="view"></div>
        </main>
      </div>`),
  );
}

/* ---------- preferences ---------- */

function applyPreferences() {
  const p = store.config.value.preferences;
  document.documentElement.dataset.theme = p.theme;
  setLocale(p.locale);
  setPrivate(p.private);
}

/** Labels that depend on preferences, without rebuilding the shell. */
function paintPreferenceLabels() {
  const p = store.config.value.preferences;
  const b = document.querySelector('[data-action="private.toggle"]');
  if (b) {
    b.setAttribute('aria-pressed', String(p.private));
    $('.private-text', b).textContent = p.private ? t('sidebar.private.show') : t('sidebar.private.hide');
  }
  const th = document.querySelector('.theme-text');
  if (th) th.textContent = t(`theme.${p.theme}`);
}

async function setPreference<K extends keyof Config['preferences']>(key: K, value: Config['preferences'][K]) {
  const before = store.config.value.preferences.locale;
  await store.config.update((c) => {
    c.preferences[key] = value;
  });
  applyPreferences();
  if (key === 'globalShortcut') await applyGlobalShortcut();
  if (key === 'locale' && value !== before) {
    // Every label is translated at paint time: rebuild the shell and the native menu.
    shell();
    await buildMenu();
  }
  paint();
}

async function applyGlobalShortcut() {
  try {
    await platform.setGlobalShortcut(store.config.value.preferences.globalShortcut ? GLOBAL_SHORTCUT : null);
  } catch (e) {
    toast(errorText(e), 'error');
  }
}

/* ---------- header: the portfolio's value leads ---------- */

function paintHeader() {
  const box = $('.header');
  const m = app.model;
  const view = findView(app.route);
  if (!m || !view?.data) {
    box.innerHTML = '';
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const year = yearOf(m.today);
  const yi = m.yearly.years.indexOf(year);
  const yearReturn = yi >= 0 ? m.yearly.v[yi]! : Number.NaN;
  const bi = m.bench ? m.bench.yearly.years.indexOf(year) : -1;
  const benchYear = m.bench && bi >= 0 ? m.bench.yearly.v[bi]! : Number.NaN;
  const vsYear = yearReturn - benchYear;
  // With less than a year of history the annualised IRR exaggerates: show the period's.
  const days = m.today - m.cal.d0;
  const annual = days >= 365;
  const ofPeriod = (r: number) => (annual ? r : (1 + r) ** (days / 365) - 1);
  const irrShown = ofPeriod(m.irr);
  const vsIrr = irrShown - ofPeriod(m.bench?.irr ?? Number.NaN);
  const pricesText =
    m.pricesFrom === m.pricesTo
      ? t('header.prices', { date: date(m.pricesTo) })
      : t('header.pricesRange', { from: dateShort(m.pricesFrom), to: date(m.pricesTo) });
  let iMin = 0;
  m.drawdown.forEach((v, i) => {
    if (v < m.drawdown[iMin]!) iMin = i;
  });
  const out = m.classes ? m.classes.filter((c) => c.outOfBand).map((c) => className(c.name)) : null;
  const closedCount = m.closed.filter((c) => !c.open).length;

  const fig = (label: string, value: string, extra: Raw | string, note: string) => html`
    <div class="kpi"><span class="label">${label}</span><b>${value}</b><span class="extra">${extra}</span><small>${note}</small></div>`;
  box.innerHTML = String(html`
    <div class="head-value">
      <span class="label">${t('header.value')}</span>
      <div class="value">${money(m.currentValue)}</div>
      <div class="session">${chip(moneySigned(m.dayChange, 2), m.dayChange)}<span>${t('header.session', { date: dateShort(m.sessionDay) })}</span></div>
    </div>
    <div class="kpis">
      ${fig(t('header.contributed'), money0(m.invested), chip(t('header.inYear', { amount: moneySigned(m.contributedThisYear), year })), t('header.since', { date: date(m.cal.d0) }))}
      ${fig(t('header.gain'), money0(m.gain), m.invested > 0 ? chip(percentSigned(m.gain / m.invested), m.gain) : '', t('header.gain.note', { realised: money0(m.realised), unrealised: money0(m.unrealised) }))}
      ${fig(t('header.yearReturn', { year }), percentSigned(yearReturn), Number.isNaN(vsYear) ? '' : chip(t('header.vsIndex', { pp: pp(vsYear, 2) }), vsYear), t('header.twr'))}
      ${fig(annual ? t('header.irr') : t('header.irrPeriod'), percentSigned(irrShown), Number.isNaN(vsIrr) ? '' : chip(t('header.vsIndex', { pp: pp(vsIrr, 2) }), vsIrr), annual ? t('header.irr.note') : t('header.irrPeriod.note'))}
    </div>
    <div class="status-line">
      <span>${pricesText}${app.refreshing ? html`<span class="refreshing">${t('header.refreshing')}</span>` : ''}</span>
      <span>${t('header.funds', { open: t('count.openFunds', { count: m.pos.length }), closed: t('count.closed', { count: closedCount }) })}</span>
      <span>${t('header.maxDrawdown', { pct: percent(m.drawdown[iMin]!, 1) })}</span>
      ${out === null ? '' : out.length ? html`<a href="#plan" class="plan-status bad" title="${list(out)}">${t('header.outOfBand', { count: out.length })}</a>` : html`<a href="#plan" class="plan-status ok">${t('header.inBand')}</a>`}
    </div>`);
}

/** Days after the last imported operation when the header asks for this month's statement. */
const OLD_STATEMENT_DAYS = 35;

/** Day of the last imported operation; null with nothing imported or in the sample portfolio. */
function lastStatementDay(): number | null {
  const mov = store.movements.value.movements;
  if (store.demo || !mov.length) return null;
  return mov.reduce((max, o) => Math.max(max, o.day), mov[0]!.day);
}

function paintWarnings() {
  const box = $('.warnings');
  const m = app.model;
  const items: Raw[] = [];
  if (m?.offline) {
    items.push(
      html`<p class="warning">${t('warn.offline')} <button class="link" data-action="prices.refresh">${t('warn.retry')}</button></p>`,
    );
  }
  const last = lastStatementDay();
  if (last !== null && today() - last > OLD_STATEMENT_DAYS) {
    items.push(
      html`<p class="warning">${t('warn.oldStatement', { date: date(last) })} <button class="link" data-action="statements.import">${t('warn.importStatement')}</button></p>`,
    );
  }
  if (m && findView(app.route)?.data) {
    const source = new Map(m.resolved.map((r) => [r.isin, r.source]));
    const of = (kind: string) =>
      m.unquoted.filter((i) => source.get(i) === kind).map((i) => fundName(nameOf(i)));
    const manual = of('manual');
    const cost = of('cost');
    const toFunds = html`<a class="link" href="#settings/funds">${t('warn.setTicker')}</a>`;
    if (manual.length)
      items.push(html`<p class="warning">${t('warn.manual', { funds: list(manual) })} ${toFunds}</p>`);
    if (cost.length)
      items.push(html`<p class="warning">${t('warn.cost', { funds: list(cost) })} ${toFunds}</p>`);
    if (m.stale.length) {
      const funds = m.stale.map((r) =>
        t('warn.staleFund', { fund: fundName(nameOf(r.isin)), date: date(r.lastData) }),
      );
      items.push(html`<p class="warning">${t('warn.stale', { funds: list(funds) })} ${toFunds}</p>`);
    }
    if (m.negative.length)
      items.push(
        html`<p class="warning error">${t('warn.negative', { funds: list(m.negative.map((i) => fundName(nameOf(i)))) })}</p>`,
      );
  }
  box.innerHTML = String(html`${items}`);
}

function paintBand() {
  const parts: Raw[] = [];
  if (store.demo) {
    parts.push(
      html`<div class="band-demo">${t('demo.band')} <button class="link" data-action="demo.leave">${t('demo.leave')}</button></div>`,
    );
  }
  if (platform.syntheticQuotes && !store.demo && store.movements.value.movements.length) {
    parts.push(html`<div class="band-demo band-browser">${t('browser.band')}</div>`);
  }
  if (app.update) {
    parts.push(
      html`<div class="band-update">${t('update.available', { app: APP.name, version: app.update.version })} <button class="link" data-action="updates.install">${t('update.install')}</button></div>`,
    );
  }
  $('.band').innerHTML = String(html`${parts}`);
}

/* ---------- views ---------- */

function context(): ViewContext {
  app.state[app.route] ??= {};
  return {
    state: app.state[app.route]!,
    sub: app.sub,
    model: app.model,
    rerender: () => paintView({ animate: false }),
    navigate: (route) => {
      location.hash = route;
    },
    setPreference,
    recompute,
    reloadPrices: (opts) => loadAndCompute(opts),
    reloadBenchmark,
    forget: (view, keys) => {
      for (const k of keys) delete app.state[view]?.[k];
    },
    rate: (pair) => {
      if (!app.rates.has(pair)) {
        app.rates.set(pair, undefined);
        void exchangeRate(pair)
          .catch(() => null)
          .then((v) => {
            app.rates.set(pair, v);
            if (app.route === 'plan') paintView({ animate: false });
          });
      }
      return app.rates.get(pair);
    },
  };
}

function paintView({ animate = true } = {}) {
  const view = findView(app.route) ?? findView(DEFAULT_VIEW)!;
  const root = $('.view');
  const main = $('main');
  const scroll = main.scrollTop;
  clearCharts();
  animateCharts(animate);
  // Views with portfolio data open under the header's figures; the rest get their title.
  root.replaceChildren(...(view.data ? [] : [el(html`<h1 class="view-title">${t(view.title)}</h1>`)]));
  root.className = `view view-${view.id}`;
  if (view.data && !app.model) {
    if (app.loading) loadingScreen(root);
    else welcome(root);
  } else measure(`paint ${view.id}`, () => view.render(root, context()));
  main.scrollTop = scroll;
}

function paint({ animate = true } = {}) {
  for (const a of document.querySelectorAll<HTMLElement>('[data-route]')) {
    if (a.dataset.route === app.route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.querySelector('.app')?.classList.toggle('no-data', !app.model);
  paintPreferenceLabels();
  paintBand();
  paintHeader();
  paintWarnings();
  paintView({ animate });
}

function parseRoute(hash: string) {
  const [route = '', sub] = hash.replace(/^#/, '').split('/');
  app.route = findView(route) ? route : DEFAULT_VIEW;
  app.sub = sub ?? null;
}

function go(hash: string) {
  parseRoute(hash);
  paint();
  $('main').scrollTop = 0;
}

/** In development, how long each step takes (DevTools Performance panel and console). */
function measure<T>(name: string, f: () => T): T {
  if (!import.meta.env.DEV) return f();
  const t0 = performance.now();
  const r = f();
  performance.measure(`${APP.id}:${name}`, { start: t0 });
  console.debug(`[${APP.id}] ${name}: ${(performance.now() - t0).toFixed(1)} ms`);
  return r;
}

/* ---------- first time and loading ---------- */

function welcome(root: HTMLElement) {
  root.append(
    el(html`
      <section class="welcome">
        <img class="welcome-icon" src="${ICON}" alt="">
        <h1>${t('welcome.title')}</h1>
        <p class="lede">${t('welcome.lede')}</p>
        <ol class="steps">
          <li><div><b>${t('welcome.step1.title')}</b> ${t('welcome.step1.before')} <button class="link" data-action="inversis.open">${t('welcome.step1.link')}</button>${t('welcome.step1.after')}</div></li>
          <li><div><b>${t('welcome.step2.title')}</b> ${t('welcome.step2.text')}</div></li>
        </ol>
        <div class="buttons">
          <button class="btn primary large" data-action="statements.import">${t('import.title')}</button>
          <button class="btn large" data-action="demo.enter">${t('welcome.demo')}</button>
        </div>
      </section>`),
  );
}

function loadingScreen(root: HTMLElement, text = t('prices.loading')) {
  root.replaceChildren(el(html`<div class="loading"><div class="spinner"></div><p>${text}</p></div>`));
}

/* ---------- data and prices ---------- */

function modelFrom(r: LoadedPrices): Model {
  return measure('compute', () => computeModel(r));
}

/** Loads prices (stored ones first, so it paints at once) and computes the model. */
async function loadAndCompute({ force = false }: { force?: boolean } = {}): Promise<void> {
  if (!store.movements.value.movements.length) {
    app.model = null;
    app.lastPrices = null;
    paint();
    return;
  }
  // A load already running (e.g. importing during startup) repeats when done, with the new data.
  if (app.loading) {
    app.pending = { force: force || !!app.pending?.force };
    return;
  }
  app.loading = true;
  document.querySelector('[data-action="prices.refresh"]')?.classList.add('spinning');
  try {
    // 1. At once, with the stored prices (if every fund has them).
    let quick: LoadedPrices | null = null;
    if (!force) {
      quick = await loadPrices({ cacheOnly: true });
      if (quick.complete) {
        app.lastPrices = quick;
        app.model = modelFrom(quick);
        app.refreshing = true;
        paint();
      } else quick = null;
    }
    // 2. What is new on Yahoo, in the background when something is already on screen.
    if (!app.model) paint();
    const r = await loadPrices({
      force,
      onProgress: (n, total) => {
        const p = document.querySelector('.loading p');
        if (p && !app.model) p.textContent = t('prices.progress', { done: n, total });
      },
    });
    app.lastPrices = r;
    // Nothing new from the network: what is painted is good.
    if (!(quick && r.requests === 0)) app.model = modelFrom(r);
    if (force) toast(r.offline ? t('prices.offlineKept') : t('prices.updated'), r.offline ? 'error' : 'ok');
  } catch (e) {
    platform.log('error', `prices: ${String(e)}`);
    toast(t('prices.failed', { error: errorText(e) }), 'error');
  } finally {
    app.loading = false;
    app.refreshing = false;
    document.querySelector('[data-action="prices.refresh"]')?.classList.remove('spinning');
  }
  paint({ animate: false });
  if (app.pending) {
    const p = app.pending;
    app.pending = null;
    await loadAndCompute(p);
  }
}

function recompute() {
  if (app.lastPrices) app.model = modelFrom(app.lastPrices);
  paint({ animate: false });
}

async function reloadBenchmark() {
  if (!app.lastPrices) return;
  app.lastPrices.bench = await loadBenchmark(app.lastPrices.prices);
  if (!app.lastPrices.bench && store.config.value.benchmark.ticker) toast(t('prices.noBenchmark'), 'error');
  recompute();
}

/** Forgets everything computed (the data changed wholesale). */
function forgetModel() {
  app.model = null;
  app.lastPrices = null;
  app.state = {};
  app.rates.clear();
}

async function enterDemo() {
  store.enterDemo(demoPortfolio());
  forgetModel();
  applyPreferences();
  await loadAndCompute();
}

async function leaveDemo() {
  await store.leaveDemo();
  forgetModel();
  applyPreferences();
}

function statementErrorText(e: unknown): string {
  if (e instanceof StatementError) {
    if (e.code === 'missingColumns') return t('import.missingColumns', { columns: e.columns.join(', ') });
    return t(e.code === 'noTable' ? 'import.noTable' : 'import.noIsin');
  }
  return t('import.unreadable', { error: errorText(e) });
}

async function importStatementFiles() {
  const files = await platform.pickFiles({
    title: t('import.dialogTitle'),
    filters: [{ name: t('import.filter'), extensions: ['xls', 'xlsx', 'html', 'htm'] }],
    multiple: true,
  });
  if (!files.length) return;
  if (store.demo) await leaveDemo();
  let imported: ReturnType<typeof importStatements>;
  try {
    imported = importStatements(files.map((f) => rowsFromBytes(f.bytes)));
  } catch (e) {
    toast(statementErrorText(e), 'error');
    return;
  }
  if (!imported.movements.length) {
    toast(t('import.nothing'), 'error');
    return;
  }
  const r = addImported(
    { movements: store.movements.value.movements, prices: store.tradePrices.value.prices },
    imported,
  );
  await store.movements.update((d) => {
    d.movements = r.movements;
  });
  await store.tradePrices.update((d) => {
    d.prices = r.prices;
  });
  const summary = r.added
    ? t('import.added', {
        added: t('count.newOperations', { count: r.added }),
        total: t('count.operations', { count: r.movements.length }),
      })
    : t('import.nothingNew');
  // One toast: a second one would replace the first.
  if (imported.skipped) toast(`${summary} ${t('import.skipped', { count: imported.skipped })}`, 'error');
  else toast(summary);
  if (app.route === 'settings') location.hash = `#${DEFAULT_VIEW}`;
  await loadAndCompute();
}

/* ---------- built-in commands ---------- */

const backupFilter = () => ({ name: t('backup.fileDescription', { app: APP.name }), extensions: ['json'] });

async function exportBackup() {
  const fileName = t('backup.fileName', { date: new Date().toISOString().slice(0, 10) });
  if (await platform.saveAs({ fileName, contents: store.backup(), filter: backupFilter() }))
    toast(t('backup.saved'));
}

async function restoreBackup() {
  const text = await platform.openText(backupFilter());
  if (!text) return;
  const ok = await platform.confirm(t('backup.restoreConfirm'), {
    title: t('backup.restoreTitle'),
    okLabel: t('backup.restoreAction'),
    cancelLabel: t('dialog.cancel'),
    danger: true,
  });
  if (!ok) return;
  try {
    await store.restore(text);
  } catch (e) {
    if (e instanceof InvalidBackupError) toast(t('backup.invalid', { app: APP.name }), 'error');
    else if (e instanceof NewerVersionError) toast(t('backup.newer', { app: APP.name }), 'error');
    else throw e;
    return;
  }
  forgetModel();
  await afterDataChange();
  toast(t('backup.restored'));
  await loadAndCompute();
}

async function resetAll() {
  const ok = await platform.confirm(t('reset.confirm'), {
    title: t('reset.title'),
    okLabel: t('reset.action'),
    cancelLabel: t('dialog.cancel'),
    danger: true,
  });
  if (!ok) return;
  await platform.clearAll();
  store.reset();
  forgetModel();
  await afterDataChange();
  toast(t('reset.done'));
  location.hash = DEFAULT_VIEW;
}

/** After the config may have changed wholesale (restore, reset). */
async function afterDataChange() {
  applyPreferences();
  shell();
  await buildMenu();
  await applyGlobalShortcut();
  paint();
}

async function checkUpdate(manual = false) {
  const u = await platform.checkUpdate();
  app.update = u;
  paintBand();
  if (manual) toast(u ? t('update.found', { version: u.version }) : t('update.none'));
}

async function installUpdate() {
  const u = app.update;
  if (!u) return;
  toast(t('update.downloading'));
  try {
    await u.install((p) => {
      if (p !== null) toast(t('update.progress', { percent: Math.round(p * 100) }));
    });
  } catch (e) {
    toast(t('update.failed', { error: errorText(e) }), 'error');
  }
}

function registerBuiltInCommands() {
  const prefs = () => store.config.value.preferences;
  registerCommand({
    id: 'private.toggle',
    keys: PRIVATE_KEYS,
    run: () => setPreference('private', !prefs().private),
  });
  registerCommand({
    id: 'theme.toggle',
    run: () => setPreference('theme', THEMES[(THEMES.indexOf(prefs().theme) + 1) % THEMES.length]!),
  });
  registerCommand({ id: 'statements.import', keys: 'mod+o', run: importStatementFiles });
  registerCommand({
    id: 'prices.refresh',
    run: () => {
      app.rates.clear();
      return loadAndCompute({ force: true });
    },
  });
  registerCommand({ id: 'demo.enter', run: enterDemo });
  registerCommand({
    id: 'demo.leave',
    run: async () => {
      await leaveDemo();
      go(`#${DEFAULT_VIEW}`);
    },
  });
  registerCommand({ id: 'inversis.open', run: () => platform.openUrl(INVERSIS_URL) });
  registerCommand({ id: 'settings.open', keys: 'mod+,', run: () => go('#settings') });
  registerCommand({ id: 'backup.export', keys: 'mod+s', run: exportBackup });
  registerCommand({ id: 'report.annual', run: () => saveAnnualReport(app.model, yearOf(today())) });
  registerCommand({ id: 'backup.restore', run: restoreBackup });
  registerCommand({ id: 'data.reset', run: resetAll });
  registerCommand({ id: 'folder.data', run: () => platform.openDataFolder() });
  registerCommand({ id: 'folder.logs', run: () => platform.openLogFolder() });
  registerCommand({ id: 'updates.check', run: () => checkUpdate(true) });
  registerCommand({ id: 'updates.install', run: installUpdate });
  registerCommand({ id: 'help.repo', run: () => platform.openUrl(`https://github.com/${APP.repo}`) });
  registerCommand({
    id: 'help.report',
    run: () => platform.openUrl(`https://github.com/${APP.repo}/issues/new`),
  });
  registerCommand({ id: 'app.reload', run: () => platform.reload() });
  registerCommand({ id: 'about', run: () => go('#settings/about') });
}

/* ---------- native menu ---------- */

async function buildMenu() {
  const item = (id: string, text: string, keys?: string) => ({
    id,
    text,
    accelerator: keys ? accelerator(keys) : undefined,
    action: () => void runCommand(id),
  });
  try {
    await platform.setMenu([
      // On macOS the first submenu is the application menu.
      {
        text: APP.name,
        items: [
          item('about', t('menu.about', { app: APP.name })),
          { separator: true },
          { predefined: 'Quit' },
        ],
      },
      {
        text: t('menu.file'),
        items: [
          item('inversis.open', t('menu.inversis')),
          item('statements.import', t('menu.import'), 'mod+o'),
          item('prices.refresh', t('menu.refresh')),
          { separator: true },
          item('report.annual', t('menu.annualReport')),
          item('backup.export', t('menu.backupExport'), 'mod+s'),
          item('backup.restore', t('menu.backupRestore')),
          { separator: true },
          item('settings.open', t('menu.settings'), 'mod+,'),
        ],
      },
      {
        text: t('menu.edit'),
        items: [
          { predefined: 'Undo' },
          { predefined: 'Redo' },
          { separator: true },
          { predefined: 'Cut' },
          { predefined: 'Copy' },
          { predefined: 'Paste' },
          { predefined: 'SelectAll' },
        ],
      },
      {
        text: t('menu.view'),
        items: [
          item('private.toggle', t('menu.togglePrivate'), PRIVATE_KEYS),
          item('theme.toggle', t('menu.toggleTheme')),
          { separator: true },
          item('app.reload', t('menu.reload')),
          { predefined: 'Fullscreen' },
        ],
      },
      {
        text: t('menu.help'),
        items: [
          item('folder.data', t('menu.dataFolder')),
          item('folder.logs', t('menu.logFolder')),
          item('updates.check', t('menu.checkUpdates')),
        ],
      },
    ]);
  } catch (e) {
    platform.log('warn', `menu: ${String(e)}`);
  }
}

/* ---------- events ---------- */

function events() {
  window.addEventListener('hashchange', () => go(location.hash));
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-action]');
    if (b?.dataset.action) void runCommand(b.dataset.action);
  });
  installShortcuts();
  installSegmentedKeys();
  // With the system theme, charts read the new colours when the OS switches light/dark.
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (store.config.value.preferences.theme === 'system') paint({ animate: false });
  });
  // Open for hours: back on a new day, new prices.
  let day = today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && today() !== day) {
      day = today();
      void loadAndCompute();
    }
  });
}

/* ---------- start ---------- */

export async function start(): Promise<void> {
  installCrashHandler();
  registerBuiltInCommands();
  let loadError: unknown = null;
  try {
    await store.load();
  } catch (e) {
    loadError = e;
  }
  applyPreferences();
  shell();
  events();
  parseRoute(location.hash);
  paint();
  // After shell(): it replaces the body, which would remove a toast shown earlier.
  if (loadError) toast(t('error.loadData', { error: errorText(loadError) }), 'error');
  await buildMenu();
  await applyGlobalShortcut();
  if (platform.isApp && !platform.mobile && store.config.value.preferences.updates)
    setTimeout(() => void checkUpdate(), 4000);
  await loadAndCompute();
}

// Debug handle for the DevTools console in development.
if (import.meta.env.DEV) Object.assign(window, { __app: { app, store, platform, runCommand } });
