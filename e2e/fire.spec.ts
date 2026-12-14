// FIRE view on the sample portfolio: configure the goal, read the figures, move a fund to bucket 1.

import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { HISTORY_URL } from '../src/lib/history';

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

  await page.locator('input[data-key="net"]').fill('1500');
  await page.locator('input[data-key="rate"]').fill('2');
  await page.locator('input[data-key="contribution"]').fill('1500');
  await page.locator('input[data-key="ret"]').fill('10');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();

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
  await page.locator('.fire-settings summary').click();
  await page.locator('[data-seg="bucket:XX0000000015"] [data-value="1"]').click();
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
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
  await page.locator('input[data-key="net"]').fill('1500');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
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
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
  await page.locator('input[data-key="net"]').fill('1500');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText(/Datos de Shiller de 1871 a 2026/)).toBeVisible();
});

test('offers newer historical data even when the goal is out of reach', async ({ page }) => {
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
  await page.locator('input[data-key="net"]').fill('1000000');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Buscar datos nuevos' })).toBeVisible();
});

test('a change of plan measures the pace from today; a change of display does not', async ({ page }) => {
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'FIRE' }).click();
  await page.locator('input[data-key="net"]').fill('1500');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Plan FIRE guardado.', { exact: true })).toBeVisible();

  await expect(page.locator('.toast.visible')).toHaveCount(0, { timeout: 10_000 });
  await page.locator('.fire-settings summary').click();
  await page.locator('input[data-key="horizon"]').fill('50');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.locator('.toast.visible')).toHaveText('Plan FIRE guardado.');

  await page.locator('.fire-settings summary').click();
  await page.locator('input[data-key="contribution"]').fill('2000');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText(/El ritmo se mide desde hoy porque ha cambiado el plan/)).toBeVisible();
});
