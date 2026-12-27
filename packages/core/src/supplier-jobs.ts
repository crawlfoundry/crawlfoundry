import { dataSuppliers as store, type keywordDiscovery, type Tx } from '@crawlfoundry/database'
import { keywordMetricSupplies } from './providers/keyword-supplies.ts'
import type { Transport } from './providers/provider-http.ts'
import type { SeRankingAnswer } from './providers/seranking.ts'
import { domainJob } from './supplier-domains.ts'
import { ideasJob } from './supplier-ideas.ts'
import { exportUnits } from './ranking-sale.ts'
import { SupplierMetricsPlan } from './supplier-plan.ts'
import { supplierLinks } from './supplier-links.ts'

// What each kind of data adds to a purchase from the second supplier. The run itself, with its
// balance, consent and settlement, is the same for all of them (supplier-runner.ts).
export type SupplierStep = {
  // The most credits this request uses and how many things it asks for.
  units: number
  request?: { source: string; keywords: string[] }
  count: number
  submit: (send: Transport, key: string) => Promise<SeRankingAnswer>
  // Stores what the answer brought, in the transaction that settles it. delivered: of the whole
  // purchase so far. missing: asked for, but not readable in the answer.
  save: (
    tx: Tx,
    lease: string,
    answer: SeRankingAnswer,
  ) => Promise<{ delivered: number; missing: number }>
}
export type SupplierJob = {
  binding: store.Binding
  // The most credits of each request of the plan.
  units: number[]
  // The largest readable answer. Without it the usual limit of the transport applies.
  answerBytes?: number
  // The requests that really leave, by their place in the plan. failed: the first supplier brought
  // nothing for a part of it, which is no gap to fill.
  prepare: (
    work: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>,
    lease: string,
  ) => Promise<{ steps: Map<number, SupplierStep>; failed: boolean }>
}

function metrics(task: keywordDiscovery.Claimed): SupplierJob {
  const plan = SupplierMetricsPlan.parse(task.plan)
  const supply = keywordMetricSupplies.seranking
  const most = (targets: number) =>
    plan.binding.sale
      ? exportUnits(plan.binding.sale, targets)
      : Number(supply.quote({ count: targets }).maximum)
  return {
    binding: plan.binding,
    units: plan.requests.map((request) => most(plan.asked(request, null).targets.length)),
    async prepare(work, lease) {
      const gaps = plan.after.length ? await work((tx) => store.gaps(tx, task.id, lease)) : null
      const wanted = gaps && new Set<string>(gaps.ids)
      const steps = new Map<number, SupplierStep>()
      for (const [index, each] of plan.requests.entries()) {
        const request = plan.asked(each, wanted)
        const count = request.targets.length
        if (!count) continue
        steps.set(index, {
          units: most(count),
          request: { source: request.source, keywords: request.targets.map((t) => t.phrase) },
          count,
          submit: (send, key) => supply.submit(send, request, { key }),
          async save(tx, held, answer) {
            const rows = supply.read(request, answer) ?? []
            const values = rows.flatMap(({ state, metrics: value }, i) => {
              const id = request.targets[i]?.id
              return id && state !== 'failed' ? [{ id, value: value ?? null }] : []
            })
            const delivered = await store.saveMetrics(tx, task.id, held, values)
            return { delivered, missing: count - values.length }
          },
        })
      }
      return { steps, failed: gaps?.failed ?? false }
    },
  }
}

export const supplierJobs: Partial<
  Record<keywordDiscovery.TaskRow['kind'], (task: keywordDiscovery.Claimed) => SupplierJob>
> = {
  supplier_metrics: metrics,
  supplier_ideas: ideasJob,
  supplier_domain: domainJob,
  supplier_links: supplierLinks,
}
