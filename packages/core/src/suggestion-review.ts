import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { openWorkLimit } from '@crawlfoundry/contracts/evidence'
import {
  ReviewArchive,
  ReviewChoice,
  ReviewCount,
  ReviewList,
  ReviewResult,
  TaskSuggestion,
} from '@crawlfoundry/contracts/task-work'
import {
  evidence,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault, workspaceQuery } from './access.ts'
import { actionContext, recommendations, reviewedData, suggestionPage } from './action-evidence.ts'
import { optional } from './content.ts'
import { auditSuggestions } from './audit-suggestions.ts'
import { findingWords, type FindingReaders } from './finding-words.ts'
import { keywordView } from './keyword-orders.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { auditCard, dataCard, type Candidate } from './review-cards.ts'
import { suggestionWords, type SuggestionReaders } from './suggestion-words.ts'
import { selected } from './selected-work.ts'

type Readers = FindingReaders & SuggestionReaders
const readersOf = (actor: Principal): Readers => ({ audit: actor, search: actor, rankings: actor })
const selection = ({ card, item }: Candidate): taskWork.ReviewSelection => ({
  ref: card.ref,
  action: card.action,
  finding: item.finding,
  ...('ref' in item && { original: item.ref, checkedAt: item.checkedAt }),
  ...('cluster' in item &&
    item.cluster &&
    item.related && {
      cluster: item.cluster,
      related: item.related.map((page) => page.finding.urlId),
    }),
})
const version = z.strictObject({ revision: z.int(), stamp: z.string() })
const Snapshot = ReviewList.extend({ ...version.shape, data: z.array(TaskSuggestion) })

async function scan(db: Database, actor: Principal, site: WorkspaceId, readers: Readers) {
  const before = await moduleQuery('agents', db, actor, site, version, (_, s) =>
    Promise.resolve({ revision: s.revision, stamp: s.stamp }),
  )
  const audit = await auditSuggestions(db, actor, readers.audit, site, true)
  const found =
    'items' in audit ? audit.items.map((item) => ({ card: auditCard(item, audit.checkedAt), item })) : []
  const result = await moduleQuery('agents', db, actor, site, Snapshot, async (tx, s) => {
    if (s.stamp !== before.stamp) throw new Fault('forbidden')
    if (s.revision !== before.revision) throw new Fault('conflict')
    const context = await actionContext(tx, s)
    const raw = await taskWork.suggestions(tx, s)
    const { suggestions: data, held } = await reviewedData(tx, s, context, raw)
    const ranked = data.filter(({ finding }) => finding.source === 'ranking').map(({ ref }) => ref)
    const linked = data.flatMap(({ finding }) => (finding.source === 'link' ? [finding.url] : []))
    const weeks = ranked.length ? await taskWork.reviewWeeks(tx, s, ranked) : undefined
    const sites = linked.length ? await taskWork.reviewWebsites(tx, s, linked) : undefined
    const urls = data.flatMap((item) => {
      const url = suggestionPage(item)
      return url ? [url] : []
    })
    const pages =
      context.searchAt && urls.length
        ? await optional(tx, s, 'googleSearch', (part) => taskWork.reviewPageWeeks(part, s, urls))
        : undefined
    const items = data.map((item) => {
      const f = item.finding
      const websites = f.source === 'link' ? sites?.[f.url] : undefined
      const url = suggestionPage(item)
      const pageWeeks = url ? pages?.value[url] : undefined
      return dataCard(item, context, {
        ...(pageWeeks && { pageWeeks }),
        ...(weeks?.[item.ref] && { weeks: weeks[item.ref] }),
        ...(websites && { websites }),
      })
    })
    const stats = await taskWork.reviewSources(tx, s)
    const reasons = [...held, ...('held' in audit ? audit.held : [])]
    const counts = new Map<(typeof reasons)[number], number>()
    for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1)
    for (const reason of ['unconfirmed', 'unverified', 'stale'] as const) {
      if (stats.held[reason]) counts.set(reason, (counts.get(reason) ?? 0) + stats.held[reason])
    }
    return {
      data,
      ...('held' in audit && audit.held.includes('unverified') && { needsAudit: true }),
      revision: s.revision,
      stamp: s.stamp,
      items: [...items, ...found.map(({ card }) => card)].map((card) => ({
        ...card,
        ref: digest(JSON.stringify([s.org, s.customer, s.site, card.ref])),
      })),
      held: [...counts].map(([reason, count]) => ({ reason, count })),
      sources: [...stats.sources, ...(context.sources ?? [])],
    }
  })
  const { data, revision, stamp, ...list } = result
  const candidates: Candidate[] = [...data, ...found.map(({ item }) => item)].map((item, i) => {
    const card = list.items[i]
    if (!card) throw new Error('Review card missing')
    return { item, card }
  })
  return { candidates, revision, stamp, list }
}

export async function reviewSuggestions(
  base: Database,
  actor: Principal,
  id: WorkspaceId,
  readers = readersOf(actor),
) {
  const site = WorkspaceId.parse(id)
  const db = keywordView(base)
  const read = async () => {
    const { candidates, revision, stamp, list } = await scan(db, actor, site, readers)
    // The cache has no tasks or decisions. A reader can refresh only their own observation.
    const recorded = await workspaceQuery(
      { ...db, read: db.write },
      actor,
      site,
      z.boolean(),
      (tx, s) => {
        if (s.stamp !== stamp) throw new Fault('forbidden')
        return taskWork.reviewObserve(tx, s, revision, candidates.map(selection))
      },
    )
    if (!recorded) throw new Fault('conflict')
    return list
  }
  // Something else was saved on the website while the list was read. Reading again is free.
  for (let left = 2; ; left--)
    try {
      return await read()
    } catch (error) {
      if (!left || !(error instanceof Fault) || error.code !== 'conflict') throw error
    }
}

export function suggestionCount(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('agents', db, actor, id, ReviewCount, taskWork.reviewCount)
}

export function suggestionArchive(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  start = 0,
  size = 25,
) {
  return moduleQuery('agents', keywordView(db), actor, id, ReviewArchive, (tx, s) =>
    taskWork.reviewArchive(
      tx,
      s,
      z.int().nonnegative().max(2147483647).parse(start),
      z.int().min(1).max(500).parse(size),
    ),
  )
}

async function plan(tx: Tx, s: Scope, rows: Candidate[], words: Map<string, taskWork.TaskWords>) {
  const refs = rows.flatMap(({ item }) => ('ref' in item ? [item.ref] : []))
  if (refs.length && (await evidence.deriveData(tx, s, refs)) !== refs.length)
    throw new Fault('conflict')
  const entries = []
  for (const row of rows) {
    const { item, card } = row
    const by =
      'ref' in item ? { ref: item.ref } : { task: selected(await evidence.create(tx, s, item.finding)) }
    const body = words.get(card.ref)
    if (!body || !(await taskWork.describe(tx, s, by, body))) throw new Fault('conflict')
    const opened = await taskWork.opened(tx, s, by, 'normal')
    if (opened.status === 'limit' || opened.status === 'limit_reached') throw new Fault('limit_reached')
    if (opened.status !== 'created') throw new Fault('conflict')
    const saved = await taskWork.reviewDecide(tx, s, selection(row), 'planned', opened.packageId)
    if (!saved) throw new Fault('conflict')
    entries.push(saved)
  }
  return entries
}

export async function decideSuggestion(
  base: Database,
  actor: Principal,
  id: WorkspaceId,
  input: ReviewChoice,
  readers = readersOf(actor),
) {
  const choice = ReviewChoice.parse(input)
  const db = keywordView(base)
  const site = WorkspaceId.parse(id)
  if (choice.kind === 'undo')
    return moduleCommand('agents', db, actor, site, (tx, s) =>
      taskWork.reviewUndo(tx, s, choice.decisionId),
    )
  const refs = choice.kind === 'plan' ? choice.refs : [choice.ref]
  const snapshot = await scan(db, actor, site, readers).catch((error: unknown) => {
    if (error instanceof Fault && error.code === 'conflict') return null
    throw error
  })
  if (!snapshot)
    return moduleCommand('agents', db, actor, site, async (tx, s) => {
      await taskWork.reviewLock(tx, s)
      return ReviewResult.parse({ status: 'current', items: await taskWork.reviewCurrent(tx, s, refs) })
    })
  const { candidates, revision } = snapshot
  const matches = candidates.filter(({ card }) => refs.includes(card.ref))
  const chosen = matches.length === refs.length ? matches : []
  const words = new Map<string, taskWork.TaskWords>()
  if (choice.kind === 'plan') {
    if (chosen.length > openWorkLimit) throw new Fault('limit_reached')
    for (const { item, card } of chosen) {
      words.set(
        card.ref,
        'ref' in item
          ? await suggestionWords(db, actor, readers, site, item)
          : await findingWords(
              db,
              actor,
              readers,
              site,
              item.finding,
              item.related && { pageCount: item.related.length + 1, pages: card.pages },
            ),
      )
    }
  }
  return moduleCommand('agents', db, actor, site, async (tx, s) => {
    if (s.stamp !== snapshot.stamp) throw new Fault('forbidden')
    const lock = await taskWork.reviewLock(tx, s)
    const current = async () =>
      ReviewResult.parse({ status: 'current', items: await taskWork.reviewCurrent(tx, s, refs) })
    if (lock.revision !== revision || !chosen.length) return current()
    const expected = chosen.flatMap(({ item }) => ('ref' in item ? [item] : []))
    if (expected.length) {
      const live = await recommendations(tx, s)
      if (
        !expected.every((item) =>
          isDeepStrictEqual(
            live.find((x) => x.ref === item.ref),
            item,
          ),
        )
      )
        return current()
    }
    if (choice.kind === 'plan') {
      if (lock.open + chosen.length > openWorkLimit) throw new Fault('limit_reached')
      return ReviewResult.parse({ status: 'saved', items: await plan(tx, s, chosen, words) })
    }
    const candidate = chosen[0]!
    const item = selection(candidate)
    if (choice.reason === 'wrong_finding' && 'support' in candidate.item && candidate.item.support)
      item.support = candidate.item.support
    const entry = await taskWork.reviewDecide(tx, s, item, choice.reason, null)
    return entry ? ReviewResult.parse({ status: 'saved', items: [entry] }) : current()
  })
}
