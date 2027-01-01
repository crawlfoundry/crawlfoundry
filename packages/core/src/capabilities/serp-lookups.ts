import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  LookupExport,
  LookupInput,
  LookupOnly,
  LookupRows,
  lookupSample as sample,
  LookupsInput,
  LookupView,
  ResultHistoryPreview,
  ResultPagesPreview,
} from '@crawlfoundry/contracts/agent/serp-lookups'
import { addresses, Fault, lookupFilter, serpLookup, serpLookups } from '../index.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { span } from './keyword-insights.ts'
import { nextPage } from './paging.ts'
import { previewed } from './purchases.ts'
import { capability } from './registry.ts'

// Result pages of any phrase. Reading them is free, only the previews lead to a purchase.
const link = addresses.sitePaths.research
type Found = Awaited<ReturnType<typeof serpLookups>>['rows'][number]
const described = (row: Found) => {
  const { phrase, market, language, device, location, position, url, depth, types } = row
  return {
    unknown: row.unknown ?? null,
    ...{ lookupId: row.id, keywordId: row.keyword, measuredAt: instant(row.at) },
    ...{ phrase, market, language, device, location, position, url, depth, types },
  }
}

export const list = capability({
  id: 'research.lookups',
  right: 'read',
  paged: true,
  title: { de: 'Nachgeschlagene Ergebnisseiten', en: 'Looked-up result pages' },
  text: {
    de: 'Die gekauften Ergebnisseiten beliebiger Begriffe, neueste zuerst, mit eigenem Platz und Bestandteilen.',
    en: 'The purchased result pages of any phrase, newest first, with the own place and the parts of the page.',
  },
  input: LookupsInput,
  output: LookupRows,
  brief: ['lookupId', 'phrase', 'device', 'measuredAt', 'position', 'url', 'types', 'unknown'],
  rest: { method: 'GET', path: '/serp-lookups' },
  untrusted: ['items.phrase', 'items.location', 'items.url'],
  example: { language: 'de' },
  async run(call, query) {
    const { db, actor, site } = call
    const filter = lookupFilter(query)
    const found = await serpLookups(db, actor, site.id, { filter, ...span(call.page) })
    if (found.withheld) throw new Fault('not_shared')
    return {
      data: { items: found.rows.map(described) },
      total: found.total,
      next: nextPage(call.page, found.total),
      asOf: found.rows[0]?.at ?? null,
      source: 'purchased',
      link,
    }
  },
})
export const page = capability({
  id: 'research.lookup',
  right: 'read',
  title: { de: 'Eine nachgeschlagene Ergebnisseite', en: 'One looked-up result page' },
  text: {
    de: 'Die Treffer einer nachgeschlagenen Seite mit häufigen Fragen und verwandten Suchen. Den Begriff dauerhaft beobachten: keywords_save.',
    en: 'The results of a looked-up page with common questions and related searches. To keep watching the phrase use keywords_save.',
  },
  input: LookupInput,
  output: LookupView,
  rest: { method: 'GET', path: '/serp-lookups/{lookupId}' },
  untrusted: ['phrase', 'location', 'url', 'results.url', 'results.title', 'questions', 'related'],
  example: { lookupId: sample.page },
  async run({ db, actor, site }, { lookupId, results = 10 }) {
    const found = await serpLookup(db, actor, site.id, lookupId)
    const { hits, questions, related, compacted, ...row } = found
    return {
      data: {
        ...described(row),
        results: hits.filter((hit) => hit.position <= results),
        questions,
        related,
      },
      asOf: row.at,
      source: 'purchased',
      missing: compacted ? [{ fields: ['results', 'questions', 'related'], reason: 'expired' }] : [],
      link,
    }
  },
})
const remove = capability({
  id: 'research.lookup.delete',
  right: 'delete',
  title: { de: 'Nachgeschlagene Seite löschen', en: 'Delete a looked-up page' },
  text: {
    de: 'Legt eine nachgeschlagene Ergebnisseite in den Papierkorb. 30 Tage lang lässt sie sich zurückholen.',
    en: 'Moves a looked-up result page to the trash. It can be restored for 30 days.',
  },
  input: LookupOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/serp-lookups/{lookupId}' },
  untrusted: ['label'],
  example: { lookupId: sample.spare },
  run: async (call, { lookupId }) => ({ data: await toTrash(call, 'research.serp', lookupId), link }),
})
const restore = capability({
  id: 'research.lookup.restore',
  right: 'write',
  title: { de: 'Nachgeschlagene Seite zurückholen', en: 'Restore a looked-up page' },
  text: {
    de: 'Holt eine nachgeschlagene Ergebnisseite aus dem Papierkorb.',
    en: 'Brings a looked-up result page back from the trash.',
  },
  input: LookupOnly,
  output: Restored,
  rest: { method: 'POST', path: '/serp-lookups/{lookupId}/restore' },
  untrusted: ['label'],
  example: { lookupId: sample.deleted },
  run: async (call, { lookupId }) => ({ data: await fromTrash(call, 'research.serp', lookupId), link }),
})
const file = capability({
  id: 'research.lookups.export',
  right: 'read',
  title: { de: 'Ergebnisseiten als Datei', en: 'Result pages as a file' },
  text: {
    de: 'Schreibt nachgeschlagene Ergebnisseiten in eine Datei (CSV, Excel oder JSON), eine Zeile je Treffer, und nennt ihren Link.',
    en: 'Writes looked-up result pages into a file (CSV, Excel or JSON), one line for each result, and names its link.',
  },
  input: LookupExport,
  output: FileReady,
  rest: { method: 'GET', path: '/serp-lookups/export' },
  example: { language: 'de', format: 'csv' },
  run: async (call, { format, ...filter }) => ({
    data: await asFile(call, 'research.serps', format, filter),
    link,
  }),
})
export const trashAndFiles = [file, restore, remove]

export const pagesPreview = capability({
  id: 'research.serps.preview',
  right: 'buy',
  title: { de: 'Preis für Ergebnisseiten', en: 'Price of result pages' },
  text: {
    de: 'Zeigt vor dem Kauf, was aktuelle Ergebnisseiten für bis zu 100 beliebige Begriffe kosten. Kauft nichts.',
    en: 'Shows before buying what current result pages of up to 100 phrases cost. Buys nothing.',
  },
  input: ResultPagesPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/serp-lookups/preview' },
  idempotent: true,
  additive: true,
  example: { phrases: ['gartenhaus streichen'], market: 'DE', language: 'de' },
  run: (call, { device = 'desktop', location = null, depth = 10, fresh = false, ...wish }) =>
    previewed(call, 'research.serps', { ...wish, device, location, depth, fresh }),
})
export const historyPreview = capability({
  id: 'research.serp_history.preview',
  right: 'buy',
  title: { de: 'Preis für den Verlauf', en: 'Price of the course' },
  text: {
    de: 'Zeigt vor dem Kauf, was die Ergebnisseiten der letzten zwölf Monate für bis zu 100 Begriffe höchstens kosten. Kauft nichts.',
    en: 'Shows before buying what the result pages of the last twelve months cost at most for up to 100 phrases. Buys nothing.',
  },
  input: ResultHistoryPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/serp-history/preview' },
  idempotent: true,
  additive: true,
  example: { phrases: ['gartenhaus streichen'], market: 'DE', language: 'de' },
  run: (call, { fresh = false, ...wish }) =>
    previewed(call, 'research.serp_history', { ...wish, fresh }),
})
