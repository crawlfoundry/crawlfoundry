import {
  importLimit,
  importRows,
  normalize,
  type KeywordId,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import type { workspaceApi } from './api.ts'
import { RequestError } from './api-response.ts'

// Adopts keywords that have no ID yet, such as rows of the domain profile, and
// takes exactly that change back. Nothing here buys data.

type Api = Pick<
  ReturnType<typeof workspaceApi>,
  | 'lookupKeywords'
  | 'importKeywords'
  | 'bulkKeywords'
  | 'modifyKeywords'
  | 'keywordLists'
  | 'deleteKeywordList'
>
// Into a list, into the rankings or only into the database.
export type Target = { type: 'list'; list: string } | { type: 'track' } | { type: 'save' }
export type Adoption = {
  target: Target
  // Newly saved keywords and saved ones that only joined the list or the rankings.
  added: KeywordId[]
  // The versions of added keywords that came back from the trash. New ones start at 0.
  versions: Map<KeywordId, number>
  joined: KeywordId[]
  // Unchanged, because they were there before.
  known: number
  // Not adopted, because the server stopped in between.
  missed: number
  // The list exists only since this change.
  newList: boolean
}

const chunks = <T>(items: readonly T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))

// The ID of each saved phrase of this market, null for the others.
export async function lookup(
  api: Pick<Api, 'lookupKeywords'>,
  market: Market,
  phrases: readonly string[],
  signal: AbortSignal,
) {
  if (phrases.length > importRows) throw new RequestError('invalid_request')
  const found = new Map<string, KeywordId | null>()
  const queue = chunks(phrases, importLimit)
  const work = async () => {
    for (let part = queue.shift(); part; part = queue.shift()) {
      signal.throwIfAborted()
      const { ids } = await api.lookupKeywords({ ...market, phrases: part }, signal)
      if (ids.length !== part.length) throw new RequestError('proxy')
      part.forEach((phrase, i) => found.set(phrase, ids[i] ?? null))
    }
  }
  await Promise.all(Array.from({ length: 4 }, work))
  return found
}

export async function adopt(
  api: Api,
  market: Market,
  chosen: readonly string[],
  target: Target,
): Promise<Adoption> {
  const signal = new AbortController().signal
  const phrases = [...new Map(chosen.map((phrase) => [normalize(phrase), phrase])).values()]
  const saved = await lookup(api, market, phrases, signal)
  const fresh = phrases.filter((phrase) => !saved.get(phrase))
  const present = phrases.flatMap((phrase) => saved.get(phrase) ?? [])
  const list = target.type === 'list' ? target.list : null
  const newList = !!list && !(await api.keywordLists(signal)).lists.some((entry) => entry.name === list)
  const result: Adoption = {
    target,
    added: [],
    versions: new Map(),
    joined: [],
    known: 0,
    missed: phrases.length,
    newList,
  }
  try {
    for (const part of chunks(fresh, importLimit)) {
      const { ids, changed, recalled } = await api.importKeywords({
        ...market,
        source: 'domains',
        list,
        tracked: target.type === 'track',
        maximumCents: 0,
        entries: part.map((phrase) => ({ phrase, topic: null })),
      })
      // Someone else saved one of them meanwhile: then no ID counts as new, so
      // taking the change back never deletes a keyword of another person.
      if (changed === part.length) result.added.push(...ids)
      else if (target.type === 'save') result.known += part.length
      else result.joined.push(...ids)
      for (const { id, version } of recalled ?? []) result.versions.set(id, version)
      result.missed -= part.length
    }
    for (const part of target.type === 'save' ? [] : chunks(present, importLimit)) {
      const { ids } = await api.bulkKeywords({
        selection: { kind: 'ids', ids: part },
        change:
          target.type === 'list' ? { type: 'add', list: target.list } : { type: 'track', enabled: true },
      })
      result.joined.push(...ids)
      result.known += part.length - ids.length
      result.missed -= part.length
    }
    if (target.type === 'save') {
      result.known += present.length
      result.missed -= present.length
    }
  } catch (error) {
    // Each request is complete on its own. What it saved stays and can be undone.
    if (!result.added.length && !result.joined.length) throw error
  }
  return result
}

// Without the right to delete, new keywords stay in the database and only leave
// the list or the rankings.
export const canRevert = (change: Adoption, canDelete: boolean) =>
  change.joined.length > 0 || (change.added.length > 0 && (canDelete || change.target.type !== 'save'))

// Returns how many new keywords stay in the database.
export async function revert(api: Api, change: Adoption, canDelete: boolean) {
  const { target } = change
  const leave = async (ids: KeywordId[]) => {
    if (target.type === 'save') return
    for (const part of chunks(ids, importLimit))
      await api.bulkKeywords({
        selection: { kind: 'ids', ids: part },
        change:
          target.type === 'list'
            ? { type: 'remove', list: target.list }
            : { type: 'track', enabled: false },
      })
  }
  let kept = 0
  for (const part of chunks(change.added, importLimit)) {
    const removed =
      canDelete &&
      (await api
        .modifyKeywords({
          // After any later change the server refuses, and the keyword stays.
          targets: part.map((id) => ({ id, version: change.versions.get(id) ?? 0 })),
          change: { type: 'delete', confirmed: true },
        })
        .then(() => true)
        .catch((error: unknown) => {
          if (error instanceof RequestError && error.code === 'conflict') return false
          throw error
        }))
    if (removed) continue
    kept += part.length
    await leave(part)
  }
  await leave(change.joined)
  if (change.newList && target.type === 'list') {
    const { lists } = await api.keywordLists(new AbortController().signal)
    const empty = lists.find((l) => l.name === target.list && l.mode === 'manual' && l.count === 0)
    if (empty) await api.deleteKeywordList(empty.id)
  }
  return kept
}
