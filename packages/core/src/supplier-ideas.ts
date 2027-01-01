import { z } from 'zod'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import {
  dataSuppliers,
  keywordDiscovery,
  supplierIdeas as store,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { decimal, units } from './amount.ts'
import { strongestFirst } from './keyword-discovery-enrich.ts'
import type { Expansion } from './keyword-discovery-related.ts'
import { candidateInput } from './keyword-discovery-rows.ts'
import { fold, merge } from './keyword-discovery-text.ts'
import {
  askIdeas,
  creditsPerIdea,
  ideaUnits,
  IdeaRequest,
  readIdeas,
  type Idea,
} from './providers/keyword-idea-supplies.ts'
import { seRankingSource } from './providers/keyword-supplies.ts'
import { euroCents } from './supplier-plan.ts'
import type { SupplierJob } from './supplier-jobs.ts'

// Related keywords from the second supplier (docs/adr/0022-data-suppliers.md). The research prices them
// (keyword-discovery-quote.ts), the shared run buys them (supplier-runner.ts).
const Plan = z.object({
  binding: dataSuppliers.Binding,
  run: z.uuid(),
  language: z.enum(['de', 'en', 'fr', 'es']),
  source: z.string().regex(/^[a-z]{2}$/),
  requests: z.array(IdeaRequest).min(1),
})

export const suppliesIdeas = async (tx: Tx, s: Scope) =>
  (await dataSuppliers.leading(tx, s, 'keywordDiscovery')) === 'seranking'

// What these requests cost at most and the plan that is stored for them. Undefined: there is no
// account, or this person may not buy with it.
export async function ideasOffer(
  tx: Tx,
  s: Scope,
  run: Pick<keywordDiscovery.RunRow, 'id' | 'market' | 'language' | 'seeds'>,
  expansions: readonly Expansion[],
) {
  const terms = await dataSuppliers.offer(tx, s)
  if (!terms) return undefined
  const { binding, epoch } = terms
  const requests = expansions.flatMap(({ product, limit, ...terms }): IdeaRequest[] =>
    ('keywords' in terms ? terms.keywords : [terms.keyword]).map((keyword) => ({
      product,
      keyword,
      limit,
    })),
  )
  const maximumUnits = requests.reduce((sum, request) => sum + ideaUnits(request), 0)
  const unitPrice = decimal(units(binding.eurPer1000Units) * BigInt(creditsPerIdea), units('1000'))
  const quantities = Map.groupBy(requests, ({ product }) => product)
  const lines = [...quantities].map(([product, list]) => ({
    id: product + ':row',
    quantity: list.reduce((sum, { limit }) => sum + limit, 0),
    unitPrice,
    currency: 'EUR' as const,
  }))
  const { priceVersion } = binding
  return {
    lines,
    priceVersion,
    maximumCents: euroCents(maximumUnits, binding.eurPer1000Units),
    plan: {
      ...{
        meter: 'seranking',
        channel: 'selfhost',
        epoch,
        binding,
        priceVersion,
      },
      ...{
        run: run.id,
        subject: run.seeds[0],
        market: run.market,
        language: run.language,
      },
      source: seRankingSource(run.market as Parameters<typeof seRankingSource>[0]),
      ...{ requests, maximumUnits, lines },
    } satisfies z.input<typeof Plan> & object,
  }
}

// The terms of a plan as one name each, to find two purchases of the same.
export function ideaNames(plan: unknown) {
  const { data } = Plan.safeParse(plan)
  return data ? data.requests.map((r) => [data.run, r.product, fold(r.keyword)].join('\n')) : []
}

async function publish(
  tx: Tx,
  task: keywordDiscovery.Claimed,
  lease: string,
  { run: id, request, ideas }: { run: string; request: IdeaRequest; ideas: Idea[] },
) {
  const language = Plan.parse(task.plan).language
  const { rows, rejected } = merge(
    [],
    strongestFirst(ideas).map(({ phrase }) => ({
      phrase,
      provenance: {
        source: 'supplier_related',
        ...(task.plan.googleQuestions === true && { group: 'questions' }),
        supplier: 'seranking',
        seed: request.keyword,
        order: task.id,
      },
    })),
    language,
  )
  const keep = new Set(rows.map(({ key }) => key))
  const figures = ideas.flatMap(({ phrase, stats }) => {
    const key = fold(phrase)
    if (!stats || !keep.has(key)) return []
    const { volume, difficulty, competition, intent, trend, additionalIntents } = stats
    return [{ key, volume, difficulty, competition, intent, trend, additionalIntents }]
  })
  // Checks the buyer and the research again. Nothing is published without them.
  const at = Date.now()
  if (!(await store.save(tx, task.id, lease, figures))) return 0
  await keywordDiscovery.bindLease(tx, task.id, lease)
  const run = await keywordDiscovery.runById(tx, task.workspaceId, id, true)
  if (!run) return 0
  await keywordDiscovery.countRejected(tx, task.workspaceId, id, rejected)
  const { inserted, changed } = await keywordDiscovery.upsertCandidates(
    tx,
    task.workspaceId,
    run.id,
    rows.map((row) => candidateInput(row, run.language)),
    at,
    runLimits.candidates,
  )
  if (changed && run.updated_at < at)
    await keywordDiscovery.updateRun(tx, task.workspaceId, run.id, { resultsChanged: true }, at)
  return inserted
}

// Check the remaining requests again after the wait in the queue.
export async function ideasFit(tx: Tx, task: keywordDiscovery.Claimed) {
  const { run, requests } = Plan.parse(task.plan)
  const sent = new Set(task.sends.map((s) => s.step))
  const needed = requests.reduce((n, r, i) => n + (sent.has(i) ? 0 : r.limit), 0)
  return needed + (await keywordDiscovery.discoverySize(tx, run)) <= runLimits.candidates
}

export function ideasJob(task: keywordDiscovery.Claimed): SupplierJob {
  const plan = Plan.parse(task.plan)
  let delivered = task.found
  return {
    binding: plan.binding,
    units: plan.requests.map(ideaUnits),
    prepare: () =>
      Promise.resolve({
        failed: false,
        steps: new Map(
          plan.requests.map((request, index) => [
            index,
            {
              units: ideaUnits(request),
              count: 1,
              submit: (send, key) => askIdeas(send, request, { key, source: plan.source }),
              async save(tx, lease, answer) {
                const found = readIdeas(request, answer)
                if (!found) return { delivered, missing: 1 }
                if (
                  task.plan.googleQuestions === true &&
                  found.ideas.some((idea) => (idea.stats?.volume ?? 0) > 0)
                )
                  await keywordDiscovery.beat(tx, task.id, lease, { hasDemand: true }, delivered)
                delivered += await publish(tx, task, lease, {
                  run: plan.run,
                  request,
                  ideas: found.ideas,
                })
                return { delivered, missing: found.unreadable }
              },
            },
          ]),
        ),
      }),
  }
}
