import { z } from 'zod'
import type { Measure } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import type { Database, serpBenchmarks as store } from '@crawlfoundry/database'
import {
  exportSource,
  siteOf,
  type ExportColumn,
  type ExportSource,
  type ExportTable,
} from './exports.ts'
import { release } from './purchase-release.ts'
import { serpBenchmark } from './serp-benchmarks.ts'

// One comparison as a file, one line for each page and the own one first.
type Row = store.BenchmarkPage & { phrase: string }
const column = (
  key: string,
  [de, en]: [string, string],
  kind: ExportColumn<Row>['kind'],
  value: ExportColumn<Row>['value'],
): ExportColumn<Row> => ({ key, label: { de, en }, kind, value })
type Counted = Exclude<Measure, 'authority'>
const counted: [Counted, string, string, string][] = [
  ['words', 'words', 'Wörter', 'Words'],
  ['headings', 'headings', 'Überschriften', 'Headings'],
  ['internalLinks', 'internal_links', 'Interne Links', 'Internal links'],
  ['externalLinks', 'external_links', 'Externe Links', 'External links'],
]
const columns = [
  column('keyword', ['Keyword', 'Keyword'], 'text', (r) => r.phrase),
  column('page', ['Seite', 'Page'], 'text', (r) => (r.place ? 'other' : 'own')),
  column('position', ['Position', 'Position'], 'number', (r) => r.position),
  column('host', ['Domain', 'Domain'], 'text', (r) => r.host),
  column('url', ['Adresse', 'Address'], 'text', (r) => r.url),
  column('state', ['Stand', 'State'], 'text', (r) => r.reason ?? r.state),
  column('title', ['Titel', 'Title'], 'text', (r) => r.facts?.title ?? null),
  column('kind', ['Seitenart', 'Page kind'], 'text', (r) => r.facts?.kind ?? null),
  column('sign', ['Erkannt an', 'Read from'], 'text', (r) => r.facts?.sign ?? null),
  ...counted.map(([measure, key, de, en]) =>
    column(key, [de, en], 'number', (r) => r.facts?.[measure] ?? null),
  ),
  column(
    'outline',
    ['Gliederung', 'Outline'],
    'text',
    (r) => r.facts?.outline.map(({ level, text }) => `H${level} ${text}`).join(' | ') ?? null,
  ),
]
export const benchmarkExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'research.benchmark',
    filter: z.strictObject({ benchmarkId: z.uuid() }),
    async open({ actor, owner, filter }): Promise<ExportTable<Row>> {
      await release(db, { actor, owner }, 'serps')
      return {
        columns,
        pages: (async function* () {
          const { pages, phrase } = await serpBenchmark(db, actor, siteOf(owner), filter.benchmarkId)
          yield pages.map((page) => ({ ...page, phrase }))
        })(),
        json: ({ facts, place, ...page }) => ({
          ...{ own: place === 0, ...page },
          ...(facts && {
            ...{ title: facts.title, kind: facts.kind, sign: facts.sign },
            ...{ words: facts.words, headings: facts.headings },
            ...{ internalLinks: facts.internalLinks, externalLinks: facts.externalLinks },
            outline: facts.outline,
          }),
        }),
      }
    },
  }),
]
