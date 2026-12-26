import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { SavedKeywords } from '@crawlfoundry/contracts/domain-insights'
import {
  importLimit,
  normalize,
  Phrase,
  type ImportKeywords,
  type Market,
} from '@crawlfoundry/contracts/keywords'
import type { Database, Principal } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { importKeywords } from './keywords.ts'

type Target = Pick<ImportKeywords, 'source' | 'tracked'> & {
  list?: string | undefined
  tags?: string[] | undefined
}

// Saves keywords of a market view in the library, a list or the rankings, as many as were
// chosen. Known keywords stay as they are, so a repeated request changes nothing.
export async function adoptKeywords(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  market: Market,
  phrases: readonly string[],
  { list, tags, source, tracked }: Target,
): Promise<SavedKeywords> {
  const unique = new Map<string, string>()
  for (const phrase of phrases) {
    const key = normalize(phrase)
    if (!unique.has(key)) unique.set(key, phrase)
  }
  const wanted = [...unique.values()]
  const refused: SavedKeywords['refused'] = []
  const entries = wanted.flatMap((phrase) => {
    if (Phrase.safeParse(phrase).success) return [{ phrase, topic: null }]
    refused.push({ phrase, reason: 'invalid_request' })
    return []
  })
  let saved = 0
  for (let i = 0; i < entries.length; i += importLimit) {
    const part = entries.slice(i, i + importLimit)
    try {
      const result = await importKeywords(db, actor, id, {
        ...market,
        source,
        list: list ?? null,
        tracked,
        ...(tags && { tags: [...new Set(tags)] }),
        maximumCents: 0,
        skipRefused: true,
        entries: part,
      })
      saved += result.ids.length
      for (const { index, reason } of result.refused ?? [])
        refused.push({ phrase: part[index]!.phrase, reason })
    } catch (error) {
      // What the earlier parts saved stays, so the answer names the rest.
      if (!saved || !(error instanceof Fault) || error.code !== 'limit_reached') throw error
      for (const { phrase } of entries.slice(i)) refused.push({ phrase, reason: 'limit_reached' })
      break
    }
  }
  return {
    workspaceId: id,
    matched: wanted.length,
    saved,
    refused: refused.slice(0, 200),
    refusedTotal: refused.length,
  }
}
