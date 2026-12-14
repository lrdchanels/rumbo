// FIRE view on the sample portfolio: configure the goal, read the figures, move a fund to bucket 1.

import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { HISTORY_URL } from '../src/lib/history';

/** Opens the FIRE view of the sample portfolio. */
async function openFire(page: Page) {
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
}

/** Opens the FIRE settings from the FIRE view, fills them and saves. */
async function configure(page: Page, values: Record<string, string>) {
  await page.getByRole('link', { name: /^Configurar/ }).click();
  await expect(page).toHaveURL(/#settings\/fire$/);
  for (const [k, v] of Object.entries(values)) await page.locator(`input[data-key="${k}"]`).fill(v);
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
}

// Each paint of the FIRE view replays every historical period for several bucket sizes (about 1,100
// withdrawal simulations); these tests repaint it often, so a busy machine needs more than 30 s.
test.describe.configure({ timeout: 90_000 });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('configures the FIRE goal and measures it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
  await expect(page.getByRole('heading', { name: 'Objetivo FIRE' })).toBeVisible();
  // The view only shows results: the goal is set in Settings, and the first save comes back here.
  await expect(page.locator('input[data-key="net"]')).toHaveCount(0);
  await configure(page, { net: '1500', rate: '2', contribution: '1500', ret: '10' });
  await expect(page).toHaveURL(/#fire$/);

  await expect(page.getByText('Capital objetivo', { exact: true })).toBeVisible();
  await expect(page.getByText('Sueldo posible hoy')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cuándo llegas' })).toBeVisible();
  await expect(page.getByText(/En euros de entonces el objetivo/)).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Traspasos para montar o recargar los cubos' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu plan en la historia' })).toBeVisible();
  await expect(page.getByText('Periodos en que se agota')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tamaño de los cubos defensivos' })).toBeVisible();
  await expect(page.getByText('Recomendado', { exact: true })).toBeVisible();

  // Every fund starts in bucket 3; moving one to bucket 1 shows it there.
  const cash = page.locator('.t-buckets tbody tr').first();
  await expect(cash.locator('td').nth(1)).toHaveText(/^0\s€$/);
  await page.getByRole('link', { name: 'Configurar', exact: true }).click();
  await page.locator('[data-seg="bucket:XX0000000015"] [data-value="1"]').click();
  await expect(page.locator('[data-seg="bucket:XX0000000015"] [data-value="1"]')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('link', { name: 'Ver resultados' }).click();
  await expect(page.locator('.t-buckets tbody tr').first().locator('td').nth(1)).not.toHaveText(/^0\s€$/);

  // Another withdrawal path repaints the simulation.
  await page.locator('[data-seg="path"] [data-value="median"]').click();
  await expect(page.locator('[data-seg="path"] [data-value="median"]')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  expect(errors).toEqual([]);
});

test('looks for newer historical data and keeps the current one when it is not valid', async ({ page }) => {
  const csv = readFileSync('test/fixtures/shiller.csv', 'utf8');
  let body = csv;
  await page.route(HISTORY_URL, (route) => route.fulfill({ body, contentType: 'text/csv' }));
  await openFire(page);
  await configure(page, { net: '1500' });
  const fetch = page.getByRole('button', { name: 'Buscar datos nuevos' });

  await fetch.click();
  await expect(page.getByText(/Ya tienes los datos más recientes/)).toBeVisible();

  body = csv.split('\n').slice(0, 200).join('\n');
  await fetch.click();
  await expect(page.getByText(/tienen menos años que los actuales/)).toBeVisible();
  await expect(page.getByText(/Datos de Shiller de 1871 a 2025/)).toBeVisible();

  // A year more (dividends of 2026 and January 2027) is taken, and kept after a reload.
  body = `${csv
    .trim()
    .split('\n')
    .map((l) => (l.startsWith('2026-') ? l.replace(/^((?:[^,]*,){7}),/, '$180,') : l))
    .join('\n')}\n2027-01-01,7500,,,339,5.0,7500,80,,`;
  await fetch.click();
  await expect(page.getByText('Datos actualizados: ahora llegan hasta 2026.')).toBeVisible();
  await expect(page.getByText(/Datos de Shiller de 1871 a 2026/)).toBeVisible();
  await page.reload();
  await openFire(page);
  await configure(page, { net: '1500' });
  await expect(page.getByText(/Datos de Shiller de 1871 a 2026/)).toBeVisible();
});

test('offers newer historical data even when the goal is out of reach', async ({ page }) => {
  await openFire(page);
  await configure(page, { net: '1000000' });
  await expect(page.getByRole('button', { name: 'Buscar datos nuevos' })).toBeVisible();
});

test('a change of plan measures the pace from today; a change of display does not', async ({ page }) => {
  await openFire(page);
  await configure(page, { net: '1500' });
  await expect(page.getByText('Plan FIRE guardado.', { exact: true })).toBeVisible();

  // Later saves stay in Settings.
  await expect(page.locator('.toast.visible')).toHaveCount(0, { timeout: 10_000 });
  await configure(page, { horizon: '50' });
  await expect(page.locator('.toast.visible')).toHaveText('Plan FIRE guardado.');
  await expect(page).toHaveURL(/#settings\/fire$/);

  await page.locator('input[data-key="contribution"]').fill('2000');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText(/El ritmo se mide desde hoy porque ha cambiado el plan/)).toBeVisible();
});

test('a bucket assigned in Settings keeps the fields not saved yet, and a bad year of birth is refused', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.goto('/#settings/fire');
  // The withdrawal cap is on by default, so the capital never runs out.
  await expect(page.locator('input[data-key="maxRate"]')).toHaveValue('4.5');
  await page.locator('input[data-key="net"]').fill('2100');
  // Assigning a bucket saves at once and repaints the form: the typed salary must survive.
  await page.locator('[data-seg^="bucket:"] [data-value="1"]').first().click();
  await expect(page.locator('input[data-key="net"]')).toHaveValue('2100');
  await page.locator('input[data-key="birthYear"]').fill('35');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(
    page.getByText('El año de nacimiento debe ser un año entre 1900 y el actual, o 0.'),
  ).toBeVisible();
});
