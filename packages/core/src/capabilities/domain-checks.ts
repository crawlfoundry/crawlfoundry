import {
  BulkChecks,
  BulkExport,
  BulkInput,
  BulkOnly,
  BulkPreview,
  BulkSave,
  BulkSaved,
  BulkView,
  CandidatesInput,
  CandidatesView,
  CheckedInput,
  CheckedView,
  bulkSample as sample,
  type BulkKind,
  type CheckSource,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { NoInput } from '@crawlfoundry/contracts/agent/rankings'
import {
  addresses,
  checkCandidates,
  checkedTargets,
  evaluationOrders,
  saveCheck,
  targetCheck,
  targetChecks,
} from '../index.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { span } from './keyword-insights.ts'
import { nextPage } from './paging.ts'
import { previewed } from './purchases.ts'
import { capability, type Call } from './registry.ts'

// A few figures for up to a thousand domains and pages. Reading them is free, only the
// preview leads to a purchase.
const link = addresses.sitePaths.domainChecks
type Check = Awaited<ReturnType<typeof targetChecks>>['rows'][number]
const described = ({ at, ...check }: Check) => ({ ...check, createdAt: instant(at) })

export const list = capability({
  id: 'domains.checks',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Massenprüfungen', en: 'Bulk checks' },
  text: {
    de: 'Alle gespeicherten Prüfungen vieler Domains und Seiten mit ihrer Nummer, neueste zuerst.',
    en: 'All stored checks of many domains and pages with their number, newest first.',
  },
  input: NoInput,
  output: BulkChecks,
  brief: ['number', 'name', 'state', 'targets', 'figures', 'createdAt'],
  rest: { method: 'GET', path: '/bulk-checks' },
  untrusted: ['items.name'],
  example: {},
  async run({ db, actor, site, page }) {
    const { rows, total } = await targetChecks(db, actor, site.id, span(page))
    return {
      data: { items: rows.map(described) },
      total,
      next: nextPage(page, total),
      asOf: rows[0]?.at ?? null,
      source: 'purchased',
      link,
    }
  },
})

const fields: Record<BulkKind, string[]> = {
  search: ['traffic', 'keywords'],
  authority: ['authority'],
  domains: ['referringDomains'],
  links: ['backlinks'],
  spam: ['spamScore'],
}
export const view = capability({
  id: 'domains.check',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Eine Massenprüfung', en: 'One bulk check' },
  text: {
    de: 'Jede Domain und Seite einer Prüfung mit ihren Kennzahlen, sortierbar und filterbar, dazu der Median über alle.',
    en: 'Every domain and page of a check with its figures, to sort and filter, and the median of all.',
  },
  input: BulkInput,
  output: BulkView,
  brief: [
    ...(['target', 'traffic', 'keywords', 'authority'] as const),
    ...['referringDomains', 'backlinks', 'spamScore'],
  ],
  rest: { method: 'GET', path: '/bulk-checks/{number}' },
  untrusted: ['check.name', 'items.target'],
  example: { number: sample.number, sort: '-authority' },
  async run({ db, actor, site, page }, query) {
    const found = await targetCheck(db, actor, site.id, query, span(page))
    const { check, median, rows, total, withheld } = found
    const missing: Missing[] = check.figures.flatMap((figure) => {
      const names = fields[figure]
      const [first = ''] = names
      if (rows.some((row) => row[first as 'traffic'] !== null)) return []
      const late = check.state === 'waiting' ? 'not_measured' : 'not_delivered'
      return { fields: names.map((name) => 'items.' + name), reason: withheld ? 'not_shared' : late }
    })
    const times = rows.flatMap(({ at }) => at ?? [])
    return {
      data: {
        ...{ check: described(check), median },
        items: rows.map(({ at, ...row }) => ({
          ...row,
          measuredAt: at === null ? null : instant(at),
        })),
      },
      total,
      next: nextPage(page, total),
      asOf: times.length ? Math.max(...times) : null,
      source: 'purchased',
      missing: rows.length ? missing : [],
      link,
    }
  },
})
// Every figure and the part of an agreement it belongs to.
const parts = Object.entries(fields).map(([figure, names]) => ({
  names,
  part: figure === 'search' ? 'domainSnapshot' : 'marketLinks',
}))
export const checked = capability({
  id: 'domains.checked',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Alle geprüften Domains', en: 'All checked domains' },
  text: {
    de: 'Jede Domain und Seite aller Massenprüfungen einmal, mit ihren neuesten Kennzahlen, ihren Listen und dem Tag der Prüfung. Prüfungen mit demselben Namen sind eine Liste.',
    en: 'Every domain and page of all bulk checks once, with its newest figures, its lists and when it was checked. Checks of the same name are one list.',
  },
  input: CheckedInput,
  output: CheckedView,
  brief: ['target', 'traffic', 'authority', 'referringDomains', 'spamScore', 'lists', 'measuredAt'],
  rest: { method: 'GET', path: '/checked-domains' },
  untrusted: ['lists.name', 'items.target', 'items.lists'],
  example: { sort: '-authority' },
  async run({ db, actor, site, page }, query) {
    const found = await checkedTargets(db, actor, site.id, query, span(page))
    const { total, newest, lists, rows, withheld } = found
    const missing = parts.flatMap(({ names, part }): Missing[] => {
      const [first = ''] = names
      if (!withheld.includes(part) || rows.some((row) => row[first as 'traffic'] !== null)) return []
      return [{ fields: names.map((name) => 'items.' + name), reason: 'not_shared' }]
    })
    return {
      data: {
        lists: lists.map(({ name, targets }) => ({ name, targets })),
        items: rows.map((row) => ({
          ...{ target: row.target, kind: row.kind, lists: row.lists, marked: row.marked },
          ...{ traffic: row.traffic, keywords: row.keywords, authority: row.authority },
          ...{ referringDomains: row.referringDomains, backlinks: row.backlinks },
          spamScore: row.spamScore,
          measuredAt: row.at === null ? null : instant(row.at),
        })),
      },
      total,
      next: nextPage(page, total),
      asOf: newest,
      source: 'purchased',
      missing: rows.length ? missing : [],
      link,
    }
  },
})
// What was never fetched for a source, and the tool that prices it.
const fetching = (call: Call, source: CheckSource) => {
  const ofLinks = source === 'backlinks'
  const buys = call.as(ofLinks ? 'backlinks' : 'competitors', 'buy')
  const tool = ofLinks ? 'backlinks_preview' : 'competitors_preview'
  return {
    next:
      (ofLinks
        ? 'No backlinks of the website were fetched yet.'
        : 'No comparison with a confirmed competitor was fetched yet.') +
      (buys ? ` ${tool} names the price.` : ''),
  }
}
export const candidates = capability({
  id: 'domains.check.candidates',
  own: ['strategist'],
  right: 'read',
  paged: true,
  title: { de: 'Domains zum Prüfen', en: 'Domains to check' },
  text: {
    de: 'Domains, die schon bekannt sind: Wettbewerber, mögliche Linkpartner, Backlinks, Keyword-Lücken, frühere Prüfungen oder Ergebnisseiten, mit dem Tag ihrer letzten Prüfung.',
    en: 'Domains that are known already, from competitors, possible link partners, backlinks, keyword gaps, earlier checks or result pages, with the day of their last check.',
  },
  input: CandidatesInput,
  output: CandidatesView,
  rest: { method: 'GET', path: '/check-candidates' },
  untrusted: ['items.target'],
  example: { source: 'checks' },
  async run(call, wish) {
    const { db, actor, site, page } = call
    const found = await checkCandidates(db, actor, site.id, wish, span(page))
    const { total, rows } = found === 'no_right' ? { total: 0, rows: [] } : found
    const reason = found === 'no_right' ? found : found.measured || total ? undefined : 'not_measured'
    return {
      data: {
        items: rows.map(({ at, ...row }) => ({ ...row, measuredAt: at === null ? null : instant(at) })),
      },
      total,
      next: nextPage(page, total),
      asOf: null,
      source: 'mixed',
      missing: reason
        ? [{ fields: ['items'], reason, ...(reason === 'not_measured' && fetching(call, wish.source)) }]
        : [],
      link,
    }
  },
})
const remove = capability({
  id: 'domains.check.delete',
  right: 'delete',
  title: { de: 'Massenprüfung löschen', en: 'Delete a bulk check' },
  text: {
    de: 'Legt eine Prüfung für 30 Tage in den Papierkorb. Ihre Nummer bleibt so lange vergeben.',
    en: 'Moves a check to the trash for 30 days. Its number stays taken for as long.',
  },
  input: BulkOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/bulk-checks/{number}' },
  untrusted: ['label'],
  example: { number: sample.spare },
  run: async (call, { number }) => ({
    data: await toTrash(call, 'domains.check', String(number)),
    link,
  }),
})
const restore = capability({
  id: 'domains.check.restore',
  right: 'write',
  title: { de: 'Massenprüfung zurückholen', en: 'Restore a bulk check' },
  text: {
    de: 'Holt eine Prüfung aus dem Papierkorb zurück.',
    en: 'Brings a check back from the trash.',
  },
  input: BulkOnly,
  output: Restored,
  rest: { method: 'POST', path: '/bulk-checks/{number}/restore' },
  untrusted: ['label'],
  example: { number: sample.deleted },
  run: async (call, { number }) => ({
    data: await fromTrash(call, 'domains.check', String(number)),
    link,
  }),
})
const file = capability({
  id: 'domains.check.export',
  right: 'read',
  title: { de: 'Massenprüfung als Datei', en: 'A bulk check as a file' },
  text: {
    de: 'Schreibt eine Prüfung mit denselben Filtern in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes a check with the same filters into a file (CSV, Excel or JSON) and names its link.',
  },
  input: BulkExport,
  output: FileReady,
  rest: { method: 'GET', path: '/bulk-checks/{number}/export' },
  example: { number: sample.number, format: 'csv' },
  run: async (call, { format, ...filter }) => ({
    data: await asFile(call, 'domains.check', format, filter),
    link,
  }),
})
export const trashAndFiles = [file, remove, restore]

export const priced = capability({
  id: 'domains.check.preview',
  right: 'buy',
  title: { de: 'Preis einer Massenprüfung', en: 'Price of a bulk check' },
  text: {
    de: 'Zeigt vor dem Kauf, was Besucher, Autorität, verweisende Domains, Backlinks und Spam-Wert für bis zu 1.000 Domains und Seiten kosten. Kauft nichts. Werte der letzten 30 Tage werden kostenlos genutzt. Fehlt gar nichts, speichert domains_save mit action check die Prüfung ohne Kauf.',
    en: 'Shows before buying what visitors, authority, referring domains, backlinks and spam score cost for up to 1,000 domains and pages. Buys nothing. Then purchases_confirm with previewId. Values younger than 30 days are reused for free, and when nothing is missing domains_save with action check stores the check without a purchase. Read it with domains_compare, views checks and check. For one domain in depth use domains_get.',
  },
  input: BulkPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/bulk-checks/preview' },
  idempotent: true,
  additive: true,
  example: { targets: [sample.target], figures: ['search', 'authority'], market: 'DE', language: 'de' },
  run: (call, wish) => previewed(call, 'domains.check', evaluationOrders['domains.check'](wish)),
})
export const saved = capability({
  id: 'domains.check.save',
  right: 'write',
  additive: true,
  title: { de: 'Massenprüfung aus vorhandenen Werten', en: 'Bulk check from stored figures' },
  text: {
    de: 'Speichert eine Prüfung vieler Domains und Seiten aus Werten, die in den letzten 30 Tagen gekauft wurden. Kostenlos. missing nennt, wie viele Werte fehlen.',
    en: 'Stores a check of many domains and pages from figures bought within the last 30 days. Free. missing says how many figures nobody has. domains_preview with action check names their price.',
  },
  input: BulkSave,
  output: BulkSaved,
  rest: { method: 'POST', path: '/bulk-checks' },
  untrusted: ['check.name'],
  example: { targets: [sample.target], figures: ['authority'], market: 'DE', language: 'de' },
  async run({ db, actor, site }, wish) {
    const order = evaluationOrders['domains.check'](wish)
    const { check, missing } = await saveCheck(db, actor, site.id, order)
    return { data: { check: described(check), missing }, asOf: check.at, source: 'purchased', link }
  },
})
