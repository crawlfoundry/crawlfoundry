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

// Reused and purchased results share filtering, provenance and metrics.
// Reuse reports all merged candidates. A worker only credits new insertions.
export async function storeDiscoveryRows(
  tx: Tx,
  site: string,
  run: store.RunRow,
  rows: { phrase: string; stats: unknown }[],
  provenance: Record<string, unknown> & { source: string },
  at: number,
) {
  const { rows: merged } = merge(
    [],
    strongestFirst(rows).map((r) => ({ phrase: r.phrase, provenance })),
  )
  const keep = new Set(merged.map((r) => r.key))
  const { inserted, changed } = await store.upsertCandidates(
    tx,
    site,
    run.id,
    merged.map((row) => candidateInput(row, run.language)),
    at,
    runLimits.candidates,
  )
  const metrics = rows.flatMap((r) => {
    const key = fold(r.phrase)
    return keep.has(key) ? (metricInput(key, r.phrase, r.stats, at) ?? []) : []
  })
  const measured = await store.upsertMetrics(tx, site, run.market, run.language, metrics)
  if (changed || measured) await store.updateRun(tx, site, run.id, { resultsChanged: true }, at)
  return { merged: merged.length, inserted }
}
