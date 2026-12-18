# CLAUDE.md

Guidance for AI coding agents (Claude Code, Codex, Cursor…) and humans working in this repository.
`AGENTS.md` points here.

**Rumbo** tracks a fund portfolio from MyInvestor (Inversis) statements: value, returns,
contribution plan, rebalancing and a Spanish tax report. Built from tauri-template; the
calculation layer is a 1:1 port of the original Python app (`cartera.py`), checked against its
output on real data.

A desktop app for Windows, macOS and Linux, and an Android app (sideloaded APK): **Tauri 2** (Rust backend) + **TypeScript** (strict,
no framework) bundled by **Vite**. The UI is plain DOM rendered with a safe `html` tagged template;
state lives in JSON documents in the app data folder; everything the UI needs from the system goes
through one platform layer that also has a browser implementation, so the whole UI runs and is
tested in a normal browser.

## Commands

```sh
npm install
npm run tauri dev        # the app (Vite on :1420 + Rust rebuild on change)
npm run dev              # UI only, in a browser: localStorage instead of files, no native APIs
npm run check            # EVERYTHING CI runs; must pass before you finish a task
npm run check:js         # typecheck + biome + i18n + build + vitest + playwright
npm run check:rs         # rustfmt --check + clippy -D warnings + cargo test
npm run format           # biome --write (format + organise imports + safe fixes)
npm test                 # unit tests; one: npx vitest run -t "backup"
npm run e2e              # E2E in Chromium on :14290; debug: npx playwright test --ui
npm run test:rs          # Rust tests; one: cargo test --manifest-path src-tauri/Cargo.toml <name>
node scripts/history.mjs data.csv > src/lib/history-data.ts  # bundled FIRE history: docs/recipes.md
npm run release -- 0.2.0 # release PR with auto-merge; once merged: npm run release -- 0.2.0 --tag
npx tauri android dev    # Android on a phone/emulator (needs ANDROID_HOME, NDK_HOME, JDK 17+)
npx tauri android build --debug --apk --target aarch64   # debug APK
```

First `npm run e2e` on a machine: `npx playwright install chromium`.

## Architecture

```
src/
  main.ts            entry: font, CSS, start()
  app.ts             shell: sidebar, hash router, header figures, warnings, bands (update, sample
                     portfolio), import, price loading, preferences, native menu, commands
  model.ts           computeModel(): everything the views paint; loadPrices(); demoPortfolio()
  report.ts          the PDF summary of a year: lib/annual → ui/annual-pdf (jsPDF, lazy) → saveAs
  app.config.ts      app identity (id, name, repo)
  commands.ts        command registry: id → run(), optional keyboard shortcut
  platform/          THE ONLY DOOR TO THE SYSTEM
    types.ts         Platform interface + STORE_KEYS
    native.ts        Tauri: invoke() + plugins (the only file importing @tauri-apps/*)
    browser.ts       localStorage, <input type=file>, downloads, confirm()
    index.ts         export const platform = isTauri ? native : browser
  store/
    doc.ts           Doc<T>: persisted JSON with defaults, versioned migrations, merge of new fields
    index.ts         config, movements, tradePrices, priceCache; backup() / restore(); demo mode
    legacy.ts        Rumbo 0.2 files (no envelope, Spanish fields) → version 2 of each document
  i18n/              t(key, vars); es.ts is the source of keys, en.ts must match (type-checked)
  ui/
    html.ts          html`` (escapes), raw(), el(), $()
    format.ts        number/money/percent/date with Intl + privacy mode
    components.ts    icons, section, chip, field, fieldGroup, toggle, segmented, emptyState
    table.ts         sortable table + CSV export
    charts.ts        ECharts (tree-shaken, SVG, theme colours from CSS vars)
    annual-pdf.ts    one A4 page with jsPDF; colours from the --paper-* tokens (light in any theme)
    toast.ts         status messages
    crash.ts         global error screen
  lib/               pure, no DOM: dates (integer day numbers), csv, errors, pack (binary IPC) and
                     the calculations: movements, fifo, series, irr, plan, tax, import, prices,
                     profiles (TER and sectors from Yahoo, cached a month), annual (a year's figures),
                     fire (FIRE goal and its yearly withdrawal), history (Shiller CSV → yearly US returns,
                     and the checks a download must pass), history-data (the bundled record,
                     generated), synthetic (made-up quotes for the sample portfolio and the browser)
  views/             summary, plan, fire, evolution, funds, movements, tax, settings (fire-settings:
                     Settings › FIRE; the FIRE view only shows results)
  styles/            tokens.css (palette, light/dark), base.css (shell), components.css, rumbo.css
src-tauri/src/
  main.rs            desktop entry: calls rumbo_lib::run()
  lib.rs             run(): plugins (desktop-only ones under #[cfg(desktop)]) + generate_handler!
                     (every command listed here); mobile_entry_point for Android
  storage.rs         JSON documents in app_data_dir, whitelist ALLOWED, atomic + serialised writes
  files.rs           dialogs opened in Rust: pick_files (raw bytes), open_text, save_as, save_bytes (small
                     binary files: the PDF summary); MAX_FILE_BYTES;
                     reads/writes through tauri-plugin-fs so Android content:// URIs work
src-tauri/capabilities/  default.json (every platform) + desktop.json (platforms: desktop only)
src-tauri/gen/android/   Android Studio project from `tauri android init` (committed); release
                     signing from keystore.properties (never committed, see docs/release.md)
  yahoo.rs           yahoo_history / yahoo_search / yahoo_profile (TER, sectors): browser UA,
                     cookie + crumb retry on 401/403/429,
                     ALLOWED_HOSTS (HTTPS only, redirects too), MAX_RESPONSE_BYTES
  history.rs         history_csv: GET of one fixed URL (Shiller CSV), no redirects, size cap
  error.rs           AppError → { kind, message } for the frontend
test/                vitest + happy-dom (lib, ui, i18n, store, storage-key sync)
e2e/                 Playwright against the browser build
scripts/             release.mjs, check-i18n.mjs
```

**Data flow.** `start()` loads every `Doc` → applies preferences → paints the shell → paints the
current view. A view is `render(root, ctx)`: it reads `store.*.value`, writes markup into `root` and
attaches listeners. After a change it calls `store.x.update(fn)` (saves) and `ctx.rerender()`.
Per-view UI state that must survive repaints goes in `ctx.state`. There is no virtual DOM and no
reactivity: repainting a view is cheap and explicit.

**Routing.** `#<view>` or `#<view>/<sub>` (e.g. `#settings/data`). Unknown routes fall back to the
first `main` view. Links are plain `<a href="#…">`.

**Commands.** Actions reachable from several places (buttons, native menu, shortcuts) are
registered once in `commands.ts` style: `registerCommand({ id, run, keys })`. A button runs one
with `data-action="<id>"` (delegated in app.ts); the menu references the id.

**Platform.** Native in Tauri, browser otherwise. File dialogs open in Rust so the webview never
handles paths. Storage keys are whitelisted on both sides (`STORE_KEYS` in TS, `ALLOWED` in Rust;
a unit test checks they match).

## Rules (do not break these)

1. **System access only through `platform`.** Never import `@tauri-apps/*` or call `invoke`
   outside `src/platform/native.ts`. A new capability = method in `types.ts` + `native.ts` +
   `browser.ts` (+ a Rust command or plugin permission).
2. **All UI text through `t()`.** Add the key to `src/i18n/es.ts` and `en.ts` (the type checker
   fails if a locale is missing a key; `npm run i18n` fails on unused keys). Copy is plain sentences,
   sentence case, no all-caps. Spanish is the default language.
3. **All markup through `html```.** It escapes interpolations. `raw()`only for constants you wrote
   (icons). For boolean attribute values use`String(bool)` (`false` renders nothing).
4. **Money through `money()` / `money0()` / `moneySigned()` / `moneyCompact()`** so privacy mode
   hides it. Percentages, dates and counts use `percent()`, `date()`, `number()`.
5. **Calendar dates are integer day numbers** (`lib/dates.ts`), stored as ISO strings only in CSV.
6. **Persisted shape changes need a migration**: bump `version` in the `Doc` and add
   `migrations[oldVersion]`. Adding a field with a default needs nothing.
7. **Every Rust command** returns `error::Result<T>`, is listed in `generate_handler!` in `lib.rs`,
   and is covered by a `#[cfg(test)]` test for its pure logic.
8. **Plugin APIs called from TS need a permission** in `src-tauri/capabilities/default.json`.
   Own commands do not.
   A permission for a desktop-only plugin goes in `capabilities/desktop.json`, and the plugin is
   registered under `#[cfg(desktop)]` with its crate in the desktop-only dependencies; the UI
   skips it when `platform.mobile`.
   Keep scopes narrow (e.g. `opener:allow-open-url` only lists the domains the app opens) and
   never add a host to `ALLOWED_HOSTS` or a key to `ALLOWED` "just in case".
9. Keep `npm run check` green. Don't disable lint rules or add `// @ts-ignore` to get there.
10. Colours only from CSS variables in `styles/tokens.css`; charts read them via `colors()`.

## Domain (read before touching calculations)

- Dates are integer day numbers. A daily calendar is `{d0, n}`; every daily series is a
  `Float64Array` aligned to it; prices are `{d0, n, cols: Map<isin, Float64Array>}` in EUR.
- Movements: `{day, isin, name, units, amount, transfer}`, buys +, sells −. `normalise` is the
  schema gate. FIFO matches same-day buys before sells (`fifoOrder`).
- What the user contributes uses `contributionSeries` (no transfers); TWR and IRR use all flows.
  The benchmark replays only real contributions.
- Invariant (tested): unrealised + realised == value − net contributed. When changing
  calculations keep `test/calc.test.ts`, `tax.test.ts` and `prices.test.ts` passing: their
  expected numbers come from the Python version.
- Tax (`lib/tax.ts`): Spanish IRPF, FIFO per ISIN; transfers carry cost and date (Inversis records
  one incoming leg per source lot, paired in `pairTransfers`); anti-abuse rule 2 months (listed)
  or 1 year (funds). Orientative only.
- FIRE (`lib/fire.ts`, `config.fire`): one rule, a yearly share of what the portfolio is worth.
  Each year `rate` (default 2 %) of the capital at its start leaves, gross; the salary is what is
  left after tax, so it rises and falls with the portfolio and the capital can never run out. The
  goal is the first month in which `rate` × capital pays the net salary. The whole FIRE capital is
  one pot: funds in `excluded` stay out (an emergency fund); the plan view does not depend on FIRE.
  Taxes use the FIFO lots of `taxReport().open` (cost inherited through transfers), the configurable
  savings scale, the personal allowance (taxed at zero with no other income, raised at 65 and 75
  when the year of birth is known) and an optional wealth tax, which pays 20 % of its quota (joint
  limit, art. 31 LIP). Accumulation is monthly and nominal at `ret`, shown in today's euros. The
  withdrawal phase is yearly over a path of real returns, all in equity: the configured return or
  every period of the record (Shiller's US data since 1871, read as a circle past its last year so
  no period is padded with a flat mean; equity cut by a configurable haircut): the bundled
  `lib/history-data.ts`, or a newer one downloaded from the FIRE view (store key `historia`) that
  passes `checkHistory`. Tax limits are fixed in euros, so `atGoal` deflates them to the goal.
  Periods are ranked by their lowest real salary (worst and median; ties by the lower end capital),
  and the view says that fixed expenses must fit in the worst one; with `fixed` set, `goalForFloor`
  finds the goal whose worst period still pays them. The simulation takes the oldest lots of all the
  funds; this year's sale (`yearlySale`) chooses, since FIFO runs per fund: `splitWithdrawal`
  (lib/plan) sells what is above its target first, fixed and tactical classes give their share, and
  inside a class the fund with least gain goes first. `test/fire.test.ts` checks the engine against
  the closed form (no tax: each salary is `rate` of a capital that loses `rate` and earns the year's
  return).
- Statements (`lib/import.ts`): the Inversis .xls is an HTML table in ISO-8859-1; repeated header
  names are numbered like pandas; `combine` is a multiset merge, never a plain dedupe.
- Prices (`lib/prices.ts`): configured ticker → ISIN as ticker → Yahoo search → your trade prices
  → average cost; FX to EUR with `<CUR>EUR=X`; an open fund with no data for 30 days is a dead
  line. The cache is saved only when it changes (`store.saveCache`).
- `lib/` returns codes, not copy (`PlanError`, `TaxWarning`, `StatementError`): views translate.
- Storage keys keep 0.2's file names (`movimientos`, `precios_operaciones`, `cache_precios`) so
  existing data loads in place; never rename them without a migration path. Bundle identifier
  `app.rumbo.cartera` and the updater key must never change (installed apps would lose their
  data or stop updating).
- Never hardcode personal portfolio data (ISINs, targets): everything personal lives in the
  user's config. Rumbo must not use MyInvestor branding beyond "compatible con los extractos de
  MyInvestor".
- Privacy mode hides money and units (`money*`, `units`); per-unit prices (`price`), percentages
  and dates stay visible.

## Recipes

Step-by-step guides in [docs/recipes.md](docs/recipes.md): add a view, a command, a Rust command,
a stored document, a setting, a plugin, a chart, a locale. Design decisions in
[docs/decisions.md](docs/decisions.md); releases and signing in [docs/release.md](docs/release.md).
Claude Code skills in `.claude/skills/` automate the common ones.
Security model and how to report a vulnerability: [SECURITY.md](SECURITY.md). CI also runs
`npm audit` and `cargo audit` (`.github/workflows/audit.yml`); workflow actions are pinned to
commit SHAs (Dependabot bumps them).

## Verifying UI changes

`npm run dev` and open http://localhost:1420 — or write/extend a Playwright test in `e2e/` and run
`npm run e2e`. In DevTools, `window.__app` exposes `{ app, store, platform, runCommand }` in dev.
Native-only behaviour (menu, dialogs, notifications, global shortcut, updater) needs
`npm run tauri dev`.

## Conventions

- Code, comments, commits and docs in English; UI copy through i18n (Spanish default).
- Small modules with a header comment saying what they are for. Prefer pure functions in `lib/`
  with unit tests; keep DOM code in `ui/` and `views/`.
- Biome formats (2 spaces, single quotes, 110 columns); rustfmt for Rust.
- Version lives in `package.json` (read by tauri.conf.json) and `src-tauri/Cargo.toml`: use
  `npm run release`.
