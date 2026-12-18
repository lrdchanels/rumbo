// End-to-end tests in a plain browser (the platform falls back to localStorage and made-up quotes,
// see src/platform/browser.ts). Run `npm run e2e`; `npx playwright test --ui` to debug.

import { expect, type Page, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

/** A statement as Inversis exports it: HTML in ISO-8859-1, header on two rows. */
const STATEMENT = `<html><body><table border="1">
  <tr><th colspan="2">Fechas</th><th rowspan="2">Operación</th><th rowspan="2">Mercado</th><th rowspan="2">Operación</th>
    <th rowspan="2">ISIN</th><th rowspan="2">Valor</th><th rowspan="2">Títulos/NOMINAL</th><th rowspan="2">Divisa</th>
    <th rowspan="2">Precio Neto</th><th rowspan="2">Importe neto</th></tr>
  <tr><th>Operación</th><th>Liquidación</th></tr>
  <tr><td>02/01/2025</td><td>03/01/2025</td><td>1</td><td>FONDOS</td><td>SUSCRIPCION</td>
    <td>IE00B03HD191</td><td>VANGUARD GLOBAL STOCK INDEX</td><td x:num="10">10</td><td>EUR</td><td x:num="40">40</td><td x:num="400">400</td></tr>
  <tr><td>03/02/2025</td><td>04/02/2025</td><td>2</td><td>FONDOS</td><td>SUSCRIPCION</td>
    <td>IE00B03HD191</td><td>VANGUARD GLOBAL STOCK INDEX</td><td x:num="5">5</td><td>EUR</td><td x:num="42">42</td><td x:num="210">210</td></tr>
</table></body></html>`;

async function importStatement(page: Page) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importar extracto' }).first().click();
  await (await chooser).setFiles({
    name: 'extracto.xls',
    mimeType: 'application/vnd.ms-excel',
    buffer: Buffer.from(STATEMENT, 'latin1'),
  });
}

test('without data it opens on the welcome screen in Spanish', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Tu cartera de fondos, clara' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver una cartera de ejemplo' })).toBeVisible();
});

test('the sidebar opens the Inversis website in a new tab', async ({ page, context }) => {
  const requested = new Promise<string>((resolve) =>
    context.route('https://www.inversis.com/**', (route) => {
      resolve(route.request().url());
      return route.abort();
    }),
  );
  await page.getByRole('button', { name: 'Web de Inversis', exact: true }).click();
  expect(await requested).toBe('https://www.inversis.com/index.html?cobranding=cbmyinvestor');
});

test('the sample portfolio paints every view without errors and is never saved', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  await expect(page.getByText('Estás viendo una cartera de ejemplo')).toBeVisible();
  await expect(page.getByText('las cotizaciones son inventadas')).toHaveCount(0);

  const views = [
    ['Resumen', 'Tu cartera'],
    ['Plan', 'Qué comprar este mes'],
    ['Evolución', 'Tu cartera en el tiempo'],
    ['Fondos', 'Posiciones abiertas'],
    ['Movimientos', 'Aportación neta por mes'],
    ['Fiscal', /Ganancias y pérdidas de \d{4}/],
  ] as const;
  const nav = page.getByRole('navigation', { name: 'Secciones' });
  for (const [link, heading] of views) {
    await nav.getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
    await expect(page.locator('.view .chart svg, .view table').first()).toBeVisible();
  }
  // What the views add from Yahoo's fund profiles (made up here) and this year's savings.
  await nav.getByRole('link', { name: 'Resumen' }).click();
  await expect(page.getByRole('heading', { name: 'En qué sectores está tu dinero' })).toBeVisible();
  await nav.getByRole('link', { name: 'Fondos' }).click();
  await expect(page.getByText(/Gastos de los fondos \(TER medio\)/)).toBeVisible();
  await nav.getByRole('link', { name: 'Movimientos' }).click();
  await expect(page.getByRole('heading', { name: /Tu ahorro en \d{4}/ })).toBeVisible();

  // Private mode hides money in the header.
  await page.getByRole('button', { name: 'Ocultar importes' }).click();
  await expect(page.locator('.head-value .value')).toContainText('••••');

  for (const route of ['#settings/plan', '#settings/funds', '#settings/orders', '#settings/data', '#nope']) {
    await page.goto(`/${route}`);
    await page.waitForLoadState('networkidle');
  }
  expect(errors).toEqual([]);
  await expect(page.locator('.crash')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('rumbo:movimientos'))).toBeNull();
});

test('imports a statement, adds only what is new and keeps it after a reload', async ({ page }) => {
  await importStatement(page);
  await expect(page.getByText('2 operaciones nuevas guardadas; 2 operaciones en total.')).toBeVisible();
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  // In the browser the quotes are made up: a real portfolio must say so.
  await expect(page.getByText('las cotizaciones son inventadas')).toBeVisible();
  // …and nothing is made up about its funds: no TER and no sectors without Yahoo.
  await expect(page.getByRole('heading', { name: 'En qué sectores está tu dinero' })).toHaveCount(0);

  await importStatement(page);
  await expect(page.getByText('El extracto no trae nada nuevo')).toBeVisible();

  await page.reload();
  await page
    .getByRole('navigation', { name: 'Secciones' })
    .getByRole('link', { name: 'Movimientos' })
    .click();
  await expect(page.getByRole('row', { name: /Vanguard Global Stock Index/ })).toHaveCount(2);
});

test('loads the files Rumbo 0.2 left behind', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem(
      'rumbo:config',
      JSON.stringify({
        version: 1,
        plan: [
          {
            grupo: 'Indexado',
            clase: 'Global',
            tipo: 'plan',
            activo: 'fondo',
            objetivo: 100,
            isins: ['IE00B03HD191'],
            divisa: null,
          },
        ],
        fondos: { IE00B03HD191: { ticker: 'X.F', nombre: 'Mi fondo global' } },
        ordenes: {},
        benchmark: { ticker: 'X.F', nombre: 'Mi fondo global' },
        preferencias: { tema: 'oscuro', privado: false, actualizaciones: true },
      }),
    );
    localStorage.setItem(
      'rumbo:movimientos',
      JSON.stringify([
        {
          fecha: '2025-01-02',
          isin: 'IE00B03HD191',
          nombre: 'VANGUARD',
          participaciones: 10,
          importe: 400,
          traspaso: false,
        },
      ]),
    );
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByText('Plan en banda')).toBeVisible();
  // One old operation is not someone who contributes every month: no reminder to import.
  await expect(page.getByText(/La última operación importada es del/)).toHaveCount(0);
  await page.goto('/#funds');
  await expect(page.locator('.sheet-head select')).toContainText('Mi fondo global');
});

test('settings: theme and language apply to the whole app', async ({ page }) => {
  await page.goto('/#settings/general');
  await page.getByRole('radio', { name: 'Tema oscuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.getByLabel('Idioma').selectOption('en');
  await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
});

test('the plan editor saves a valid plan', async ({ page }) => {
  await importStatement(page);
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  await page.goto('/#settings/plan');
  await page.getByRole('button', { name: 'Crear a partir de mi cartera actual' }).click();
  await expect(page.getByText('Las clases del plan suman 100,0 %')).toBeVisible();
  await page.getByRole('button', { name: 'Guardar plan' }).click();
  await expect(page.getByText('Plan guardado.')).toBeVisible();
  await page.goto('/#plan');
  await expect(page.getByRole('heading', { name: 'Qué comprar este mes' })).toBeVisible();
  // Weight against target: one row per class with its target and status.
  await expect(page.getByRole('heading', { name: 'Cómo vas frente al plan' })).toBeVisible();
  const first = page.locator('.w-row').first();
  await expect(first.locator('.w-of')).toContainText(/^de /);
  await expect(first.locator('.w-status')).toHaveText(/En banda|Faltan|Sobran/);
  await expect(page.getByText(/Una clase está fuera de banda si/)).toBeVisible();
});

test('backup downloads a JSON file with the operations', async ({ page }) => {
  await importStatement(page);
  await expect(page.getByText('Valor de tu cartera')).toBeVisible();
  await page.goto('/#settings/data');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Guardar copia' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^rumbo-copia-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await (await file.createReadStream()).toArray();
  const backup = JSON.parse(Buffer.concat(text).toString('utf8'));
  expect(backup.docs.movimientos.value.movements).toHaveLength(2);
  expect(backup.docs.cache_precios).toBeUndefined();
});

test('the summary of the year downloads as a PDF', async ({ page }) => {
  await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
  await page.goto('/#evolution');
  const years = page.getByLabel('Año del resumen');
  await expect(years).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Resumen del año (PDF)' }).click();
  const file = await download;
  const year = await years.inputValue();
  expect(file.suggestedFilename()).toBe(`Rumbo-resumen-${year}.pdf`);
  const bytes = Buffer.concat(await (await file.createReadStream()).toArray());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expect(page.getByText('Resumen guardado.')).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('every view fits the width and the sections are in a bottom bar', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
    await expect(page.getByText('Valor de tu cartera')).toBeVisible();

    const nav = page.getByRole('navigation', { name: 'Secciones' });
    const bar = await page.locator('.sidebar').boundingBox();
    expect(bar!.y + bar!.height).toBeCloseTo(844, 0);
    expect(bar!.width).toBe(390);

    // Nothing makes the page scroll sideways or sticks out past the right edge.
    const overflow = () =>
      page.evaluate(() => {
        const main = document.querySelector('main')!;
        if (main.scrollWidth - main.clientWidth <= 1) return [];
        // What sticks out past the right edge outside a scrolling box (wide tables scroll in theirs).
        const clipped = (e: HTMLElement) => {
          for (let p = e.parentElement; p && p !== main; p = p.parentElement)
            if (getComputedStyle(p).overflowX !== 'visible') return true;
          return false;
        };
        return [...main.querySelectorAll<HTMLElement>('*')]
          .filter((e) => e.getBoundingClientRect().right > main.clientWidth + 1 && !clipped(e))
          .slice(0, 5)
          .map(
            (e) =>
              `${e.tagName.toLowerCase()}.${e.className} (${Math.round(e.getBoundingClientRect().right)}px)`,
          );
      });
    for (const link of ['Resumen', 'Plan', 'Evolución', 'Fondos', 'Movimientos', 'Fiscal']) {
      await nav.getByRole('link', { name: link }).click();
      await expect(page.locator('.view .chart svg, .view table').first()).toBeVisible();
      await page.screenshot({ path: `test-results/phone-${link}.png`, fullPage: false });
      expect(await overflow(), link).toEqual([]);
    }
    // Settings too: a grid column must not grow to the width of a wide table inside it.
    for (const sub of ['plan', 'funds', 'fire', 'orders', 'general', 'data', 'about']) {
      await page.goto(`/#settings/${sub}`);
      await expect(page.locator('.settings-body')).toBeVisible();
      expect(await overflow(), `settings/${sub}`).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
});

test.describe('on a tablet', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });

  test('the header figures, the tables and the touch targets fit', async ({ page }) => {
    await page.getByRole('button', { name: 'Ver una cartera de ejemplo' }).click();
    await expect(page.getByText('Valor de tu cartera')).toBeVisible();

    // Each figure of the header (its chip included) keeps clear of the next column's rule, and its
    // note is read whole, not cut with an ellipsis.
    const crowded = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.kpi')].flatMap((k) => {
        const right = k.getBoundingClientRect().right;
        const chips = [...k.querySelectorAll<HTMLElement>('.chip')].filter(
          (e) => e.getBoundingClientRect().right > right - 8 || e.scrollWidth > e.clientWidth + 1,
        );
        const cut = [...k.querySelectorAll<HTMLElement>('b, small')].filter(
          (e) => e.scrollWidth > e.clientWidth + 1,
        );
        return [...chips, ...cut].map((e) => e.textContent!.trim());
      }),
    );
    expect(crowded).toEqual([]);

    // A finger can hit the sections (icons only, like a narrow window).
    const link = await page
      .getByRole('navigation', { name: 'Secciones' })
      .getByRole('link')
      .first()
      .boundingBox();
    expect(link!.height).toBeGreaterThanOrEqual(40);
    expect(link!.width).toBeGreaterThanOrEqual(40);

    // Positions and the tax report fit without scrolling sideways (secondary columns hide).
    const scrolls = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.table-scroll')].some(
          (t) => t.scrollWidth > t.clientWidth + 1,
        ),
      );
    for (const view of ['funds', 'tax']) {
      await page.goto(`/#${view}`);
      await expect(page.locator('.view table').first()).toBeVisible();
      expect(await scrolls(), view).toBe(false);
    }
  });
});
