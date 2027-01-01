import { trackingDevices } from '@crawlfoundry/contracts/settings'
import {
  BulkKeywords,
  BulkResult,
  Comparison,
  ContentRankings,
  ComparisonQuery,
  CreateListInput,
  DeleteListResult,
  DeleteSavedViewResult,
  KeywordId,
  Filter,
  ImportKeywords,
  KeywordList,
  KeywordLists,
  KeywordMatrix,
  KeywordMatrixQuery,
  ListId,
  ListMutationResult,
  ModifyKeywords,
  AddReading,
  MutationResult,
  normalize,
  KeywordLookup,
  KeywordMatches,
  KeywordResultsQuery,
  KeywordResults,
  Library,
  Detail,
  importLimit,
  tagLimit,
  SavedView,
  SavedViewId,
  SavedViewMutationResult,
  SavedViews,
  SaveViewInput,
  UpdateListInput,
  type Keyword,
  type Reading,
  type ReadingInput,
  type ImportResult,
  RefusedEntry,
} from '@crawlfoundry/contracts/keywords'
import { UrlInput } from '@crawlfoundry/contracts/reader'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  keywords,
  evidence,
  localVolume,
  auditQueries,
  changed,
  settings,
  modules,
  trash,
  type Database,
  type Principal,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { questionOfKeyword } from './question-links.ts'
import { placeOf } from './market-places.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export type LibraryQuery =
  Filter | { kind: 'lists' } | { kind: 'matrix'; input: KeywordMatrixQuery } | { kind: 'views' }

export function library(db: Database, actor: Principal, id: WorkspaceId, query: Filter): Promise<Library>
export function library(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: { kind: 'lists' },
): Promise<KeywordLists>
export function library(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: { kind: 'matrix'; input: KeywordMatrixQuery },
): Promise<KeywordMatrix>
export function library(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: { kind: 'views' },
): Promise<SavedViews>
export function library(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: LibraryQuery,
): Promise<Library | KeywordLists | KeywordMatrix | SavedViews> {
  if ('kind' in query) {
    if (query.kind === 'lists')
      return moduleQuery('keywords', db, actor, id, KeywordLists, async (tx, s) => ({
        workspaceId: s.site,
        lists: await keywords.lists(tx, s),
      }))
    if (query.kind === 'views')
      return moduleQuery('keywords', db, actor, id, SavedViews, async (tx, s) => ({
        workspaceId: s.site,
        views: await keywords.savedViews(tx, s),
      }))
    const parsed = KeywordMatrixQuery.parse(query.input)
    return moduleQuery('keywords', db, actor, id, KeywordMatrix, (tx, s) =>
      keywords.matrix(tx, s, parsed),
    )
  }
  const filter = Filter.parse(query)
  return moduleQuery('keywords', db, actor, id, Library, async (tx, s) => {
    const { local, ...result } = await keywords.library(tx, s, filter)
    if (!local || filter.place === undefined || !filter.market) return result
    const town = await localVolume.townOf(tx, filter.market, filter.place)
    const place = town ? placeOf(town) : null
    return { ...result, local: { ...local, place, retired: town?.retired ?? true } }
  })
}
export function lookupKeywords(db: Database, actor: Principal, id: WorkspaceId, input: KeywordLookup) {
  const query = KeywordLookup.parse(input)
  return moduleQuery('keywords', db, actor, id, KeywordMatches, async (tx, s) => {
    const entries = await keywords.existing(tx, s, query, query.phrases)
    const matches = new Map(entries.map((k) => [normalize(k.phrase), k]))
    const found = query.phrases.map((phrase) => matches.get(normalize(phrase)))
    return {
      workspaceId: s.site,
      ids: found.map((k) => k?.id ?? null),
      tracked: found.map((k) => k?.tracked ?? false),
    }
  })
}
export async function contentRankings(db: Database, actor: Principal, input: UrlInput, since?: number) {
  const target = UrlInput.parse(input)
  const { workspaceId, auditId, urlId } = target
  let expiresAt = 0
  const result = await moduleQuery(
    ['content', 'keywords'],
    db,
    actor,
    workspaceId,
    ContentRankings,
    async (tx, s) => {
      const [run] = await auditQueries.runIndex(tx, s, auditId)
      if (!run || run.summary.source === 'sample') throw new Fault('not_found')
      if (!run.available || run.expiresAt <= Date.now()) throw new Fault('detail_expired')
      expiresAt = run.expiresAt
      const page = (await evidence.detail(tx, s, auditId, { urlId }))?.pages[0]
      if (!page || page.urlId !== urlId) return undefined
      const { origin } = await evidence.origin(tx, s)
      const url = new URL(page.path, origin ?? 'https://' + s.domain)
      if (url.hostname !== s.domain) throw new Fault('conflict')
      return { ...target, ...(await keywords.rankingsForPage(tx, s, url.href, since)) }
    },
  )
  if (expiresAt <= Date.now()) throw new Fault('detail_expired')
  return result
}
export function keyword(db: Database, actor: Principal, id: WorkspaceId, term: KeywordId) {
  return moduleQuery('keywords', db, actor, id, Detail, async (tx, s) => {
    const found = await keywords.detail(tx, s, KeywordId.parse(term))
    if (!found || actor.kind === 'own_agent' || actor.kind === 'chat') return found
    return { ...found, ...(await questionOfKeyword(tx, s, found.entry)) }
  })
}

export function keywordResults(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  query: KeywordResultsQuery,
) {
  return moduleQuery('keywords', db, actor, id, KeywordResults, (tx, s) =>
    keywords.results(tx, s, KeywordResultsQuery.parse(query)),
  )
}

function include(entry: Keyword, list: string) {
  if (entry.lists.includes(list)) return false
  if (entry.lists.length >= 20) throw new Fault('limit_reached')
  entry.lists.push(list)
  return true
}
function track(entry: Keyword, enabled: boolean) {
  if (entry.tracked === enabled) return false
  entry.tracked = enabled
  return true
}
// Adds what an import brings to a saved keyword and tells whether it changed.
function merge(entry: Keyword, request: ImportKeywords, topic: string | null) {
  let dirty = false
  if (request.list && include(entry, request.list)) dirty = true
  if (request.tracked && track(entry, true)) dirty = true
  const tags = entry.tags ?? []
  const extra = (request.tags ?? []).filter((tag) => !tags.includes(tag))
  if (extra.length) {
    if (tags.length + extra.length > tagLimit) throw new Fault('limit_reached')
    entry.tags = [...tags, ...extra]
    dirty = true
  }
  if (!entry.topic && topic) {
    entry.topic = topic
    dirty = true
  }
  return dirty
}
function apply(entry: Keyword, change: ModifyKeywords['change']): boolean {
  switch (change.type) {
    case 'plan': {
      const { topic, targetPage, priority, status, note } = change
      const changed = [
        topic !== undefined && apply(entry, { type: 'topic', topic }),
        targetPage !== undefined && apply(entry, { type: 'targetPage', targetPage }),
        priority !== undefined && apply(entry, { type: 'priority', priority }),
        status !== undefined && apply(entry, { type: 'status', status }),
        note !== undefined && describe(entry, note),
      ]
      return changed.includes(true)
    }
    case 'add':
      return include(entry, change.list)
    case 'remove': {
      if (!entry.lists.includes(change.list)) return false
      entry.lists = entry.lists.filter((l) => l !== change.list)
      return true
    }
    case 'topic':
      if (entry.topic === change.topic) return false
      entry.topic = change.topic
      return true
    case 'targetPage': {
      const current = entry.targetPage ?? null
      if (current === change.targetPage) return false
      entry.targetPage = change.targetPage
      return true
    }
    case 'priority': {
      const current = entry.priority ?? null
      if (current === change.priority) return false
      entry.priority = change.priority
      return true
    }
    case 'status':
      if ((entry.status ?? 'backlog') === change.status) return false
      entry.status = change.status
      return true
    case 'tag': {
      const tags = entry.tags ?? []
      if (tags.includes(change.tag)) return false
      if (tags.length >= tagLimit) throw new Fault('limit_reached')
      entry.tags = [...tags, change.tag]
      return true
    }
    case 'untag': {
      const tags = entry.tags ?? []
      if (!tags.includes(change.tag)) return false
      entry.tags = tags.filter((tag) => tag !== change.tag)
      return true
    }
    case 'track':
      return track(entry, change.enabled)
    case 'delete':
      return false
  }
}

function describe(entry: Keyword, note: string | null) {
  if ((entry.note ?? null) === note) return false
  entry.note = note
  return true
}
export function ownPage(domain: string, url: string) {
  const host = new URL(url).hostname
  return host === domain || host.endsWith('.' + domain)
}
export function bestOrganic(domain: string, reading: Pick<Reading, 'kind' | 'value'>) {
  if (reading.kind !== 'serp' || !('results' in reading.value)) return undefined
  return reading.value.results.find((hit) => hit.organic !== null && ownPage(domain, hit.url))
}
function dated(reading: ReadingInput, now: number) {
  if (reading.observedAt > now) throw new Fault('invalid_request')
  if (
    reading.kind === 'metrics' &&
    reading.value.trend.some((month) => Date.parse(month.month) > reading.observedAt)
  )
    throw new Fault('invalid_request')
}
async function save(tx: Tx, s: Scope, term: Keyword, now: number) {
  if (!(await keywords.replace(tx, s, term, now))) throw new Fault('conflict')
}
function refusal(error: unknown) {
  const reason = error instanceof Fault ? RefusedEntry.shape.reason.safeParse(error.code) : undefined
  if (!reason?.success) throw error
  return reason.data
}
// Into the trash. The kinds are registered in keyword_trash.sql.
async function discard(tx: Tx, s: Scope, kind: string, item: string) {
  const entry = await trash.put(tx, s, kind, item)
  if ('error' in entry) throw new Fault(entry.error)
}
async function complete(tx: Tx, s: Scope, ids: KeywordId[], count: number, trash?: string) {
  await modules.ensure(tx, s, 'keywords')
  if (count) await changed(tx, s.site)
  return MutationResult.parse({
    workspaceId: s.site,
    ids,
    changed: count,
    costCents: 0,
    ...(trash && { trash }),
  })
}

export const importKeywords = async (
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ImportKeywords,
) => (await addKeywords(db, actor, site, input)).result

type NewKeywords = Omit<ImportKeywords, 'device' | 'location'> & {
  device?: ImportKeywords['device'] | 'both' | undefined
  location?: string | null | undefined
}
// Both devices share the same admission and transaction. Each import keeps its own limits.
export function addKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: NewKeywords,
): Promise<{ result: ImportResult; added: number }> {
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const defaults =
      input.device === undefined || input.location === undefined
        ? await settings.trackingDefaults(tx, s.site)
        : undefined
    const location = input.location === undefined ? defaults?.place : input.location
    const devices = trackingDevices(input.device ?? defaults?.device ?? 'desktop')
    const save = (device: ImportKeywords['device']) =>
      saveImport(tx, s, ImportKeywords.parse({ ...input, location, device }))
    const first = await save(devices[0] ?? 'desktop')
    if (!devices[1]) return first
    const second = await save(devices[1])
    return {
      added: first.added + second.added,
      result: {
        ...first.result,
        ids: [...first.result.ids, ...second.result.ids],
        changed: first.result.changed + second.result.changed,
        refused: [...(first.result.refused ?? []), ...(second.result.refused ?? [])],
      },
    }
  })
}

async function saveImport(tx: Tx, s: Scope, request: ImportKeywords) {
  const now = Date.now()
  if (request.tags && (await keywords.ensureTags(tx, s, request.tags, now)) === 'limit_reached')
    throw new Fault('limit_reached')
  if (request.status && !(await keywords.stageExists(tx, s, request.status)))
    throw new Fault('invalid_request')
  if (request.list) {
    const ensured = await keywords.ensureManualList(tx, s, request.list, now)
    if (ensured === 'smart_conflict') throw new Fault('conflict')
    if (ensured === 'limit_reached') throw new Fault('limit_reached')
  }
  if (!request.skipRefused) return storeEntries(tx, s, request, now)
  // A recall also changes the original trash entry. Roll back the batch if a recalled row failed.
  const retry = new Fault('conflict')
  const skipped = new Map<number, RefusedEntry>()
  try {
    return await tx.transaction((nested) => storeEntries(nested, s, request, now, skipped, retry))
  } catch (error) {
    if (error !== retry) throw error
    return storeEntries(tx, s, request, now, skipped)
  }
}

// The same keywords on the other device. They are saved like any import, so every limit and
// what the device already has count as usual. Nothing of the selected rows changes.
async function watchOn(tx: Tx, s: Scope, rows: Keyword[], device: Keyword['device']) {
  const ids = new Set<KeywordId>()
  let count = 0
  const groups = Map.groupBy(
    rows.filter((row) => row.device !== device),
    ({ market, language, engine, location, lists, tags }) =>
      JSON.stringify([market, language, engine, location, lists, tags]),
  )
  for (const group of groups.values())
    for (let at = 0; at < group.length; at += importLimit) {
      const part = group.slice(at, at + importLimit)
      const [first] = part
      if (!first) continue
      const { market, language, engine, location, lists, tags } = first
      // An import joins one list.
      for (const [index, list] of (lists.length ? lists : [null]).entries()) {
        const { result } = await saveImport(
          tx,
          s,
          ImportKeywords.parse({
            ...{ market, language, engine, location, device, list },
            ...{ tags, tracked: true, source: 'manual', maximumCents: 0 },
            entries: part.map(({ phrase, topic }) => ({ phrase, topic })),
          }),
        )
        for (const id of result.ids) ids.add(id)
        if (!index) count += result.changed
      }
    }
  return BulkResult.parse({ workspaceId: s.site, ids: [...ids], changed: count, costCents: 0 })
}

async function storeEntries(
  tx: Tx,
  s: Scope,
  request: ImportKeywords,
  now: number,
  skipped = new Map<number, RefusedEntry>(),
  retry?: Fault,
) {
  const phrases = request.entries.flatMap((e, i) => (skipped.has(i) ? [] : [e.phrase]))
  const recalled = await keywords.recall(tx, s, request, phrases)
  const current = await keywords.existing(tx, s, request, phrases)
  const lookup = new Map(current.map((k) => [normalize(k.phrase), k]))
  const refused = [...skipped.values()]
  // An entry is decided before anything of it is written, so it can be left
  // out alone. Its phrase occurs only once in the request.
  const accepted = request.entries.flatMap((entry, index) => {
    if (skipped.has(index)) return []
    const term = lookup.get(normalize(entry.phrase))
    try {
      if (entry.metrics) dated(entry.metrics, now)
      const dirty = !term || merge(term, request, entry.topic) || recalled.has(term.id)
      return [{ index, entry, term, dirty }]
    } catch (error) {
      refused.push({ index, reason: refusal(error) })
      return []
    }
  })
  const fresh = accepted.filter((e) => !e.term)
  const added = await keywords.add(
    tx,
    s,
    request,
    fresh.map((e) => e.entry),
    now,
  )
  const created = new Map(fresh.map((e, i) => [e.index, added[i]]))
  const known = accepted.map((e) => ({
    ...e,
    id: KeywordId.parse(e.term?.id ?? created.get(e.index)),
  }))
  const measured = known.flatMap(({ index, id, entry: { phrase, metrics } }) =>
    metrics ? [{ index, id, phrase, reading: metrics }] : [],
  )
  const recorded = await keywords.record(tx, s, measured)
  const readings = new Map(measured.map((e, i) => [e.index, recorded[i]]))
  const changes = known.flatMap(({ index, term, dirty }) => {
    const reading = readings.get(index)
    return term && reading !== 'conflict' && (dirty || reading === 'stored') ? [term] : []
  })
  const saved = await keywords.replaceBatch(tx, s, changes, now)
  const lost = new Set(changes.flatMap((term) => (saved.has(term.id) ? [] : [term.id])))
  const ids: KeywordId[] = []
  for (const { index, id } of known)
    if (readings.get(index) === 'conflict' || lost.has(id)) refused.push({ index, reason: 'conflict' })
    else ids.push(id)
  refused.sort((a, b) => a.index - b.index)
  if (refused[0] && !request.skipRefused) throw new Fault(refused[0].reason)
  const count = fresh.length + saved.size
  const back = changes.flatMap(({ id, version }) =>
    recalled.has(id) && saved.has(id) ? [{ id, version: version + 1 }] : [],
  )
  if (back.length !== recalled.size) {
    if (!retry) throw new Fault('conflict')
    for (const row of refused) skipped.set(row.index, row)
    throw retry
  }
  const result = {
    ...(await complete(tx, s, ids, count)),
    ...(request.skipRefused && { refused }),
    ...(back.length > 0 && { recalled: back }),
  }
  return { result, added: fresh.length }
}
export type KeywordAction =
  | ModifyKeywords
  | { kind: 'bulk'; input: BulkKeywords }
  | { kind: 'createList'; input: CreateListInput }
  | { kind: 'updateList'; id: ListId; input: UpdateListInput }
  | { kind: 'deleteList'; id: ListId }
  | { kind: 'createView'; input: SaveViewInput }
  | { kind: 'updateView'; id: SavedViewId; input: SaveViewInput }
  | { kind: 'deleteView'; id: SavedViewId }

async function ensureManualForChange(tx: Tx, s: Scope, change: ModifyKeywords['change'], now: number) {
  // A keyword only moves into a board column of its own website.
  const status = change.type === 'status' || change.type === 'plan' ? change.status : undefined
  if (status !== undefined && !(await keywords.stageExists(tx, s, status)))
    throw new Fault('invalid_request')
  if (change.type === 'tag' && (await keywords.ensureTags(tx, s, [change.tag], now)) === 'limit_reached')
    throw new Fault('limit_reached')
  if (change.type !== 'add') return
  const ensured = await keywords.ensureManualList(tx, s, change.list, now)
  if (ensured === 'smart_conflict') throw new Fault('conflict')
  if (ensured === 'limit_reached') throw new Fault('limit_reached')
}
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ModifyKeywords,
): Promise<MutationResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: { kind: 'bulk'; input: BulkKeywords },
): Promise<BulkResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input:
    | { kind: 'createList'; input: CreateListInput }
    | { kind: 'updateList'; id: ListId; input: UpdateListInput },
): Promise<ListMutationResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: { kind: 'deleteList'; id: ListId },
): Promise<DeleteListResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input:
    | { kind: 'createView'; input: SaveViewInput }
    | { kind: 'updateView'; id: SavedViewId; input: SaveViewInput },
): Promise<SavedViewMutationResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: { kind: 'deleteView'; id: SavedViewId },
): Promise<DeleteSavedViewResult>
export function modifyKeywords(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: KeywordAction,
): Promise<
  | MutationResult
  | BulkResult
  | ListMutationResult
  | DeleteListResult
  | SavedViewMutationResult
  | DeleteSavedViewResult
> {
  if ('kind' in input) {
    return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
      const now = Date.now()
      await modules.ensure(tx, s, 'keywords')
      switch (input.kind) {
        case 'bulk': {
          const req = BulkKeywords.parse(input.input)
          if (req.change.type === 'delete' && !(await settings.preferences(tx, s)).canManage)
            throw new Fault('forbidden')
          if (req.change.type !== 'watchOn') await ensureManualForChange(tx, s, req.change, now)
          const selected = await keywords.bulkSelect(tx, s, req.selection)
          const expected = req.selection.kind === 'filter' ? req.selection.expectedCount : undefined
          if (
            expected !== undefined &&
            (selected.status === 'limit_reached' || selected.rows.length !== expected)
          )
            throw new Fault('conflict')
          if (selected.status === 'limit_reached') throw new Fault('limit_reached')
          if (req.selection.kind === 'ids' && selected.rows.length !== req.selection.ids.length)
            throw new Fault('not_found')
          const rows = selected.rows
          if (req.change.type === 'watchOn') return await watchOn(tx, s, rows, req.change.device)
          let count = 0
          let affectedIds: KeywordId[] = []
          let entry: string | undefined
          if (req.change.type === 'delete') {
            if (rows.length > 0) {
              const allIds = rows.map((r) => r.id)
              entry = await keywords.remove(tx, s, allIds)
              if (!entry) throw new Fault('conflict')
              count = allIds.length
              affectedIds = allIds.slice(0, importLimit)
            }
          } else {
            const { change } = req
            const dirty = rows.filter((row) => apply(row, change))
            if (dirty.length > 0) {
              const saved = await keywords.replaceBatch(tx, s, dirty, now)
              if (saved.size !== dirty.length) throw new Fault('conflict')
              count = dirty.length
              affectedIds = dirty.slice(0, importLimit).map((r) => r.id)
            }
          }
          if (count) await changed(tx, s.site)
          return BulkResult.parse({
            workspaceId: s.site,
            ids: affectedIds,
            changed: count,
            costCents: 0,
            ...(entry && { trash: entry }),
          })
        }
        case 'createList': {
          const req = CreateListInput.parse(input.input)
          const created = await keywords.createList(tx, s, req, now)
          if (created.status === 'limit_reached') throw new Fault('limit_reached')
          if (created.status === 'conflict') throw new Fault('duplicate')
          await changed(tx, s.site)
          return ListMutationResult.parse({ workspaceId: s.site, list: KeywordList.parse(created.list) })
        }
        case 'updateList': {
          const id = ListId.parse(input.id)
          const req = UpdateListInput.parse(input.input)
          const updated = await keywords.updateList(tx, s, id, req, now)
          if (updated.status === 'not_found') throw new Fault('not_found')
          if (updated.status === 'invalid') throw new Fault('invalid_request')
          if (updated.status === 'conflict') throw new Fault('duplicate')
          await changed(tx, s.site)
          return ListMutationResult.parse({ workspaceId: s.site, list: KeywordList.parse(updated.list) })
        }
        case 'deleteList': {
          if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
          const id = ListId.parse(input.id)
          await discard(tx, s, 'keywords.list', id)
          await changed(tx, s.site)
          return DeleteListResult.parse({ workspaceId: s.site, id, deleted: true })
        }
        case 'createView': {
          const req = SaveViewInput.parse(input.input)
          const created = await keywords.createSavedView(tx, s, req, now)
          if (created.status === 'limit_reached') throw new Fault('limit_reached')
          if (created.status === 'conflict') throw new Fault('duplicate')
          await changed(tx, s.site)
          return SavedViewMutationResult.parse({
            workspaceId: s.site,
            view: SavedView.parse(created.view),
          })
        }
        case 'updateView': {
          const id = SavedViewId.parse(input.id)
          const req = SaveViewInput.parse(input.input)
          const updated = await keywords.updateSavedView(tx, s, id, req, now)
          if (updated.status === 'not_found') throw new Fault('not_found')
          if (updated.status === 'conflict') throw new Fault('duplicate')
          await changed(tx, s.site)
          return SavedViewMutationResult.parse({
            workspaceId: s.site,
            view: SavedView.parse(updated.view),
          })
        }
        case 'deleteView': {
          const id = SavedViewId.parse(input.id)
          await discard(tx, s, 'keywords.view', id)
          await changed(tx, s.site)
          return DeleteSavedViewResult.parse({ workspaceId: s.site, id, deleted: true })
        }
      }
    })
  }
  const { targets, change } = ModifyKeywords.parse(input)
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const ids = targets.map((t) => t.id)
    const rows = await keywords.selected(tx, s, ids)
    if (rows.length !== targets.length) throw new Fault('not_found')
    if (rows.some((row) => targets.find((t) => t.id === row.id)?.version !== row.version))
      throw new Fault('conflict')
    let count: number
    let entry: string | undefined
    if (change.type === 'delete') {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      entry = await keywords.remove(tx, s, ids)
      if (!entry) throw new Fault('conflict')
      count = ids.length
    } else {
      const now = Date.now()
      await ensureManualForChange(tx, s, change, now)
      const dirty = rows.filter((row) => apply(row, change))
      const saved = await keywords.replaceBatch(tx, s, dirty, now)
      if (saved.size !== dirty.length) throw new Fault('conflict')
      count = dirty.length
    }
    return complete(tx, s, ids, count, entry)
  })
}
export function addReading(db: Database, actor: Principal, workspace: WorkspaceId, input: AddReading) {
  const { id, reading } = AddReading.parse(input)
  return moduleCommand('keywords', db, actor, workspace, async (tx, s) => {
    const [entry] = await keywords.selected(tx, s, [id])
    if (!entry) throw new Fault('not_found')
    const now = Date.now()
    dated(reading, now)
    const best = bestOrganic(s.domain, reading)
    const [result] = await keywords.record(tx, s, [{ id, phrase: entry.phrase, reading, best }])
    if (result === 'conflict') throw new Fault('conflict')
    const stored = result === 'stored'
    if (stored) await save(tx, s, entry, now)
    return complete(tx, s, [id], stored ? 1 : 0)
  })
}

export function comparison(db: Database, actor: Principal, id: WorkspaceId, input: ComparisonQuery) {
  const query = ComparisonQuery.parse(input)
  return moduleQuery(['competition', 'keywords'], db, actor, id, Comparison, async (tx, s) => {
    if (query.domains.includes(s.domain))
      throw new Fault('invalid_request', { fields: [{ path: 'domains', issue: 'own_domain' }] })
    const domains = [s.domain, ...query.domains]
    const { rows, total } = await keywords.snapshots(tx, s, query)
    const suggestions = new Map<string, number>()
    function project(reading: (typeof rows)[number]['readings'][number]) {
      const { observedAt, source, value } = reading
      const hits = domains.map((domain) => bestOrganic(domain, reading))
      return {
        observedAt,
        source,
        depth: value.depth,
        ranks: hits.map((hit) => hit?.organic ?? null),
        ...(value.unknown && { observed: hits.map(Boolean) }),
        urls: hits.map((hit) => (hit && !hit.cut ? hit.url : null)),
        absolute: hits.map((hit) => hit?.absolute ?? null),
      }
    }
    const result = rows.map(({ readings, stats, ...term }) => {
      const [latest, prior] = readings
      if (!latest) throw new Fault('conflict')
      const hosts = new Set<string>()
      const current = project(latest)
      for (const hit of latest.value.results) {
        if (hit.organic === null) continue
        const host = new URL(hit.url).hostname
        if (!domains.some((d) => host === d || host.endsWith('.' + d))) hosts.add(host)
      }
      for (const host of hosts) suggestions.set(host, (suggestions.get(host) ?? 0) + 1)
      return { ...term, ...(stats && { stats }), latest: current, prior: prior ? project(prior) : null }
    })
    return {
      workspaceId: s.site,
      domains,
      rows: result,
      total,
      suggestions: [...suggestions]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, 12)
        .map(([domain]) => {
          // Use the same subdomain rule as an explicit competitor comparison.
          const counts = { domain, keywords: 0, shared: 0, ahead: 0, behind: 0 }
          for (const [index, entry] of rows.entries()) {
            const latest = entry.readings[0]
            if (!latest) continue
            const other = bestOrganic(domain, latest)?.organic
            if (!other) continue
            counts.keywords++
            const mine = result[index]?.latest.ranks[0]
            if (!mine) continue
            counts.shared++
            if (mine < other) counts.ahead++
            if (mine > other) counts.behind++
          }
          return counts
        })
        .sort((a, b) => b.keywords - a.keywords || a.domain.localeCompare(b.domain)),
    }
  })
}
