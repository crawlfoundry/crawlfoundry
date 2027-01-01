import { LookupsInput } from '@crawlfoundry/contracts/agent/serp-lookups'
import type { Database } from '@crawlfoundry/database'
import {
  exportSource,
  siteOf,
  type ExportColumn,
  type ExportSource,
  type ExportTable,
} from './exports.ts'
import { release } from './purchase-release.ts'
import { lookupFilter, lookupPages, type Lookup, type LookupHit } from './serp-lookups.ts'

// Looked-up result pages as a file, one line for each organic result.
const size = 20
export type LookupLine = Lookup & { hit: LookupHit | null }
type Row = LookupLine
const column = (
  key: string,
  [de, en]: [string, string],
  kind: ExportColumn<Row>['kind'],
  value: ExportColumn<Row>['value'],
): ExportColumn<Row> => ({ key, label: { de, en }, kind, value })
export const columns = [
  column('keyword', ['Keyword', 'Keyword'], 'text', (r) => r.phrase),
  column('market', ['Land', 'Country'], 'text', (r) => r.market),
  column('language', ['Sprache', 'Language'], 'text', (r) => r.language),
  column('device', ['Gerät', 'Device'], 'text', (r) => r.device),
  column('location', ['Ort', 'Place'], 'text', (r) => r.location),
  column('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => r.at),
  column('own_position', ['Eigene Position', 'Own position'], 'number', (r) => r.position),
  column(
    'unknown',
    ['Unbekannte Plätze', 'Unknown positions'],
    'text',
    (r) => r.unknown?.join(', ') ?? null,
  ),
  column('types', ['Bestandteile', 'Parts of the page'], 'text', (r) => r.types.join(', ')),
  column('position', ['Position', 'Position'], 'number', (r) => r.hit?.position ?? null),
  column('host', ['Domain', 'Domain'], 'text', (r) => r.hit?.host ?? null),
  column('url', ['Adresse', 'Address'], 'text', (r) => r.hit?.url ?? null),
  column('title', ['Titel', 'Title'], 'text', (r) => r.hit?.title ?? null),
]
async function* rows(read: (offset: number) => ReturnType<typeof lookupPages>) {
  for (let offset = 0; ; offset += size) {
    const { items, total } = await read(offset)
    yield items.flatMap(({ hits, ...page }): Row[] =>
      hits.length ? hits.map((hit) => ({ ...page, hit })) : [{ ...page, hit: null }],
    )
    if (offset + size >= total) return
  }
}
export const lookupExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'research.serps',
    filter: LookupsInput,
    async open({ actor, owner, filter }): Promise<ExportTable<Row>> {
      await release(db, { actor, owner }, 'serps')
      return {
        columns,
        pages: rows((offset) =>
          lookupPages(db, actor, siteOf(owner), { filter: lookupFilter(filter), limit: size, offset }),
        ),
        json: ({ hit, keyword, ...page }) => ({ ...page, keywordId: keyword, ...hit }),
      }
    },
  }),
]
