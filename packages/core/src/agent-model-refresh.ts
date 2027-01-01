import type { AgentModelCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { agentModels, type Database } from '@crawlfoundry/database'
import { refreshCatalog, type CatalogStore } from './agent-model-catalog-source.ts'
import { providerHttp, type Transport } from './providers/provider-http.ts'

export function catalogStore(db: Pick<Database, 'process'>): CatalogStore {
  return {
    state: () => db.process((tx) => agentModels.state(tx)),
    save: (catalog: AgentModelCatalog, expected) =>
      db.process((tx) => agentModels.save(tx, catalog, expected)),
  }
}
// Call it as often as you like. It asks the public list at most once a day.
export const refreshModels = (db: Pick<Database, 'process'>, send: Transport, now = Date.now()) =>
  refreshCatalog({ store: catalogStore(db), send, now })

type Run = Database['process']
const pending = new WeakMap<Run, Promise<AgentModelCatalog | null>>()

async function check(run: Run, transport?: Transport) {
  // Commit the installation-wide claim before any public GET, even if it fails.
  const claim = await run(agentModels.claimPriceCheck)
  if (!claim) return null
  const store = catalogStore({ process: run })
  if (claim.claimed) {
    const result = await refreshCatalog({
      store,
      send: transport ?? providerHttp(undefined, 30_000),
      now: claim.at,
      afterRefusal: true,
    })
    if ('catalog' in result) return result.catalog
    if (result.status !== 'outrun') return null
  }
  // Another process may have published a newer list. Never use a pre-check price.
  const { catalog } = await store.state()
  return catalog && catalog.fetchedAt >= claim.at ? catalog : null
}

export function priceRefresh(run: Run, transport?: Transport) {
  return () => {
    const running = pending.get(run)
    if (running) return running
    const work = check(run, transport).finally(() => pending.delete(run))
    pending.set(run, work)
    return work
  }
}
