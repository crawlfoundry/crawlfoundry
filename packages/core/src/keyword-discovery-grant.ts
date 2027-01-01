import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { workspaceSupplier, type DataForSeoProfile } from './provider-settings.ts'
import { installationAccount } from './providers/dataforseo-config.ts'
import { maximumUsd, type PaidRequest } from './providers/dataforseo-discovery.ts'
import { MarketRequest } from './providers/dataforseo-orders.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { RunnerDeps } from './keyword-discovery-runner.ts'
import { fold } from './keyword-discovery-text.ts'

export function discoveryBinding(p: DataForSeoProfile) {
  return {
    grantId: p.grantId,
    version: p.version,
    priceVersion: p.priceVersion,
    validUntil: p.validUntil,
    eurPerUsd: p.settings.eurPerUsd,
  }
}

// Its fingerprint, so the agreement for another way out still finds the purchase after the
// account in the settings has changed (research_opening.sql).
export const discoveryAccount = (p: DataForSeoProfile) =>
  installationAccount(p.grantId, p.settings.login)

// The hosted account is known by its digest, never by a grant or its login.
export function hostedBinding(config: MarketSupplier | undefined) {
  if (!config?.wallet || !config.dataforseo || config.validUntil <= Date.now()) return null
  return {
    accountHash: config.wallet.scope,
    priceVersion: config.priceVersion,
    validUntil: config.validUntil,
    eurPerUsd: config.dataforseo.eurPerUsd,
  }
}

const limit = z.int().min(10).max(1000)
const keyword = z.string().min(1)
const request: z.ZodType<PaidRequest> = z.discriminatedUnion('product', [
  ...MarketRequest.options,
  z.strictObject({
    product: z.literal('metrics'),
    keywords: z.array(keyword).min(1).max(runLimits.metricsPerOrder),
  }),
  z.strictObject({ product: z.literal('relatedKeywords'), keyword, limit }),
  z.strictObject({
    product: z.literal('keywordSuggestions'),
    keyword,
    limit,
    questions: z.enum(['pattern', 'volume']).optional(),
  }),
  z.strictObject({
    product: z.literal('keywordIdeas'),
    keywords: z.array(keyword).min(1).max(20),
    limit,
  }),
  z.strictObject({ product: z.literal('domainSnapshot'), domain: WebsiteDomain, limit }),
  z.strictObject({ product: z.literal('gap'), domain: WebsiteDomain, own: WebsiteDomain, limit }),
])
const supplierPlan = z.object({
  relayParts: store.RelayParts.optional(),
  requests: z.array(request).min(1),
  keys: z.array(z.string()).optional(),
})

const Keys = z.array(keyword).min(1).max(runLimits.metricsPerOrder)
export function metricKeys(plan: store.TaskRow['plan']) {
  const parsed = Keys.safeParse(plan.keys)
  if (!parsed.success) throw new Fault('conflict')
  return parsed.data
}

// A batch of ideas can overlap another order on just one keyword.
export function expansionNames(plan: store.TaskRow['plan']) {
  const parsed = supplierPlan.safeParse(plan)
  if (!parsed.success) throw new Fault('conflict')
  const name = (product: string, subject: string) =>
    JSON.stringify([plan.market, plan.language, product, subject])
  return parsed.data.requests.flatMap((r) => {
    if (r.product === 'relatedKeywords' || r.product === 'keywordSuggestions')
      return [
        name(
          r.product === 'keywordSuggestions' && r.questions ? 'questions' : r.product,
          fold(r.keyword),
        ),
      ]
    if (r.product === 'keywordIdeas') return r.keywords.map((keyword) => name(r.product, fold(keyword)))
    if (r.product === 'domainSnapshot' || r.product === 'gap') return [name(r.product, r.domain)]
    return []
  })
}

export function discoverySupplier(
  deps: Pick<RunnerDeps, 'profile' | 'former' | 'supplier'>,
  task: Pick<store.Claimed, 'organizationId' | 'workspaceId' | 'customerId' | 'plan'>,
  run: Pick<store.RunRow, 'market' | 'language'>,
) {
  // Never switch a queued purchase to a file profile or a different workspace.
  const scope = { org: task.organizationId, site: task.workspaceId, customer: task.customerId }
  // After a change of the source a started research ends with its own account.
  const { binding: bound } = task.plan
  const former = deps.former?.()
  const profile =
    former && z.object({ grantId: z.literal(former.grantId) }).safeParse(bound).success
      ? former
      : deps.profile().dataforseo
  const own =
    profile?.opened &&
    (profile.settings.keywords || task.plan.relayParts) &&
    profile.validUntil > Date.now()
      ? profile
      : null
  const market = own && own === former ? workspaceSupplier(own, scope) : deps.supplier(scope)
  const binding = task.plan.channel === 'cloud' ? hostedBinding(market) : own && discoveryBinding(own)
  if (!market || !binding) return null
  const plan = supplierPlan.safeParse(task.plan).data
  if (
    !plan ||
    !isDeepStrictEqual(task.plan.binding, binding) ||
    !isDeepStrictEqual(task.plan.maximumUsd, plan.requests.map(maximumUsd)) ||
    task.plan.market !== run.market ||
    task.plan.language !== run.language
  )
    return null

  if (own && !market.wallet && !isDeepStrictEqual(market, workspaceSupplier(own, scope))) return null
  return { market, binding, plan: { ...plan, eurPerUsd: binding.eurPerUsd } }
}
