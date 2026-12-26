import type { z } from 'zod'
import type { BacklinkTableQuery } from '@crawlfoundry/contracts/backlinks'

const search = (text: string, ...values: (string | null | undefined)[]) =>
  !text || values.some((value) => value?.toLowerCase().includes(text.toLowerCase()))

export function paged<T>(
  rows: T[],
  query: z.output<typeof BacklinkTableQuery>,
  filters: Record<string, (row: T) => boolean>,
  keys: Record<string, (row: T) => number | string | null>,
  text: (row: T) => (string | null | undefined)[],
  fallback: string,
) {
  const counts = Object.fromEntries(
    Object.entries(filters).map(([id, test]) => [id, rows.filter(test).length]),
  )
  const matching = rows.filter(
    (row) => (filters[query.filter] ?? (() => true))(row) && search(query.text, ...text(row)),
  )
  const key = keys[query.sort ?? fallback] ?? keys[fallback]
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const sorted = key
    ? matching
        .map((row) => ({ row, value: key(row) }))
        .toSorted((a, b) => {
          if (a.value === null || b.value === null)
            return Number(a.value === null) - Number(b.value === null)
          const delta =
            typeof a.value === 'number' && typeof b.value === 'number'
              ? a.value - b.value
              : collator.compare(String(a.value), String(b.value))
          return query.descending ? -delta : delta
        })
        .map(({ row }) => row)
    : matching
  // A part of an export comes at once.
  const size = query.part ? 1000 : query.size
  const pages = Math.max(1, Math.ceil(sorted.length / size))
  const page = query.part ? 1 : Math.min(query.page, pages)
  return {
    page,
    size,
    total: sorted.length,
    counts,
    rows: sorted.slice((page - 1) * size, page * size),
  }
}
