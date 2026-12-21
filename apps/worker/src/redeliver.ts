import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import type { ProviderHub } from '@crawlfoundry/core/provider-settings'
import { redeliverAreaRun, redeliverKeywordOrder } from '@crawlfoundry/core/worker'
import type { Database } from '@crawlfoundry/database'

// Run separately from the purchase queues, with exactly one order selected
// by the operator. Report counts only, never terms, addresses or ticket IDs.
export async function redeliverFromHub(
  db: Database,
  hub: ProviderHub,
  job: KeywordDelivery,
  mode: 'missing' | 'all' | 'area' = 'missing',
) {
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') return null
  await hub.refresh()
  const scope = await hub.scopeOf(job.workspaceId)
  if (scope?.org !== job.organizationId) return null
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
  return KeywordDelivery.parse({
    v: 1,
    id: env.CF_ORDER_ID,
    organizationId: env.CF_ORGANIZATION_ID,
    workspaceId: env.CF_WORKSPACE_ID,
  })
}
