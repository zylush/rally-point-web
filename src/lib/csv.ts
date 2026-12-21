/**
 * Small, dependency-free CSV helpers for the analytics downloads.
 *
 * Rules: fields containing a comma, quote, CR or LF are wrapped in quotes with inner quotes doubled
 * (RFC 4180); lines end in CRLF; text that a spreadsheet could read as a formula (starts with = + - @
 * tab or CR) gets a leading single quote so it shows as text.
 * Numbers are written as plain digits so Excel and Google Sheets can sum them.
 */

export type CsvCell = string | number | boolean | null | undefined

/** One CSV field, escaped. */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  // Spreadsheet formula guard for user-entered text (club names, cities).
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Rows to CSV text (CRLF line ends, no trailing newline). */
export function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}

/** A filename-safe piece: lower-case letters, digits and dashes. */
export function slugPart(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** "brinely-<page>-<period>d-<YYYY-MM-DD>.csv" */
export function csvFilename(page: string, periodDays: number, exportedOn: string): string {
  return `brinely-${slugPart(page)}-${periodDays}d-${exportedOn}.csv`
}

/**
 * Hands the CSV to the browser as a download. A byte-order mark goes first so Excel reads
 * UTF-8 (club names with accents) correctly. Client side only: nothing is sent anywhere.
 */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
