// FIRE view on the sample portfolio: configure the goal, read the figures, move a fund to bucket 1.

import { expect, test } from '@playwright/test';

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
  await expect(page.getByRole('heading', { name: 'Traspasos para montar los cubos' })).toBeVisible();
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
