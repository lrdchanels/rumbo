// CSV that Excel opens correctly in Spanish (and most other) locales.

/** Byte order mark: tells Excel the file is UTF-8. */
export const BOM = String.fromCharCode(0xfeff);

export type Cell = string | number | null | undefined;

/** Text Excel would run as a formula (CSV injection): starts with = + - @ or a control character
 *  and is not a plain number such as -12,5. */
const formula = (s: string) => /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d[\d.,]*$/.test(s);

/** Rows → CSV with `;` separator and a BOM, so Excel keeps accents and splits columns. Text that
 *  Excel would take for a formula gets a leading ' so it stays text. */
export function toCsv(header: Cell[], rows: Cell[][]): string {
  const field = (v: Cell) => {
    let s = String(v ?? '');
    if (formula(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${BOM}${[header, ...rows].map((r) => r.map(field).join(';')).join('\r\n')}\r\n`;
}

/** Number for CSV with a decimal comma and no thousands separator (what Spanish Excel expects). */
export const csvNumber = (v: number | null | undefined, decimals = 6): string =>
  v === null || v === undefined || Number.isNaN(v) ? '' : String(+v.toFixed(decimals)).replace('.', ',');
