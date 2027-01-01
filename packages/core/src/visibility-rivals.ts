import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { poolHost } from '@crawlfoundry/contracts/competitors'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { AdoptedRivals, AdoptRivals } from '@crawlfoundry/contracts/visibility-summary'
import {
  agentContext,
  competitors,
  modules,
  settings,
  visibilitySummary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { store } from './documents.ts'
import { Fault } from './fault.ts'
import { knownBrand } from './known-brand.ts'
import { moduleCommand } from './modules.ts'

// A program has no settings of its own and reads the market of the website instead.
async function marketOf(tx: Tx, s: Scope, actor: Principal): Promise<Preferences['market'] | undefined> {
  if (actor.kind === 'session') return (await settings.preferences(tx, s)).market
  const home = (await agentContext.websites(tx))?.sites.find(({ id }) => id === s.site)
  return Preferences.shape.market.safeParse(home?.market).data
}

// Stores confirmed domains of the competitor analysis as competitors, with the name the product
// already knows. A domain that is stored by now is left as it is, so a repeated click adds nothing.
export function adoptRivals(db: Database, actor: Principal, workspace: WorkspaceId, input: AdoptRivals) {
  const wanted = new Set(AdoptRivals.parse(input).domains.map(poolHost))
  return moduleCommand('competition', db, actor, WorkspaceId.parse(workspace), async (tx, s) => {
    await modules.ensure(tx, s, 'keywords')
    await competitors.hold(tx, s)
    const pool = new Map((await competitors.confirmed(tx, s)).map((row) => [row.host, row]))
    const stored = new Set(
      (await visibilitySummary.competitors(tx, s)).map(({ body }) => poolHost(body.domain)),
    )
    const market = await marketOf(tx, s, actor)
    if (!market) throw new Fault('not_configured', { fields: [{ path: 'market', issue: 'required' }] })
    let added = 0
    for (const host of wanted) {
      const row = pool.get(host)
      if (!row) throw new Fault('conflict', { reason: 'confirm_competitor' })
      if (stored.has(host)) continue
      const brand = row.label?.trim() || knownBrand(await competitors.titles(tx, s, host), host)
      await store(tx, s, {
        id: DocumentId.parse(randomUUID()),
        version: null,
        title: brand || host,
        maximumCents: 0,
        body: { kind: 'competitor', domain: host, market, note: null, ...(brand && { brand }) },
      })
      added++
    }
    return AdoptedRivals.parse({ workspaceId: s.site, added })
  })
}
