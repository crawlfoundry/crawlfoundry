import { RequestError } from './api-response.ts'

// Retry once from the first page when a concurrent update moves rows.
export async function collectPages<Row>(
  read: (page: number) => Promise<{ total: number; rows: Row[]; stamp?: string }>,
  key: (row: Row) => string,
  progress?: (done: number) => void,
): Promise<Row[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const all: Row[] = []
    const seen = new Set<string>()
    const first = await read(1)
    for (let page = 1; ; page++) {
      const part = page === 1 ? first : await read(page)
      if (part.total !== first.total || part.stamp !== first.stamp) break
      for (const row of part.rows) seen.add(key(row))
      all.push(...part.rows)
      if (seen.size !== all.length || all.length > first.total) break
      progress?.(all.length)
      if (all.length === first.total) return all
      if (!part.rows.length) break
    }
  }
  throw new RequestError('conflict')
}
