import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { keywordDiscovery as store } from '@crawlfoundry/database'
import { workspaceSupplier, type DataForSeoProfile } from './provider-settings.ts'
import { maximumUsd, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import type { RunnerDeps } from './keyword-discovery-runner.ts'

export function discoveryBinding(p: DataForSeoProfile) {
  return {
    grantId: p.grantId,
    version: p.version,
    priceVersion: p.priceVersion,
    validUntil: p.validUntil,
    eurPerUsd: p.settings.eurPerUsd,
  }
}

const limit = z.int().min(10).max(1000)
const keyword = z.string().min(1)
const request: z.ZodType<DiscoveryRequest> = z.discriminatedUnion('product', [
  z.strictObject({
    product: z.literal('metrics'),
    keywords: z.array(keyword).min(1).max(runLimits.metricsPerOrder),
  }),
  z.strictObject({ product: z.enum(['relatedKeywords', 'keywordSuggestions']), keyword, limit }),
  z.strictObject({
    product: z.literal('keywordIdeas'),
    keywords: z.array(keyword).min(1).max(20),
    limit,
  }),
  z.strictObject({ product: z.literal('domainSnapshot'), domain: WebsiteDomain, limit }),
  z.strictObject({ product: z.literal('gap'), domain: WebsiteDomain, own: WebsiteDomain, limit }),
])
const supplierPlan = z.object({
  requests: z.array(request).min(1),
  keys: z.array(z.string()).optional(),
})

export function discoverySupplier(deps: RunnerDeps, task: store.Claimed, run: store.RunRow) {
  const profile = deps.profile().dataforseo
  if (!profile?.opened || !profile.settings.keywords || profile.validUntil <= Date.now()) return null
  const binding = discoveryBinding(profile)
  const plan = supplierPlan.safeParse(task.plan).data
  if (
    !plan ||
    !isDeepStrictEqual(task.plan.binding, binding) ||
    !isDeepStrictEqual(task.plan.maximumUsd, plan.requests.map(maximumUsd)) ||
    task.plan.market !== run.market ||
    task.plan.language !== run.language
  )
    return null

  // Never switch a queued purchase to a file profile or a different workspace.
  const scope = { org: task.organizationId, site: task.workspaceId, customer: task.customerId }
  const market = deps.supplier(scope)
  if (!market || !isDeepStrictEqual(market, workspaceSupplier(profile, scope))) return null
  return { market, binding, plan: { ...plan, eurPerUsd: binding.eurPerUsd } }
}
