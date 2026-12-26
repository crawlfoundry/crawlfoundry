import type { z } from 'zod'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  FlagDomain,
  FlagDomains,
  Flagged,
  ImportInput,
  ImportOnly,
  ImportResult,
  Imports,
  ListOnly,
  sample,
  SourcesInput,
  VerificationInput,
  Verifications,
  VerificationStarted,
  VerifiedLinks,
  VerifyInput,
} from '@crawlfoundry/contracts/agent/backlinks'
import { SnapshotRows, Snapshots, SnapshotsInput } from '@crawlfoundry/contracts/agent/domains'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import { SearchLinkImport } from '@crawlfoundry/contracts/backlinks'
import {
  LinkCheckQuery,
  LinkCheckStart,
  type LinkCheck,
  type LinkCheckRow,
} from '@crawlfoundry/contracts/link-checks'
import { Fault } from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { linkCheckService } from '@crawlfoundry/core/link-checks'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { savedListService } from '@crawlfoundry/core/saved-lists'
import { programInput } from '../transport.ts'
import { snapshotOf, snapshotRows } from './domain-lists.ts'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { bought, domain, group, link } from './link-views.ts'
import { keptLists, newest, nothing, own, paging } from './market.ts'
import { capability, type Call } from './registry.ts'

// Saved link lists, imports, decisions about linking domains and the free check of links.

// ---------------------------------------------------------------- saved fetches and imports
export const fetches = capability({
  id: 'backlinks.checks',
  right: 'read',
  paged: true,
  title: { de: 'Gespeicherte Linklisten', en: 'Saved link lists' },
  text: {
    de: 'Die Linklisten, die diese Website selbst abgerufen hat, mit Kennung zum Lesen und Löschen.',
    en: 'The link lists this website fetched itself, with the ID to read or delete them.',
  },
  input: SnapshotsInput,
  output: Snapshots,
  rest: { method: 'GET', path: '/backlinks/checks' },
  untrusted: ['items.target'],
  example: {},
  async run(call, asked) {
    const found = await savedListService(call.db).list(call.actor, call.site.id, group, {
      ...asked,
      ...paging(call),
    })
    return {
      data: { items: found.rows.map(snapshotOf) },
      total: found.total,
      next: found.nextCursor,
      asOf: newest(found.rows.map(({ day }) => day)),
      source: bought,
      missing: await keptLists(call, group),
      link,
    }
  },
})
export const fetched = capability({
  id: 'backlinks.check',
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Gespeicherte Linkliste lesen', en: 'Read a saved link list' },
  text: {
    de: 'Die Zeilen einer gespeicherten Linkliste, wie sie geliefert wurden.',
    en: 'The rows of one saved link list as they were delivered.',
  },
  input: ListOnly,
  output: SnapshotRows,
  rest: { method: 'GET', path: '/backlinks/checks/{id}' },
  untrusted: ['items.values', 'snapshot.target'],
  example: { id: sample.fetched },
  run: async (call, { id }) => ({ ...(await snapshotRows(call, group, id)), link }),
})
const listKind = 'backlinks.snapshot'
export const removeList = capability({
  id: 'backlinks.delete_check',
  right: 'delete',
  title: { de: 'Gespeicherte Linkliste löschen', en: 'Delete a saved link list' },
  text: {
    de: 'Legt eine gespeicherte Linkliste für 30 Tage in den Papierkorb. Ein neuer Abruf kostet wieder.',
    en: 'Moves a saved link list to the trash for 30 days. Fetching it again costs money.',
  },
  input: ListOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/backlinks/checks/{id}' },
  example: { id: sample.removable },
  run: async (call, { id }) => ({ data: await toTrash(call, listKind, id) }),
})
export const restoreList = capability({
  id: 'backlinks.restore_check',
  right: 'write',
  title: { de: 'Gespeicherte Linkliste zurückholen', en: 'Restore a saved link list' },
  text: {
    de: 'Holt eine gespeicherte Linkliste aus dem Papierkorb zurück.',
    en: 'Brings a saved link list back from the trash.',
  },
  input: ListOnly,
  output: Restored,
  rest: { method: 'POST', path: '/backlinks/checks/{id}/restore' },
  example: { id: sample.trashed },
  run: async (call, { id }) => ({ data: await fromTrash(call, listKind, id) }),
})
export const imports = capability({
  id: 'backlinks.imports',
  right: 'read',
  title: { de: 'Importe aus der Search Console', en: 'Imports from the Search Console' },
  text: {
    de: 'Die eingelesenen Linkberichte der Search Console, der neueste zuerst.',
    en: 'The link reports of the Search Console that were imported, the newest first.',
  },
  input: SourcesInput.pick({}),
  output: Imports,
  rest: { method: 'GET', path: '/backlinks/imports' },
  example: {},
  async run(call) {
    const { imports } = await linkInsightService(call.db).imports(call.actor, call.site.id)
    return {
      data: {
        imports: imports.map(({ day, importedAt, ...row }) => ({
          id: day,
          ...row,
          importedAt: instant(importedAt),
        })),
      },
      asOf: newest(imports.map(({ day }) => day)),
      source: 'search_console',
      link,
    }
  },
})
export const addImport = capability({
  id: 'backlinks.import',
  right: 'write',
  idempotent: true,
  title: { de: 'Linkbericht einlesen', en: 'Import a link report' },
  text: {
    de: 'Liest einen Linkbericht der Search Console ein. Ohne preview: false zählt es nur, was neu wäre.',
    en: 'Imports a link report of the Search Console. Without preview: false it only counts what would be new.',
  },
  input: ImportInput,
  output: ImportResult,
  rest: { method: 'POST', path: '/backlinks/imports' },
  example: {
    day: '2026-04-01',
    preview: false,
    sites: [{ domain: sample.linking, pages: 3, targets: 1 }],
  },
  async run(call, { day, preview = true, sites = [], links = [], pages = [] }) {
    if (!sites.length && !links.length && !pages.length) throw wrong('sites', 'required')
    if (day > call.today) throw wrong('day', 'too_big')
    const done = await backlinkService(call.db).importSearch(
      call.actor,
      call.site.id,
      programInput(SearchLinkImport, { date: day, preview, sites, links, pages }),
    )
    return {
      data: {
        day: done.date,
        saved: done.saved,
        domains: done.domains,
        added: done.added,
        known: done.known,
        sample: done.sample.map(({ domain, known }) => ({ domain, known })),
      },
      link,
    }
  },
})
const importKind = 'backlinks.import'
export const removeImport = capability({
  id: 'backlinks.delete_import',
  right: 'delete',
  title: { de: 'Import löschen', en: 'Delete an import' },
  text: {
    de: 'Legt einen Import für 30 Tage in den Papierkorb.',
    en: 'Moves an import to the trash for 30 days.',
  },
  input: ImportOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/backlinks/imports/{id}' },
  example: { id: sample.importRemovable },
  run: async (call, { id }) => ({ data: await toTrash(call, importKind, id) }),
})
export const restoreImport = capability({
  id: 'backlinks.restore_import',
  right: 'write',
  title: { de: 'Import zurückholen', en: 'Restore an import' },
  text: {
    de: 'Holt einen Import aus dem Papierkorb zurück.',
    en: 'Brings an import back from the trash.',
  },
  input: ImportOnly,
  output: Restored,
  rest: { method: 'POST', path: '/backlinks/imports/{id}/restore' },
  example: { id: sample.importTrashed },
  run: async (call, { id }) => ({ data: await fromTrash(call, importKind, id) }),
})

// ---------------------------------------------------------------- decisions
type Decision = Pick<z.output<typeof FlagDomains>, 'flag' | 'note'>
async function mark(call: Call, domains: string[], { flag, note }: Decision) {
  if (flag === undefined && note === undefined) throw wrong('flag', 'required')
  const { changed } = await linkInsightService(call.db).mark(call.actor, call.site.id, {
    domains,
    ...(flag && { flag: flag === 'none' ? null : flag }),
    ...(note !== undefined && { note }),
  })
  return { data: { changed }, link }
}
export const flagOne = capability({
  id: 'backlinks.flag_domain',
  right: 'write',
  idempotent: true,
  title: { de: 'Domain bewerten', en: 'Judge a domain' },
  text: {
    de: 'Merkt eine verlinkende Domain als wichtig oder ignoriert vor, mit Notiz.',
    en: 'Marks a linking domain as important or ignored, with a note.',
  },
  input: FlagDomain,
  output: Flagged,
  rest: { method: 'PATCH', path: '/backlinks/domains/{domain}' },
  example: { domain: sample.linking, flag: 'important' },
  run: (call, { domain, ...decision }) => mark(call, [domain], decision),
})
export const flagMany = capability({
  id: 'backlinks.flag_domains',
  right: 'write',
  idempotent: true,
  title: { de: 'Domains bewerten', en: 'Judge domains' },
  text: {
    de: 'Merkt bis zu 500 verlinkende Domains als wichtig oder ignoriert vor, mit Notiz.',
    en: 'Marks up to 500 linking domains as important or ignored, with a note.',
  },
  input: FlagDomains,
  output: Flagged,
  rest: { method: 'POST', path: '/backlinks/domains/bulk' },
  example: { domains: [sample.linking], flag: 'ignored', note: 'Verzeichnis' },
  run: (call, { domains, ...decision }) => mark(call, domains, decision),
})

// ---------------------------------------------------------------- do the links still exist
const verification = ({ counts, createdAt, finishedAt, ...check }: LinkCheck) => ({
  id: check.id,
  domain: check.domain,
  day: check.day,
  state: check.state,
  startedAt: instant(createdAt),
  finishedAt: finishedAt === null ? null : instant(finishedAt),
  total: counts.total,
  waiting: counts.open,
  present: counts.present,
  changed: counts.changed,
  gone: counts.gone,
  unknown: counts.unreachable,
})
export const verify = capability({
  id: 'backlinks.verify',
  right: 'run',
  additive: true,
  title: { de: 'Links prüfen', en: 'Check links' },
  text: {
    de: 'Öffnet die verlinkenden Seiten und prüft, ob die Links noch stehen. Kostenlos, höchstens 1.000 Links am Tag.',
    en: 'Opens the linking pages and checks whether the links still exist. Free, up to 1,000 links a day.',
  },
  input: VerifyInput,
  output: VerificationStarted,
  rest: { method: 'POST', path: '/backlinks/verifications', status: 202 },
  example: { domain, strongest: 10 },
  async run(call, { domain, links, strongest = 100, authorityMin }) {
    if (links && authorityMin !== undefined) throw wrong('authorityMin', 'only_strongest')
    const wanted = programInput(LinkCheckStart, {
      domain,
      selection: links
        ? { kind: 'links', links }
        : { kind: 'strongest', count: strongest, minAuthority: authorityMin },
    })
    try {
      const { check } = await linkCheckService(call.db).start(call.actor, call.site.id, wanted)
      return { data: { runId: check.id, verification: verification(check) }, link }
    } catch (error) {
      if (!(error instanceof Fault && error.code === 'not_found')) throw error
      return nothing(call, group, [domain ?? own(call)], ['links'])
    }
  },
})
export const verifications = capability({
  id: 'backlinks.verifications',
  right: 'read',
  title: { de: 'Linkprüfungen', en: 'Link checks' },
  text: {
    de: 'Die letzten 20 Prüfungen mit Ergebnis in Zahlen.',
    en: 'The last 20 checks with their result in numbers.',
  },
  input: SourcesInput.pick({}),
  output: Verifications,
  rest: { method: 'GET', path: '/backlinks/verifications' },
  example: {},
  async run(call) {
    const { checks } = await linkCheckService(call.db).list(call.actor, call.site.id)
    return {
      data: { verifications: checks.map(verification) },
      asOf: checks[0]?.createdAt,
      source: 'crawl',
      link,
    }
  },
})
// The page could not be judged. The link may well be there.
const resultOf = (state: LinkCheckRow['state']) =>
  state === 'unreachable' ? ('unknown' as const) : state
export const stateOf = (result: z.output<typeof VerificationInput>['result']) =>
  result === 'unknown' ? ('unreachable' as const) : result
export const verified = capability({
  id: 'backlinks.verification',
  right: 'read',
  paged: true,
  brief: ['from', 'to', 'result', 'reason'],
  title: { de: 'Ergebnis einer Linkprüfung', en: 'Result of a link check' },
  text: {
    de: 'Je Link: steht, geändert, weg oder unklar mit Grund.',
    en: 'Per link: present, changed, gone or unknown with the reason.',
  },
  input: VerificationInput,
  output: VerifiedLinks,
  rest: { method: 'GET', path: '/backlinks/verifications/{id}' },
  untrusted: ['items.from', 'items.anchor', 'items.now', 'items.to'],
  example: { id: sample.verification },
  async run(call, { id, result }) {
    const found = await linkCheckService(call.db).get(
      call.actor,
      call.site.id,
      programInput(LinkCheckQuery, { id, state: stateOf(result), ...paging(call) }),
    )
    return {
      data: {
        verification: verification(found.check),
        items: found.rows.map((row) => ({
          from: row.from,
          to: row.to,
          result: resultOf(row.state),
          reason: row.reason,
          status: row.status,
          changes: row.changes,
          anchor: row.anchor,
          now: row.now,
          checkedAt: row.checkedAt === null ? null : instant(row.checkedAt),
        })),
      },
      total: found.total,
      next: found.nextCursor,
      asOf: found.check.finishedAt ?? found.check.createdAt,
      source: 'crawl',
      link,
    }
  },
})
