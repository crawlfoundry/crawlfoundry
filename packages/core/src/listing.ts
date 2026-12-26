import { MissingReason, pageSizes, type ListRange } from '@crawlfoundry/contracts/agent/common'
import { Fault } from './fault.ts'

// The window of a list. Offsets always sit on a boundary of the chosen size, so the
// numbered windows of the database and lists in memory read the same rows.
export type Window = { size: number; offset: number; page: number }
export function windowOf({ limit = pageSizes.api.usual, offset = 0 }: ListRange): Window {
  if (offset % limit) throw new Fault('invalid_request')
  return { size: limit, offset, page: offset / limit + 1 }
}
export const listed = <T>({ size, offset }: Window, total: number, items: T[]) => ({
  total,
  next: items.length && offset + items.length < total ? offset + size : null,
  items,
})
export const portion = <T>(window: Window, rows: readonly T[]) =>
  listed(window, rows.length, rows.slice(window.offset, window.offset + window.size))

// All windows of a list, for files. A list without data has nothing to put into a file.
type Portion<T> = { items: T[]; next: number | null }
export async function* allWindows<T>(
  read: (range: { limit: number; offset: number }) => Promise<Portion<T> | { missing: unknown }>,
  missing?: (reason: MissingReason) => void,
) {
  for (let offset: number | null = 0; offset !== null;) {
    const page: Portion<T> | { missing: unknown } = await read({ limit: pageSizes.api.most, offset })
    if (!('items' in page)) {
      if (!missing || offset !== 0) throw new Fault('not_found')
      missing(MissingReason.parse(page.missing))
      return
    }
    yield page.items
    offset = page.next
  }
}
