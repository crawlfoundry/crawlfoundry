import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { RefreshPreview, RefreshRequest } from '@crawlfoundry/contracts/keyword-refresh'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import { keywordInsights, settings, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import type { keywordBatches } from './keyword-order-batch.ts'
import type { keywordOrderService } from './keyword-orders.ts'
import { orderChunks, price, purchaseKey } from './keyword-quote.ts'
import { moduleQuery } from './modules.ts'

// What one order of keyword figures counts towards a limit. An own supplier account is measured
// by its exposure in EUR.
export function metricCents(rates: RateCard, quantity: number) {
  const { exposureCents, maximumCents } = price(rates, 'metrics', null, quantity)
  return rates.channel === 'selfhost' ? exposureCents : maximumCents
}

// The keywords whose orders together stay within the maximum, in the given order. Each
// order rounds on its own.
export function affordable(
  site: WorkspaceId,
  rates: RateCard,
  keywords: readonly Keyword[],
  maximum: number,
) {
  const chosen = new Set<Keyword['id']>()
  let left = maximum
  for (const chunk of orderChunks(site, 'metrics', keywords)) {
    // Every device of a phrase shares one purchase.
    const bought = new Set<string>()
    for (const keyword of chunk) {
      const key = purchaseKey(site, 'metrics', keyword)
      if (!bought.has(key) && metricCents(rates, bought.size + 1) > left) break
      bought.add(key)
      chosen.add(keyword.id)
    }
    if (bought.size) left -= metricCents(rates, bought.size)
  }
  return keywords.filter(({ id }) => chosen.has(id))
}

const Picked = z.object({
  total: z.int(),
  due: z.int(),
  unsuited: z.int(),
  limit: RefreshPreview.shape.limit,
  chosen: z.array(z.custom<Keyword>()),
})
// Finds outdated figures and prices them as ordinary keyword orders. It buys nothing: the
// quotes are confirmed with keywordBatches().admit, by a person or by a schedule.
export function keywordRefresh(
  orders: ReturnType<typeof keywordOrderService>,
  batches: ReturnType<typeof keywordBatches>,
) {
  async function preview(
    actor: Principal,
    site: WorkspaceId,
    input: RefreshRequest,
  ): Promise<RefreshPreview> {
    const { keywords, maximumCents, ...request } = RefreshRequest.parse(input)
    const { chosen, ...found } = await moduleQuery(
      'keywords',
      orders.db,
      actor,
      site,
      Picked,
      async (tx, s) => {
        if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
        const rates = orders.current(s)
        if (!rates) throw new Fault('not_configured')
        const { rows, ...state } = await keywordInsights.outdated(tx, s, { ...request, limit: keywords })
        const chosen = maximumCents === undefined ? rows : affordable(site, rates, rows, maximumCents)
        const limit: RefreshPreview['limit'] =
          chosen.length < rows.length ? 'maximum' : rows.length < state.due ? 'keywords' : null
        return { ...state, limit, chosen }
      },
    )
    const ids = chosen.map(({ id }) => id)
    return RefreshPreview.parse({
      ...found,
      waiting: found.due - ids.length,
      batch: ids.length
        ? await batches.quote(actor, site, {
            kind: 'metrics',
            depth: null,
            fresh: false,
            selection: { kind: 'ids', ids },
          })
        : null,
    })
  }
  return { preview }
}
