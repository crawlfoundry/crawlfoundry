import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type DirectAutocomplete,
  normalize,
  Phrase,
  SuggestionStatus,
  SuggestionQuery,
  type Suggestions,
} from '@crawlfoundry/contracts/keywords'
import { suggestions, type Database, type Principal, type Scope } from '@crawlfoundry/database'
import { Fault, digest, workspaceQuery } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export function suggestionStatus(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  enabled: boolean,
  direct?: DirectAutocomplete,
) {
  return moduleQuery('keywords', db, actor, id, SuggestionStatus, (_, s) =>
    Promise.resolve({
      enabled: enabled && s.writable,
      ...(enabled && s.writable && direct ? { direct } : {}),
    }),
  )
}

// Each word is one extra autocomplete request. Keep the list short: every
// variant counts against the same per-actor and per-organization limits.
export const questionWords = {
  de: ['wie', 'was', 'warum', 'welche', 'wann', 'wo'],
  en: ['how', 'what', 'why', 'which', 'when', 'where'],
} as const satisfies Record<SuggestionQuery['language'], readonly string[]>
const allQuestionWords = new Set<string>([
  ...Object.values(questionWords).flat(),
  'wer',
  'kann',
  'who',
  'can',
])

// A phrase that already asks a question needs no variants.
export function questionQueries(query: SuggestionQuery): SuggestionQuery[] {
  const first = normalize(query.phrase).split(' ')[0] ?? ''
  if (allQuestionWords.has(first)) return [query]
  return questionWords[query.language].flatMap((word) => {
    const phrase = Phrase.safeParse(word + ' ' + query.phrase)
    return phrase.success ? [{ ...query, phrase: phrase.data }] : []
  })
}

function fingerprint(set: string, s: Scope, query: SuggestionQuery) {
  return digest(
    JSON.stringify([
      'autocomplete',
      1,
      set,
      s.org,
      s.site,
      s.actor,
      s.stamp,
      normalize(query.phrase),
      query.language,
      query.market,
      query.vertical,
    ]),
  )
}

async function lookup(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  set: string | undefined,
  queries: SuggestionQuery[],
  signal: AbortSignal,
  direct?: DirectAutocomplete,
) {
  // All variants are admitted in one transaction. A single refusal queues none of them.
  const requests = await moduleCommand('keywords', db, actor, id, async (tx, s, queue) => {
    if (!set) throw new Fault('unavailable')
    const admitted = []
    for (const query of queries) {
      // A stale confirmation must never authorize transmission to a different source.
      if (query.direct !== direct) throw new Fault('invalid_request')
      const request = await suggestions.begin(
        tx,
        s,
        queue,
        randomUUID(),
        fingerprint(set, s, query),
        set,
        query,
      )
      // Per-minute pace or eight open lookups of the organization.
      if (request.state === 'limited') throw new Fault('rate_limited', { retryAfter: 10 })
      admitted.push(request)
    }
    return admitted
  })
  // No connection or database lock is held while a separate worker requests the terms.
  const outputs: (Suggestions | undefined)[] = requests.map(() => undefined)
  const deadline = Date.now() + 20000
  for (let i = 0; Date.now() < deadline && !signal.aborted; i++) {
    if (i || requests.some((request) => request.state !== 'done'))
      await delay(Math.min(500, 100 + i * 50), undefined, { signal })
    const results = await workspaceQuery(
      db,
      actor,
      id,
      suggestions.Result.nullable().array(),
      async (tx, s) => {
        const read = []
        for (const [index, request] of requests.entries())
          read.push(outputs[index] ? null : await suggestions.read(tx, s, request.id))
        return read
      },
    )
    for (const [index, result] of results.entries()) {
      if (outputs[index]) continue
      if (!result || result.state === 'failed') throw new Fault('unavailable')
      if (result.state === 'done' && result.output)
        outputs[index] = { ...result.output, cached: requests[index]?.state === 'done' }
    }
    if (outputs.every(Boolean)) return outputs as Suggestions[]
  }
  throw new Fault('unavailable')
}

export async function suggest(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  set: string | undefined,
  raw: SuggestionQuery,
  signal: AbortSignal,
  direct?: DirectAutocomplete,
) {
  const [output] = await lookup(db, actor, id, set, [SuggestionQuery.parse(raw)], signal, direct)
  if (!output) throw new Fault('unavailable')
  return output
}

// Questions reuse the autocomplete path, its cache and its limits. No purchase.
export async function suggestQuestions(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  set: string | undefined,
  raw: SuggestionQuery,
  signal: AbortSignal,
  direct?: DirectAutocomplete,
): Promise<Suggestions> {
  const queries = questionQueries(SuggestionQuery.parse(raw))
  const outputs = await lookup(db, actor, id, set, queries, signal, direct)
  return mergeQuestions(queries, outputs)
}

export function mergeQuestions(queries: SuggestionQuery[], outputs: Suggestions[]): Suggestions {
  const unique = new Map<string, string>()
  for (const [index, output] of outputs.entries()) {
    // Keep only completions that still start with the asked question word.
    const prefix = normalize(queries[index]?.phrase ?? '').split(' ')[0] + ' '
    for (const phrase of output.suggestions) {
      const key = normalize(phrase)
      if (key.startsWith(prefix) && !unique.has(key)) unique.set(key, phrase)
    }
  }
  const fetched = outputs.flatMap((output) => (output.fetchedAt ? [output.fetchedAt] : []))
  return {
    source: 'autocomplete',
    cached: outputs.length > 0 && outputs.every((output) => output.cached),
    ...(fetched.length ? { fetchedAt: Math.min(...fetched) } : {}),
    suggestions: [...unique.values()].slice(0, 100),
  }
}
