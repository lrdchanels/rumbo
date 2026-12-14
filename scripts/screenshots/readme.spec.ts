// Takes the README screenshots from the sample portfolio (made-up data, nothing of the user's):
// npm run screenshots. Each one is a view, without the sample band, cut to what the README shows.

import { expect, type Page, test } from '@playwright/test';

const OUT = 'docs/screenshots';

async function open(page: Page, view: string) {
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: view }).click();
  // Charts animate in.
  await page.waitForTimeout(1200);
}

const shot = (page: Page, name: string, height = 800) =>
  page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: 0, y: 0, width: 1280, height } });

test('README screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  // The band says the data is made up; the README says so in words.
  await page.addStyleTag({ content: '.band { display: none !important; }' });
  await page.waitForTimeout(1200);
  await shot(page, 'resumen');

  await open(page, 'Plan');
  await shot(page, 'plan');

  await open(page, 'Evolución');
  await shot(page, 'evolucion');

  await open(page, 'Fiscal');
  await shot(page, 'fiscal');

  await open(page, 'FIRE');
  await page.getByRole('link', { name: 'Configurar mi objetivo' }).click();
  await page.locator('input[data-key="net"]').fill('1500');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page).toHaveURL(/#fire$/);
  await page.locator('.toast').evaluateAll((ts) => {
    for (const t of ts) t.remove();
  });
  await page.waitForTimeout(1200);
  await shot(page, 'fire');

  await page
    .getByRole('heading', { name: 'Tu plan en la historia' })
    .evaluate((h) => h.closest('section')!.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(1200);
  await shot(page, 'fire-historia');

  await page.goto('/#settings/fire');
  await page.waitForTimeout(600);
  await shot(page, 'ajustes-fire');
});
