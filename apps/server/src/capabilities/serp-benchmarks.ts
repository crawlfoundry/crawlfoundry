import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  BenchmarkFile,
  BenchmarkInput,
  BenchmarkOnly,
  BenchmarkRead,
  BenchmarkRows,
  BenchmarksInput,
  BenchmarkStarted,
  BenchmarkView,
  benchmarkSample as sample,
} from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { lookupSample } from '@crawlfoundry/contracts/agent/serp-lookups'
import {
  addresses,
  agentContext,
  compareResults,
  domainAuthorities,
  Fault,
  serpBenchmark,
  serpBenchmarks,
  startBenchmark,
} from '@crawlfoundry/core'
import { wrong } from './execute.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { span } from './keyword-insights.ts'
import { nextPage } from './paging.ts'
import { capability, type Call } from './registry.ts'

// The own page against the first ten results of a stored result page. The own crawler reads
// the pages, nothing here buys.
const link = addresses.sitePaths.research
type Found = Awaited<ReturnType<typeof serpBenchmarks>>['rows'][number]
const described = (row: Found) => {
  const { state, phrase, market, language, device, location, url, position, done, total } = row
  return {
    ...{ benchmarkId: row.id, state, phrase, market, language, device, location },
    ...{ lookupId: row.lookup, keywordId: row.keyword, measuredAt: instant(row.measuredAt) },
    startedAt: instant(row.startedAt),
    finishedAt: row.finishedAt === null ? null : instant(row.finishedAt),
    ...{ url, position, done, total },
  }
}

export const start = capability({
  id: 'research.benchmark.start',
  right: 'run',
  additive: true,
  title: { de: 'Mit den Treffern vergleichen', en: 'Compare with the results' },
  text: {
    de: 'Vergleicht eine Seite der Website mit den ersten zehn Treffern einer gespeicherten Ergebnisseite: Länge, Überschriften, Links, Autorität, Median und Lücken. Rankt noch keine, nur die Treffer untereinander. Der eigene Crawler liest die Seiten. Kostenlos.',
    en: 'Compares a page of the website with the first ten results of a stored result page: length, headings, links, authority, median and gaps. If none ranks yet, only the results. The own crawler reads the pages. Free.',
  },
  input: BenchmarkInput,
  output: BenchmarkStarted,
  rest: { method: 'POST', path: '/serp-benchmarks', status: 202 },
  untrusted: ['phrase', 'location', 'url'],
  example: { lookupId: lookupSample.page },
  async run({ db, actor, site }, input) {
    const started = await startBenchmark(db, actor, site.id, input)
    if (!started) {
      const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
      if (input.lookupId) throw new Fault('not_found')
      if (withheld.includes('serp')) throw new Fault('not_shared')
      throw wrong('keywordId', 'no_result_page_use_keyword_data_preview')
    }
    const row = await serpBenchmark(db, actor, site.id, started.id)
    return { data: described(row), asOf: row.startedAt, source: 'crawl', link }
  },
})
export const list = capability({
  id: 'research.benchmarks',
  right: 'read',
  paged: true,
  title: { de: 'Vergleiche mit den Treffern', en: 'Comparisons with the results' },
  text: {
    de: 'Alle Vergleiche eigener Seiten mit den ersten zehn Treffern, neueste zuerst.',
    en: 'All comparisons of own pages with the first ten results, newest first.',
  },
  input: BenchmarksInput,
  output: BenchmarkRows,
  brief: ['benchmarkId', 'state', 'phrase', 'url', 'position', 'startedAt'],
  rest: { method: 'GET', path: '/serp-benchmarks' },
  untrusted: ['items.phrase', 'items.location', 'items.url'],
  example: {},
  async run({ db, actor, site, page }, filter) {
    const { total, rows } = await serpBenchmarks(db, actor, site.id, { filter, ...span(page) })
    return {
      data: { items: rows.map(described) },
      total,
      next: nextPage(page, total),
      asOf: rows[0]?.startedAt ?? null,
      source: 'crawl',
      link,
    }
  },
})
// The authority comes from saved link data, which needs a right of its own.
async function authorities(call: Call, hosts: string[]) {
  const reader = call.as('backlinks', 'read')
  const none = { known: new Map<string, number>(), reason: 'no_right' as const }
  if (!reader) return none
  const { known, withheld } = await domainAuthorities(call.db, reader, call.site.id, hosts)
  const reason = withheld ? ('not_shared' as const) : ('not_measured' as const)
  return { known, reason: hosts.every((host) => known.has(host)) ? null : reason }
}
export const page = capability({
  id: 'research.benchmark',
  right: 'read',
  title: { de: 'Ein Vergleich mit den Treffern', en: 'One comparison with the results' },
  text: {
    de: 'Eigene Seite und die ersten zehn im Vergleich, mit Seitenart (kind) und ihrem Merkmal (sign). Der Median kommt aus Seiten derselben Art, mit basis all aus allen. gap nennt, was bis zu ihm fehlt, topics fehlende Wörter, coverage die Treffer je Thema. Solange state running ist, fehlen noch Seiten.',
    en: 'The own page and the first ten side by side, with the kind of each page and the sign it was read from. The median comes from pages of the same kind, with basis all from all. gap is what is missing to it, topics are missing words, coverage lists results by topic. While state is running, pages are still missing.',
  },
  input: BenchmarkRead,
  output: BenchmarkView,
  rest: { method: 'GET', path: '/serp-benchmarks/{benchmarkId}' },
  untrusted: [
    ...['phrase', 'location', 'url', 'topics.word', 'coverage.word'],
    ...['own.url', 'own.title', 'own.outline.text'],
    ...['pages.url', 'pages.title', 'pages.outline.text'],
  ],
  example: { benchmarkId: sample.benchmark },
  async run(call, { benchmarkId, outline = false, basis: wanted }) {
    const row = await serpBenchmark(call.db, call.actor, call.site.id, benchmarkId)
    const { known, reason } = await authorities(
      call,
      row.pages.map(({ host }) => host),
    )
    const { own, others, ...compared } = compareResults(row.pages, known, wanted)
    const shown = ({ page, figures, missingTopics }: (typeof others)[number]) => {
      const { position, url, host, state, reason, facts } = page
      return {
        ...{ position, url, host, state, reason, title: facts?.title ?? null },
        ...{ kind: facts?.kind ?? null, sign: facts?.sign ?? null, ...figures, missingTopics },
        ...(outline && { outline: facts?.outline ?? [] }),
      }
    }
    const missing: Missing[] = reason
      ? [{ fields: [...(own ? ['own.authority'] : []), 'pages.authority'], reason }]
      : []
    return {
      data: {
        ...described(row),
        ...{ own: own && shown(own), pages: others.map(shown), ...compared },
      },
      asOf: row.finishedAt ?? row.startedAt,
      source: known.size ? 'mixed' : 'crawl',
      coverage: { known: row.done, total: row.total },
      missing,
      link,
    }
  },
})
const file = capability({
  id: 'research.benchmark.export',
  right: 'read',
  title: { de: 'Vergleich als Datei', en: 'A comparison as a file' },
  text: {
    de: 'Schreibt einen Vergleich in eine Datei (CSV, Excel oder JSON), eine Zeile je Seite mit ihrer Gliederung, und nennt ihren Link.',
    en: 'Writes a comparison into a file (CSV, Excel or JSON), one line for each page with its outline, and names its link.',
  },
  input: BenchmarkFile,
  output: FileReady,
  rest: { method: 'GET', path: '/serp-benchmarks/{benchmarkId}/export' },
  example: { benchmarkId: sample.benchmark, format: 'csv' },
  run: async (call, { format, benchmarkId }) => ({
    data: await asFile(call, 'research.benchmark', format, { benchmarkId }),
    link,
  }),
})
const remove = capability({
  id: 'research.benchmark.delete',
  right: 'delete',
  title: { de: 'Vergleich löschen', en: 'Delete a comparison' },
  text: {
    de: 'Legt einen Vergleich in den Papierkorb. Ein laufender endet damit. 30 Tage lang lässt er sich zurückholen.',
    en: 'Moves a comparison to the trash. A running one ends. It can be restored for 30 days.',
  },
  input: BenchmarkOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/serp-benchmarks/{benchmarkId}' },
  untrusted: ['label'],
  example: { benchmarkId: sample.spare },
  run: async (call, { benchmarkId }) => ({
    data: await toTrash(call, 'research.benchmark', benchmarkId),
    link,
  }),
})
const restore = capability({
  id: 'research.benchmark.restore',
  right: 'write',
  title: { de: 'Vergleich zurückholen', en: 'Restore a comparison' },
  text: {
    de: 'Holt einen Vergleich aus dem Papierkorb.',
    en: 'Brings a comparison back from the trash.',
  },
  input: BenchmarkOnly,
  output: Restored,
  rest: { method: 'POST', path: '/serp-benchmarks/{benchmarkId}/restore' },
  untrusted: ['label'],
  example: { benchmarkId: sample.deleted },
  run: async (call, { benchmarkId }) => ({
    data: await fromTrash(call, 'research.benchmark', benchmarkId),
    link,
  }),
})
export const trashAndFiles = [file, restore, remove]
