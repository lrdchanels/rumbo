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


## FIRE defaults, tested on resampled history

The strategy defaults (rate 3 %, ceiling 3 %, 1 + 5 years in buckets 1 and 2, drawdown limit
15 %) were checked in December 2026 against two tests, over 24 scenarios (rate 3–3.75 %, 40 and 60
years, equity haircut 0, 1.5 and 3 points, Spanish tax, half of the capital gain):

- Every start year of Shiller's record (what the app shows). With 155 overlapping periods, a few
  bad decades decide the result, so it is noisy: drawdown limits from 0 to 15 % swap places from
  one size to the next.
- A stationary block bootstrap of the same record (mean block 10 years, 800 paths per scenario,
  the same paths for every setting).

What held in both: a drawdown limit of 0–15 % is equivalent (failures 6.2–6.7 %), 20 % and more is
worse, and always refilling bucket 2 from bucket 3 is clearly worse (7.8 %). One year of cash is as
good as half a year; two years cost growth. More defensive years run out less and leave less
capital: a preference, so the app compares sizes instead of fixing one. A lower ceiling runs out
less (ceiling = rate: 4.5 %, +0.5: 6.2 %, +1: 8.1 %) at the cost of more frozen years: the default
ceiling is the rate itself, since running out is the outcome to avoid above all. Even so no setting
reaches zero (rate 3 %, 60 years: 1.4–1.8 % of the resampled paths), because the salary never falls
in euros: only a withdrawal capped at a share of the capital left can never run out. So the
default adds that cap (`maxRate`, 4.5 %): the salary is cut in euros in the years it would take
more. With any cap from 3.5 to 8 % no period runs out, in the record or in 48,000 resampled paths;
4.5 % keeps the lowest salaries (1st and 5th percentile) as high as any other cap while cutting
the salary in fewer years (1.3 per period on average) than 3.5–4 %. The fixed mix rebalanced every year runs out slightly less
than the buckets (0.1–1 point) and the buckets leave more median capital and sell equity in
drawdowns about seven times less: that is the baseline row the FIRE view shows.
