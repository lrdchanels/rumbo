# Rumbo

Tu cartera de fondos, clara: rentabilidad, plan de aportación y fiscalidad. Compatible con los extractos de MyInvestor.

## Install

Download the installer for your system from [Releases](https://github.com/lrdchanels/rumbo/releases/latest): `.exe`/`.msi` on Windows,
`.dmg` on macOS (universal), `.AppImage`/`.deb`/`.rpm` on Linux. The app updates itself.

## Develop

```sh
npm install
npm run tauri dev   # the app
npm run dev         # UI only, in a browser (localStorage instead of files)
npm run check       # everything CI runs
```

See [CLAUDE.md](CLAUDE.md) for the architecture and conventions, and [docs/recipes.md](docs/recipes.md)
for step-by-step changes. Built from [tauri-template](https://github.com/lrdchanels/tauri-template).
