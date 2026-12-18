// The PDF summary of a year: figures from lib/annual.ts, drawn by ui/annual-pdf.ts and saved where
// the user chooses. Run from the Evolution view (any year) and the native menu (this year).

import { t } from './i18n';
import { annualReport } from './lib/annual';
import { today } from './lib/dates';
import type { Model } from './model';
import { platform } from './platform';
import { store } from './store';
import { annualPdf } from './ui/annual-pdf';
import { toast } from './ui/toast';

export async function saveAnnualReport(m: Model | null, year: number): Promise<void> {
  if (!m?.mov.length) {
    toast(t('report.empty'), 'error');
    return;
  }
  const { taxBrackets, contribution } = store.config.value.fire;
  const report = annualReport(m, year, { brackets: taxBrackets, monthlyTarget: contribution });
  const contents = await annualPdf(report, await platform.version(), today());
  const saved = await platform.saveAs({
    fileName: t('report.fileName', { year }),
    contents,
    filter: { name: 'PDF', extensions: ['pdf'] },
  });
  if (saved) toast(t('report.saved'));
}
