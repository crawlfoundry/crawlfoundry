import { readFileSync } from 'node:fs'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { digest } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import type { ProviderHub } from '@crawlfoundry/core/provider-settings'
import {
  redeliverAreaRun,
  redeliverKeywordOrder,
  reviewDiscoveryReceipt,
} from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'

// Run separately from the purchase queues, with exactly one order selected
// by the operator. Report counts only, never terms, addresses or ticket IDs.
export async function redeliverFromHub(
  db: Database,
  hub: ProviderHub,
  job: KeywordDelivery,
  mode: 'missing' | 'all' | 'area' | 'discovery' = 'missing',
) {
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') return null
  await hub.refresh()
  const scope = await hub.scopeOf(job.workspaceId)
  if (scope?.org !== job.organizationId) return null
  if (mode === 'discovery') return reviewDiscoveryReceipt(db, hub, job)
  const config = hub.supplier(scope)
  const source = config && keywordSource(config)
  if (!source) return null
  const current = async () => {
    await hub.refresh()
    return hub.supplier(scope) === config
  }
  if (mode === 'area') return redeliverAreaRun(db, job, source, current)
  return redeliverKeywordOrder(db, job, source, current, undefined, mode === 'all')
}

export function selectedOrder(env: NodeJS.ProcessEnv) {
  let id = env.CF_ORDER_ID
  if (env.CF_ORDER_REF !== undefined) {
    if (id !== undefined) throw new Error('Ambiguous delivery')
    id = readFileSync(0, 'utf8')
    if (digest(id) !== env.CF_ORDER_REF) throw new Error('Mismatched delivery reference')
  }
  return KeywordDelivery.parse({
    v: 1,
    id,
    organizationId: env.CF_ORGANIZATION_ID,
    workspaceId: env.CF_WORKSPACE_ID,
  })
}
