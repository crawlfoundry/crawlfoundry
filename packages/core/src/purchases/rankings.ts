import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MeasureOrder } from '@crawlfoundry/contracts/agent/rankings'
import { ConfirmBatch } from '@crawlfoundry/contracts/keyword-orders'
import { bulkLimit, KeywordId } from '@crawlfoundry/contracts/keywords'
import type { ExportQuery } from '@crawlfoundry/contracts/rankings'
import { keywords, rankings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from '../fault.ts'
import { keywordBatches } from '../keyword-order-batch.ts'
import { keywordOrderService } from '../keyword-orders.ts'
import { moduleCommand, moduleQuery } from '../modules.ts'
import { acceptBatch, batchOffer } from './keywords.ts'
import { purchaseSource, type PurchaseDeps } from './source.ts'

// Positions of watched keywords, measured now. What was measured today is left out.
export const rankingMeasurement = ({ keywordRates }: PurchaseDeps) =>
  purchaseSource({
    kind: 'rankings.measurement',
    input: MeasureOrder,
    order: ConfirmBatch,
    async offer({ db, actor, site }, { ids, depth, fresh }) {
      const service = keywordBatches(keywordOrderService(db, keywordRates))
      const found = await service.quote(
        actor,
        site,
        { kind: 'tracking', depth, fresh: true, selection: { kind: 'ids', ids } },
        { reuse: !fresh },
      )
      // Never fewer keywords than asked for without a word.
      if (found.left) throw new Fault('limit_reached')
      return batchOffer(found)
    },
    accept: acceptBatch(keywordRates),
  })

// The keywords a preview measures. It stores them, so a person approves exactly these.
const Chosen = z.array(KeywordId)
export function tableKeywords(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  query: ExportQuery,
  first?: number,
) {
  return moduleQuery('keywords', db, actor, site, Chosen, async (tx, s) => {
    const ids = await rankings.selection(tx, s, query)
    if (!first && ids.length > bulkLimit) throw new Fault('limit_reached')
    return ids.slice(0, first)
  })
}
export function watchedOf(db: Database, actor: Principal, site: WorkspaceId, ids: string[]) {
  return moduleQuery('keywords', db, actor, site, Chosen, async (tx, s) => {
    const rows = await keywords.selected(tx, s, Chosen.parse(ids))
    if (rows.length !== ids.length) throw new Fault('not_found')
    return rows.filter((row) => row.tracked).map(({ id }) => id)
  })
}
// What a measurement did not deliver, at the depth it asked for.
export function missedKeywords(db: Database, actor: Principal, site: WorkspaceId, run: string) {
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    const missing = await rankings.orderMissing(tx, s, run)
    if (!missing) throw new Fault('not_found')
    return { depth: missing.depth, ids: Chosen.parse(missing.ids) }
  })
}
