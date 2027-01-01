import type { z } from 'zod'
import {
  Candidate,
  type FanoutMatrix,
  type StartMarket,
  type SearchConsoleStarts,
  type Topics,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Phrase } from '@crawlfoundry/contracts/keywords'
import { keywordDiscovery as store, type Scope, type Tx } from '@crawlfoundry/database'
import { searchFigures } from './keyword-discovery-sources.ts'
import { fold, opportunity } from './keyword-discovery-text.ts'

// What the stored results of a run say as a whole: its topics and the searches
// behind the answers of AI models.
export async function runTopics(tx: Tx, s: Scope, run: store.RunRow): Promise<z.input<typeof Topics>> {
  const stored = await store.topics(tx, s.site, run)
  return {
    run: run.number,
    unassigned: stored.unassigned,
    topics: stored.topics.map((t) => ({
      id: t.id,
      name: t.name.slice(0, 120),
      count: t.members,
      volume: t.measured ? t.volume : null,
      difficulty: t.difficulty,
      measured: t.measured,
      opportunity: opportunity({
        volume: t.measured ? t.volume : null,
        difficulty: t.difficulty,
        position: t.best,
      }),
      examples: t.examples,
      ...(t.own && { own: true as const }),
    })),
  }
}

export async function fanoutMatrix(
  tx: Tx,
  s: Scope,
  run: store.RunRow,
): Promise<z.input<typeof FanoutMatrix>> {
  const cells = await store.fanoutCells(tx, s.site, run.id)
  const models: { provider: string; model: string }[] = []
  const prompts: { id: number; text: string; seed: string }[] = []
  const modelIndex = (p: string, m: string) => {
    let i = models.findIndex((x) => x.provider === p && x.model === m)
    if (i < 0) i = models.push({ provider: p, model: m }) - 1
    return i
  }
  const promptIndex = (text: string, seed: string) => {
    let i = prompts.findIndex((x) => x.text === text)
    if (i < 0) i = prompts.push({ id: prompts.length, text, seed }) - 1
    return i
  }
  const queries = new Map<
    string,
    {
      key: string
      origin: 'observed' | 'stated'
      query: string
      seen: { prompt: number; model: number }[]
    }
  >()
  const out = cells.map((c) => {
    const prompt = promptIndex(c.prompt, c.seed)
    const model = modelIndex(c.provider, c.model)
    // Observed and stated queries stay apart, also for the same phrase.
    const origin = c.state === 'stated' ? 'stated' : 'observed'
    for (const q of c.queries) {
      const key = fold(q)
      if (!key) continue
      const entry = queries.get(origin + ' ' + key) ?? { key, origin, query: q, seen: [] }
      if (!entry.seen.some((x) => x.prompt === prompt && x.model === model))
        entry.seen.push({ prompt, model })
      queries.set(origin + ' ' + key, entry)
    }
    return { prompt, model, state: c.state, queries: c.queries.length }
  })
  const volumes = await store.volumes(tx, s.site, run, [
    ...new Set([...queries.values()].map((q) => q.key)),
  ])
  return {
    run: run.number,
    models,
    prompts,
    cells: out,
    queries: [...queries.values()].flatMap((q) => {
      const phrase = Candidate.shape.phrase.safeParse(q.query)
      if (!phrase.success) return []
      const volume = volumes.get(q.key) ?? null
      return [{ ...q, query: phrase.data, hasVolume: volume !== null && volume > 0, volume }]
    }),
  }
}

// Free starting points without a seed: the Search Console queries with the
// most clicks and those on positions 8 to 20.
export async function searchStarts(
  tx: Tx,
  s: Scope,
  region?: StartMarket,
): Promise<z.input<typeof SearchConsoleStarts>> {
  const search = await store.searchQueries(tx, s.site)
  const rows = (search?.rows ?? []).flatMap((r) => {
    const phrase = Phrase.safeParse(r.name.replace(/["“”]/gu, '').trim()).data
    return phrase ? [{ phrase, ...searchFigures(r) }] : []
  })
  const top = [...rows]
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .filter((r) => r.clicks > 0 || r.impressions > 0)
    .slice(0, 25)
  const near = rows
    .filter((r) => r.position !== null && r.position >= 8 && r.position <= 20)
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
    .slice(0, 25)
  const tracked =
    region && rows.length
      ? new Set((await store.trackedQueries(tx, s.site, region.market, region.language)).map(fold))
      : new Set<string>()
  const untracked =
    region &&
    rows
      .filter(
        ({ position, impressions }) =>
          position !== null && position >= 4 && position <= 20 && impressions > 0,
      )
      .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
      .filter(({ phrase }) => {
        const key = fold(phrase)
        if (!key || tracked.has(key)) return false
        tracked.add(key)
        return true
      })
      .slice(0, 25)
  return {
    source: rows.length ? ('search_console' as const) : ('none' as const),
    fetchedAt: rows.length ? (search?.fetchedAt ?? null) : null,
    period: rows.length ? (search?.period ?? null) : null,
    queries: rows.length,
    top,
    near,
    ...(untracked && { untracked }),
  }
}
