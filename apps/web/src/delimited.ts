// Quoted CSV, TSV and spreadsheet exports use the first row as the schema.
// Preserve punctuation, reject malformed rows and never evaluate a formula.
export class RowError extends Error {
  readonly row: number
  constructor(row: number) {
    super('Invalid row')
    this.row = row
  }
}
export const importSize = 524288
export function records(
  text: string,
  columns: readonly string[],
  required: readonly string[],
  limit = 100,
  mapHeader: (name: string) => string = (name) => name,
) {
  const value = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (value.length > importSize) throw new RowError(1)
  const first = value.split('\n', 1)[0] ?? ''
  const delimiter = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ','
  const rows: string[][] = []
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false
  for (let i = 0; i <= value.length; i++) {
    const char = value[i] ?? '\n'
    if (quoted) {
      if (char !== '"') field += char
      else if (value[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
      continue
    }
    if (char === delimiter || char === '\n') {
      row.push(field.trim())
      field = ''
      closed = false
      if (row.length > columns.length) throw new RowError(rows.length + 1)
      if (char === '\n') {
        if (row.some(Boolean)) rows.push(row)
        row = []
        if (rows.length > limit + 1) throw new RowError(rows.length)
      }
    } else if (char === '"' && !field && !closed) quoted = true
    else if (closed || char === '"') throw new RowError(rows.length + 1)
    else field += char
  }
  if (quoted) throw new RowError(rows.length + 1)
  const headers = rows.shift()?.map((s) => mapHeader(s.toLowerCase())) ?? []
  if (
    !rows.length ||
    new Set(headers).size !== headers.length ||
    required.some((h) => !headers.includes(h)) ||
    headers.some((h) => !columns.includes(h))
  )
    throw new RowError(1)
  return rows.map((row, i) => {
    if (row.length !== headers.length) throw new RowError(i + 2)
    const fields: Record<string, string> = {}
    for (const [idx, h] of headers.entries()) fields[h] = row[idx] ?? ''
    return fields
  })
}
export function csvTemplate(columns: readonly string[], name: string) {
  const header = columns.join(',') + '\r\n'
  const url = URL.createObjectURL(new Blob([header], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function numberOrNull(text?: string) {
  if (!text?.trim()) return null
  return /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN
}
export function localTime(instant = Date.now()) {
  const time = new Date(instant)
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

// Quoting alone does not prevent spreadsheet software from executing formulas.
export function csvCell(value: string | number | null) {
  if (value === null) return ''
  const text = String(value)
  const safe = typeof value === 'string' && /^[\s\uFEFF]*[=\-+@\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}
export function downloadText(name: string, text: string, type = 'text/plain;charset=utf-8') {
  downloadBlob(name, new Blob([text], { type }))
}
export function downloadBlob(name: string, file: Blob) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function exportRows(name: string, rows: (string | number | null)[][]) {
  downloadText(
    name + '.csv',
    '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    'text/csv;charset=utf-8',
  )
}
