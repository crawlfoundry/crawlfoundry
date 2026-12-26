import {
  CandidateDetailQuery,
  DiscoveryQuote,
  DiscoveryReceipt,
  type CandidateDetail,
} from '@crawlfoundry/contracts/keyword-discovery'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { keywordDiscovery as store, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { toCandidate } from './keyword-discovery-enrich.ts'

// Detail of one candidate from stored data only: no purchase, no provider call.
export async function candidateDetail(
  tx: Tx,
  s: Scope,
  run: store.RunRow,
  raw: unknown,
): Promise<CandidateDetail> {
  const { key } = CandidateDetailQuery.parse(raw)
  const [row] = await store.candidatesByKey(tx, s.site, run, [key])
  if (!row) throw new Fault('not_found')
  const candidate = toCandidate(row)
  const stored = await store.positionHistory(tx, s.site, run, normalize(row.phrase))
  const seen = new Set<number>()
  const ranked = stored
    .filter((p) => !seen.has(p.observed_at) && seen.add(p.observed_at))
    .reverse()
    .map((p) => ({ at: p.observed_at, position: p.position, source: 'ranking' as const }))
  const history =
    ranked.length || !candidate.position || candidate.position.source !== 'search_console'
      ? ranked
      : [
          {
            at: run.enriched_at ?? run.updated_at,
            position: candidate.position.position,
            source: 'search_console' as const,
          },
        ]
  const near = await store.relatedCandidates(tx, s.site, run, {
    key: row.key,
    phrase: row.phrase,
    topic: row.topic,
    provenance: row.provenance,
  })
  const pick = (questions: boolean) =>
    near.filter((r) => (r.question !== null) === questions).slice(0, 12)
  return {
    run: run.number,
    candidate,
    history,
    related: pick(false),
    questions: pick(true),
  }
}

const Lines = DiscoveryQuote.shape.lines
// Receipt of one order. The area names the kind of data, never the supplier.
export function receiptOf(run: store.RunRow, t: store.TaskRow): DiscoveryReceipt {
  return DiscoveryReceipt.parse({
    id: t.id,
    run: run.number,
    kind: t.kind === 'supplier_ideas' ? 'related' : t.kind,
    area: t.plan.meter === 'ai' ? 'ai_answers' : 'keyword_data',
    state: t.state,
    createdAt: t.created_at,
    acceptedAt: t.accepted_at,
    finishedAt: t.finished_at,
    // Without unit prices, they are what the supplier charges us.
    items: Lines.catch([])
      .parse(t.plan.lines ?? [])
      .map(({ id, quantity }) => ({ id, quantity })),
    found: t.found,
    currency: 'EUR',
    maximumCents: t.maximum_cents,
    chargedCents: t.charged_cents,
    heldCents: t.held_cents,
  })
}
