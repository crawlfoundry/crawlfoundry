import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, type Tx } from '@crawlfoundry/database'
import { fold, merge, questionOf, type Merged } from './keyword-discovery-text.ts'
import { metricInput, strongestFirst } from './keyword-discovery-enrich.ts'

export function candidateInput(row: Merged, language: store.RunRow['language']): store.CandidateInput {
  const { key, phrase, words, provenance } = row
  return {
    key,
    phrase,
    words,
    question: questionOf(phrase, language),
    sources: [...new Set(provenance.map((p) => p.source))],
    provenance,
  }
}

export async function saveFound(
  tx: Tx,
  site: string,
  run: store.RunRow,
  found: Parameters<typeof merge>[1],
) {
  const { rows, rejected } = merge([], found, run.language)
  await store.countRejected(tx, site, run.id, rejected)
  return store.upsertCandidates(
    tx,
    site,
    run.id,
    rows.map((row) => candidateInput(row, run.language)),
    Date.now(),
    runLimits.candidates,
  )
}

export type DiscoveryRow = {
  phrase: string
  stats: unknown
  measuredAt?: number
  rank?: number | null
  page?: string
}

// Reused and purchased results share filtering, provenance and metrics.
// Reuse reports all merged candidates. A worker only credits new insertions.
export async function storeDiscoveryRows(
  tx: Tx,
  site: string,
  run: store.RunRow,
  rows: DiscoveryRow[],
  provenance: Record<string, unknown> & { source: string },
  at: number,
  fetchedAt = at,
  measuredAt = fetchedAt,
) {
  const { rows: merged, rejected } = merge(
    [],
    strongestFirst(rows).map(({ phrase, rank, page }) => ({
      phrase,
      provenance:
        provenance.source === 'competitor'
          ? { ...provenance, ...(rank && { position: rank }), ...(page && { page }) }
          : provenance,
    })),
    run.language,
  )
  await store.countRejected(tx, site, run.id, rejected)
  const keep = new Set(merged.map((r) => r.key))
  const candidates = merged.map((row) => candidateInput(row, run.language))
  const { inserted, changed } = await store.upsertCandidates(
    tx,
    site,
    run.id,
    candidates,
    at,
    runLimits.candidates,
  )
  const metrics = rows.flatMap((r) => {
    const key = fold(r.phrase)
    if (!keep.has(key)) return []
    return metricInput(key, r.phrase, r.stats, r.measuredAt ?? measuredAt, fetchedAt) ?? []
  })
  const measured = await store.upsertMetrics(tx, site, run.market, run.language, metrics)
  if (measured && inserted < candidates.length && typeof provenance.order === 'string')
    await store.alignSpellings(tx, site, run, candidates, provenance.order, measuredAt)
  if (changed || measured) await store.updateRun(tx, site, run.id, { resultsChanged: true }, at)
  return { merged: merged.length, inserted }
}
