import { defineConfig, devices } from '@playwright/test';

// README screenshots (`npm run screenshots`): the sample portfolio, made-up data, in the browser
// build. Kept out of `npm run e2e`; the images go to docs/screenshots.
const PORT = 14_291;

export default defineConfig({
  testDir: 'scripts/screenshots',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}`,
    locale: 'es-ES',
    colorScheme: 'light',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
  },
});
