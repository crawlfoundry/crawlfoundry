import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  MarkTopics,
  MoveTopics,
  NamedRival,
  OwnBrand,
  RivalNames,
  SaveOwnBrand,
  TopicChange,
  topicMoveLimit,
  TopicsMarked,
  TopicUndo,
  TopicUndone,
  type ClearTopic,
  type RenameTopic,
} from '@crawlfoundry/contracts/visibility-export'
import { sameName } from '@crawlfoundry/contracts/visibility'
import {
  documents,
  visibilityBrand as brand,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { store } from './documents.ts'
import { Fault } from './fault.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

const once = (names: readonly string[]) =>
  names.filter((name, at) => names.findIndex((other) => sameName(other, name)) === at)

async function view(tx: Tx, s: Scope) {
  const stored = await brand.read(tx, s)
  const names = stored?.names ?? []
  const found = await brand.questionBrands(tx, s)
  return {
    workspaceId: s.site,
    domain: s.domain,
    names,
    excludes: stored?.excludes ?? [],
    version: stored?.version ?? null,
    updatedAt: stored?.updatedAt ?? null,
    brands: found.map((row) => ({ ...row, known: names.some((name) => sameName(name, row.brand)) })),
    waiting: await brand.waiting(tx, s),
  }
}
export function readOwnBrand(db: Database, actor: Principal, workspace: WorkspaceId) {
  return moduleQuery('visibility', db, actor, workspace, OwnBrand, view)
}

// Changing the spellings is free: the server reads the stored answers again and asks nobody.
export function saveOwnBrand(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: SaveOwnBrand,
) {
  const { version, names, excludes } = SaveOwnBrand.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    const next = { names: once(names), excludes: once(excludes) }
    if (!(await brand.save(tx, s, version, next))) throw new Fault('conflict')
    return OwnBrand.parse(await view(tx, s))
  })
}

// The same competitor can be stored for several markets. All of them get the names.
export function nameRival(db: Database, actor: Principal, workspace: WorkspaceId, input: RivalNames) {
  const { id, version, names } = RivalNames.parse(input)
  const [first, ...others] = once(names)
  return moduleCommand('competition', db, actor, workspace, async (tx, s) => {
    const chosen = await documents.find(tx, s, 'competitor', id)
    if (chosen?.body.kind !== 'competitor') throw new Fault('not_found')
    if (chosen.version !== version) throw new Fault('conflict')
    const { domain } = chosen.body
    let stored = chosen
    for (const row of await visibilitySummary.rivalDocuments(tx, s, domain)) {
      const saved = await store(tx, s, {
        id: row.id,
        version: row.version,
        title: row.title,
        maximumCents: 0,
        body: { ...row.body, brand: first!, names: others.length ? others : undefined },
      })
      if (saved.id === id) stored = saved
    }
    return NamedRival.parse({
      ...{ workspaceId: s.site, id, version: stored.version, domain },
      names: [first, ...others],
    })
  })
}

const sameTopic = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// The topics as they are stored, by the names they are asked in.
async function storedTopics(tx: Tx, s: Scope, names: readonly string[]) {
  const found = new Set<string>()
  const missing = []
  for (const name of names) {
    const stored = await brand.topic(tx, s, name)
    if (stored) found.add(stored)
    else missing.push(name)
  }
  if (!found.size) throw new Fault('not_found')
  return { found: [...found], missing }
}

// The mark says what matters to the people of this website. It changes no figure.
export function markTopics(db: Database, actor: Principal, workspace: WorkspaceId, input: MarkTopics) {
  const { topics, important } = MarkTopics.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    const { found, missing } = await storedTopics(tx, s, topics)
    return TopicsMarked.parse({
      ...{ workspaceId: s.site, missing },
      changed: await brand.mark(tx, s, found, important),
    })
  })
}

// Gives topics one common name, or takes them off their questions (null). The questions stay. A name
// that is used already joins the topics, and the joined one is important if any of them was.
export function moveTopics(db: Database, actor: Principal, workspace: WorkspaceId, input: MoveTopics) {
  const { topics, to } = MoveTopics.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    const { found } = await storedTopics(tx, s, topics)
    const others = found.filter((topic) => to === null || !sameTopic(topic, to))
    const target = to === null ? undefined : await brand.topic(tx, s, to)
    // One topic alone may only change its spelling.
    const next = target && others.length ? target : to
    const important = await brand.marked(tx, s, [...others, ...(target ? [target] : [])])
    const back: TopicUndo['back'] = []
    for (const topic of others.length ? others : found) {
      const prompts =
        next === null ? await brand.clear(tx, s, topic) : await brand.rename(tx, s, topic, next)
      if (prompts.length) back.push({ topic, prompts })
    }
    // A new name starts with the mark of the old ones, whatever a topic of that name once had.
    if (others.length) {
      await brand.mark(tx, s, others, false)
      if (next !== null) await brand.mark(tx, s, [next], !!important.length)
    }
    const questions = back.reduce((sum, { prompts }) => sum + prompts.length, 0)
    return TopicChange.parse({
      ...{ workspaceId: s.site, questions, merged: !!others.length && !!target },
      undo:
        back.length && questions <= topicMoveLimit
          ? { from: next, back, ...(others.length && { important }) }
          : null,
    })
  })
}
export const renameTopic = (
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  { from, to }: RenameTopic,
) => moveTopics(db, actor, workspace, { topics: [from], to })
export const clearTopic = (
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  { topic }: ClearTopic,
) => moveTopics(db, actor, workspace, { topics: [topic], to: null })

// Takes a change of topics back. A question that somebody moved again since then stays where it is.
export function undoTopics(db: Database, actor: Principal, workspace: WorkspaceId, input: TopicUndo) {
  const { from, back, important } = TopicUndo.parse(input)
  return moduleCommand('visibility', db, actor, workspace, async (tx, s) => {
    let questions = 0
    const names = from === null ? [] : [from]
    for (const { topic, prompts } of back) {
      const now = await brand.assigned(tx, s, prompts)
      // Only questions that still exist.
      const kept = (await brand.questions(tx, s, prompts))
        .map(({ id }) => id)
        .filter((id) => (now.get(id) ?? null)?.toLowerCase() === from?.toLowerCase())
      if (!kept.length) continue
      // Another spelling of the same name comes back as it was, any other name as it is stored now.
      const respelled = topic !== null && from !== null && sameTopic(topic, from)
      const stored = topic === null || respelled ? undefined : await brand.topic(tx, s, topic)
      await brand.assign(tx, s, kept, stored ?? topic)
      questions += kept.length
      if (topic !== null) names.push(topic)
    }
    if (important && questions) {
      const was = (name: string) => important.some((topic) => sameTopic(topic, name))
      await brand.mark(tx, s, names.filter(was), true)
      await brand.mark(
        tx,
        s,
        names.filter((name) => !was(name)),
        false,
      )
    }
    return TopicUndone.parse({ workspaceId: s.site, questions })
  })
}
