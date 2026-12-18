# Design decisions

Short records of why the template is the way it is. Change them deliberately.

## No UI framework

Plain TypeScript + DOM with an escaping `html` template. Desktop apps of this kind have a handful
of screens that repaint on explicit events; a framework adds build complexity, dependency churn and
a second mental model without much payoff. Repainting a view from state is simple to reason about,
easy for AI agents to edit locally, and fast enough (measured in dev with `performance.measure`).
If a screen grows truly interactive (drag and drop editors, big live lists), mount a component
library inside that one view.

## One platform layer with a browser implementation

Everything that touches the system goes through `src/platform/`. Benefits: the UI runs in a plain
browser (`npm run dev`), unit tests and E2E tests need no native build, agents can verify UI
changes with Playwright, and the Tauri surface is in one file.

## File dialogs in Rust

The webview never receives or sends file paths: Rust opens the dialog and returns contents (or
writes what it was given). A compromised or buggy page can only touch files the user picked.

## Whitelisted storage, atomic writes

The frontend stores named JSON documents, not arbitrary files. The names are whitelisted in Rust
and writes go through a temp file + rename, so a crash never leaves half a file.

## Versioned documents with defaults merge

Every document is `{ version, value }`. New fields get their defaults on load (deep merge);
reshapes go through numbered migrations. Backups carry the versions, so restoring an old backup
migrates it and a backup from a newer app is refused instead of corrupting data.

## Commands as the unit of user action

Menus, buttons and shortcuts all run the same registered command, so behaviour is defined once and
the native menu can be rebuilt (e.g. on language change) without touching views.

## Menu built from TypeScript

The native menu is created with `@tauri-apps/api/menu` so it uses the same translations as the UI
and is rebuilt when the language changes.

## Strict tooling as guard rails

`tsc --strict` with `noUncheckedIndexedAccess`, Biome, clippy `-D warnings`, i18n parity enforced
by types, a test that keeps TS and Rust storage keys in sync, and E2E tests in CI on three OSes.
For agents this turns most mistakes into fast, local, explicit failures.

## Updater on GitHub Releases

`tauri-plugin-updater` reads `latest.json` from the latest GitHub release; `release.yml` builds and
signs everything on a version tag and leaves a draft release to review. No server needed.

## Raw bytes for picked files

`pick_files` returns a `tauri::ipc::Response` (an `ArrayBuffer` in the webview) with every file
packed as length-prefixed name + bytes (`pack()` in `files.rs`, `unpackFiles()` in `lib/pack.ts`).
Returning `Vec<u8>` through serde would send a JSON array of numbers: about four times larger and
slow to parse for files of a few megabytes.

## Limits at the Rust boundary

The HTTP allowlist is enforced on every redirect hop, not only on the first URL, and responses
are capped (`MAX_RESPONSE_BYTES`); files picked by the user are capped too (`MAX_FILE_BYTES`).
Storage writes take a lock and `fsync` before the rename, so concurrent saves of one document
never race on its temporary file and a power cut leaves the old or the new version.


## FIRE: a yearly share of the portfolio instead of buckets

Until December 2026 the FIRE tab ran a three-bucket strategy (cash, bonds, equity) with refills, a
drawdown limit, a ceiling rate, a withdrawal cap and a comparison of bucket sizes. Replaying it on
Shiller's record showed that what keeps the money from running out is the withdrawal rate, not the
buckets: a fixed mix rebalanced yearly did about as well, and at 2 % a portfolio of 100 % equity
never ran out in any of the 155 start years, even with the equity haircut.

So the tab now has one rule a person can follow without a spreadsheet: each year, withdraw a share
of what the portfolio is worth (2 % by default). The salary follows the portfolio and the capital
can never run out. The price is twofold, and the view says it plainly:

- More capital: at 2 % the goal is 50 times the gross salary, against about 33 at 3 %.
- A salary that falls in bad periods. For 2,000 € a month (half the capital gain, 60 years, the
  1.5-point haircut) the lowest salary of the worst period (from 1966) is about 840 € a month in
  today's euros, and the salary is below the goal about 7 years per period on average; the
  typical period's lowest is about 1,630 €. Fixed expenses must fit in the worst figure.

A fixed salary indexed to inflation (the classic safe withdrawal rate) was left out on purpose: it
keeps the salary but can run out, and choosing between the two rules was one more decision than the
tab should ask for.

## FIRE: the simulation sells the oldest lots, this year's sale chooses

Hacienda applies FIFO per fund, and a person chooses which fund to redeem. The simulation keeps one
rule, the oldest lots of all the funds: simple, and a little pessimistic, since a smarter choice
only lowers the tax. The "Retirada de este año" block is where the choice is made: what is above
its target leaves first (so the withdrawal also rebalances, without transfers), fixed and tactical
classes give their proportional share, and inside a class the fund with the least gain per euro
goes first. It shows how much that saves against the simulation's rule.
