import {
  Note,
  documentPage,
  noteStates,
  type KnowledgePage,
  type KnowledgeSelection,
  type KnowledgeSource,
  type DocumentInfo,
  type Index,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import { RequestError } from './api-response.ts'
import type { Locale, Translate } from './messages.ts'
import type { Entry } from './knowledge-data.ts'

export const categories = Note.shape.category.unwrap().options
export const chambers = Note.shape.chamber.unwrap().options
export const filterTypes = [...categories, 'unknown'] as const
export const filterScopes = [...chambers, 'unknown'] as const
export const checks = noteStates
const labels = {
  brand: 'knCompany',
  audience: 'knAudience',
  offer: 'knOffer',
  tone: 'knTone',
  goal: 'knGoal',
  decision: 'knDecision',
  fact: 'knFact',
  rule: 'knRule',
  other: 'knOther',
  client: 'knClient',
  competitor: 'knCompetitor',
  industry: 'knIndustry',
  unknown: 'knUnknown',
  ready: 'knReady',
  open: 'knOpen',
  upcoming: 'knUpcoming',
  expired: 'knExpired',
  missing: 'knMissing',
} as const

export function options<T extends keyof typeof labels>(items: readonly T[], t: Translate) {
  return items.map((value) => ({ value, label: t(labels[value]) }))
}
type Metadata = NonNullable<DocumentInfo['note']>
export function category(note?: Metadata) {
  return note?.category ? labels[note.category] : 'knNote'
}
export function chamber(row: DocumentInfo) {
  return row.kind === 'profile' ? 'client' : (row.note?.chamber ?? 'unknown')
}
export function scopeLabel(value: ReturnType<typeof chamber>) {
  return labels[value]
}
export function today() {
  return new Date().toISOString().slice(0, 10)
}
export function status(note: Metadata | undefined, day: string) {
  if (note?.validUntil && note.validUntil < day) return 'expired'
  if (note?.validFrom && note.validFrom > day) return 'upcoming'
  return note?.reviewed ? 'ready' : 'open'
}
export function available(row: DocumentInfo, day: string) {
  return row.kind === 'profile' || (row.kind === 'note' && status(row.note, day) === 'ready')
}
export function validity({ validFrom, validUntil }: Metadata, t: Translate, locale: Locale) {
  const format = (day: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day))
  if (validFrom && validUntil) return format(validFrom) + ' – ' + format(validUntil)
  if (validFrom) return t('knFrom', { day: format(validFrom) })
  if (validUntil) return t('knUntil', { day: format(validUntil) })
  return t('knTimeless')
}

export function readFilters(key?: string) {
  const [type, scope, state] = (key ?? '').split('.')
  return {
    type: filterTypes.find((v) => v === type) ?? '',
    scope: filterScopes.find((v) => v === scope) ?? '',
    state: checks.find((v) => v === state) ?? '',
  } as const
}
export type Filters = ReturnType<typeof readFilters>
export function filterKey({ type, scope, state }: Filters) {
  return type || scope || state ? [type, scope, state].join('.') : undefined
}
const normalize = (value: string) => value.normalize().trim().toLowerCase()
export function matches(row: DocumentInfo, filters: Filters, meta: string, day: string) {
  const { type, scope, state } = filters
  const { note } = row
  if (type && (row.kind === 'profile' ? 'brand' : (note?.category ?? 'unknown')) !== type) return false
  if (scope && chamber(row) !== scope) return false
  if (state === 'missing' && (row.kind !== 'note' || note?.origin)) return false
  if (state === 'open' && (row.kind !== 'note' || note?.reviewed)) return false
  if (state === 'ready' && !available(row, day)) return false
  if ((state === 'upcoming' || state === 'expired') && status(note, day) !== state) return false
  const query = normalize(meta)
  return (
    !query ||
    [note?.origin, ...(note?.tags ?? [])].some((value) => value && normalize(value).includes(query))
  )
}

export function sourceKey(group: Pick<KnowledgeSource, 'kind' | 'chamber' | 'origin'>) {
  return JSON.stringify([group.kind, group.chamber, group.origin])
}

// Only the expanded source and the page review need more than one page.
export async function collectNotes(
  workspaceId: string,
  fetchPage: (page: number) => Promise<Index>,
  page: number,
  full: boolean,
  expectedRevision?: number,
) {
  const rows = new Map<string, DocumentInfo>()
  let total: number | undefined
  let revision = expectedRevision
  for (let n = full ? 1 : page; n <= 5000; n++) {
    const data = await fetchPage(n)
    if (revision !== undefined && data.revision !== revision) throw new RequestError('conflict')
    revision = data.revision
    if (data.workspaceId !== workspaceId || (total !== undefined && total !== data.total))
      throw new Error('inconsistent_index')
    total = data.total
    for (const row of data.items) {
      if (row.kind !== 'note' || row.workspaceId !== workspaceId || rows.has(row.id))
        throw new Error('invalid_index')
      rows.set(row.id, row)
    }
    if (!full || rows.size === total) return { ...data, items: [...rows.values()], total }
    if (data.items.length !== documentPage || rows.size > total) break
  }
  throw new Error('incomplete_index')
}

// Keep complete results private until every page has passed the same checks.
export async function selectedEntries(
  workspaceId: DocumentInfo['workspaceId'],
  selection: DocumentInfo[],
  fetchPage: (query: KnowledgeSelection, signal: AbortSignal) => Promise<KnowledgePage>,
  signal: AbortSignal,
  expectedRevision?: number,
) {
  const entries: Entry[] = []
  let revision = expectedRevision
  const day = today()
  if (!selection.length || new Set(selection.map((row) => row.id)).size !== selection.length)
    throw new RequestError('conflict')
  for (let i = 0; i < selection.length; i += documentPage) {
    signal.throwIfAborted()
    const batch = selection.slice(i, i + documentPage)
    const references = batch.map<KnowledgeSelection['entries'][number]>((row) => {
      const { id, kind, version } = row
      if (
        row.workspaceId !== workspaceId ||
        (kind !== 'note' && kind !== 'profile') ||
        !available(row, day)
      )
        throw new RequestError('conflict')
      return { id, kind, version, chamber: chamber(row) }
    })
    const page = await fetchPage({ workspaceId, revision, entries: references }, signal)
    signal.throwIfAborted()
    if (
      page.workspaceId !== workspaceId ||
      page.entries.length !== batch.length ||
      (revision !== undefined && revision !== page.revision) ||
      day !== today()
    )
      throw new RequestError('conflict')
    revision = page.revision
    for (const [index, item] of batch.entries()) {
      const doc = page.entries[index]
      if (!doc || !currentEntry(item, doc, day)) throw new RequestError('conflict')
      entries.push(doc)
    }
  }
  return entries
}

export function currentEntry(item: DocumentInfo, doc: Stored, day: string): doc is Entry {
  return (
    item.workspaceId === doc.workspaceId &&
    item.id === doc.id &&
    item.version === doc.version &&
    item.kind === doc.kind &&
    doc.body.kind === doc.kind &&
    available(item, day) &&
    (doc.body.kind === 'profile' ||
      (doc.body.kind === 'note' &&
        item.note?.chamber === doc.body.chamber &&
        status(doc.body, day) === 'ready'))
  )
}

export function briefing(domain: string, entries: Entry[], t: Translate, locale: Locale) {
  const sections = [t('knContextTitle', { domain })]
  for (const scope of filterScopes) {
    const group = entries.filter(
      ({ body }) => (body.kind === 'profile' ? 'client' : (body.chamber ?? 'unknown')) === scope,
    )
    if (!group.length) continue
    sections.push(t(scopeLabel(scope)).toLocaleUpperCase(locale))
    for (const { body, title, version } of group) {
      const content =
        body.kind === 'profile'
          ? [
              t('knBrand') + ' · ' + body.brand,
              t('knAudience') + ' · ' + body.audience,
              t('knOffer') + ' · ' + body.offer,
              ...(body.tone ? [t('knTone') + ' · ' + body.tone] : []),
            ]
          : [
              t(category(body)) + ' · ' + validity(body, t, locale),
              t('source') + ' · ' + (body.origin ?? t('knNoSource')),
              ...(body.tags.length ? [t('knTags') + ' · ' + body.tags.join(', ')] : []),
              body.content,
            ]
      sections.push([title + ' · ' + t('docVersion', { number: version + 1 }), ...content].join('\n'))
    }
  }
  return sections.join('\n\n')
}
