export function csvRow(row: unknown[]): string {
  return row.map(value => {
    const s = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }).join(',');
}
export function csv(rows: unknown[][]): string { return '\uFEFF' + rows.map(csvRow).join('\n'); }
