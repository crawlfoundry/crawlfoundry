import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { LocalVolumeWish } from '@crawlfoundry/contracts/agent/keyword-data'
import type { PurchaseKind } from '@crawlfoundry/contracts/agent/purchases'
import { Preferences } from '@crawlfoundry/contracts/settings'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { ConfirmLocalVolume, localVolumeLimit } from '@crawlfoundry/contracts/local-volume'
import {
  keywordDiscovery as store,
  keywords,
  localVolume as records,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { decimal, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { candidateFilter } from '../keyword-discovery-enrich.ts'
import { currentRun } from '../keyword-discovery-runs.ts'
import { buyLocalVolume, quoteLocalVolume } from '../local-volume.ts'
import { moduleQuery } from '../modules.ts'
import { usualPayer } from './payer.ts'
import { newKeywordCount, savePhrases } from './keywords.ts'
import { purchaseSource, shortPrice, type PurchaseDeps } from './source.ts'

// Search volume of one town. One order has one price, whatever the number of keywords.
const localVolume =
  (kind: PurchaseKind) =>
  ({ supplier }: PurchaseDeps) =>
    purchaseSource({
      kind,
      input: LocalVolumeWish,
      order: ConfirmLocalVolume.extend({ add: LocalVolumeWish.shape.add }),
      async offer({ db, actor, site }, { fresh, add, ...wish }) {
        const quote = await quoteLocalVolume(db, actor, site, { ...wish, refresh: fresh }, supplier)
        if (quote.closed) throw new Fault('not_configured')
        const { offer, ordered, stored, storedSince, waiting } = quote
        const linked = offer?.payer === 'connect'
        const price = offer?.pricing?.externalUsd ?? decimal(BigInt(offer?.maximumCents ?? 0), 100n)
        const running = waiting
          ? await moduleQuery('keywords', db, actor, site, z.array(z.string()), async (tx, s) =>
              (await records.orders(tx, s))
                .filter((order) => order.settledAt === null && order.place.code === wish.place)
                .map(({ id }) => id),
            )
          : []
        return {
          payer: linked ? 'connect' : usualPayer(db),
          items: offer
            ? [
                {
                  item: 'local_search_volume',
                  quantity: ordered,
                  unitPrice: '0',
                  fee: shortPrice(decimal(units(price))),
                  cents: offer.maximumCents,
                },
              ]
            : [],
          reused: { count: stored, times: storedSince ? [storedSince] : [] },
          running,
          maximumCents: offer?.maximumCents ?? 0,
          supplierUsd: offer?.pricing?.externalUsd ?? null,
          eurPerUsd: offer?.pricing?.eurPerUsd,
          availableCents: offer?.availableCents ?? null,
          blocked: offer?.short ?? null,
          expiresAt: offer?.expiresAt ?? 0,
          quotes: offer ? [{ source: 'local_volume', id: offer.id }] : [],
          needs: [],
          ...(offer && add && { newKeywords: newKeywordCount(add) }),
          order: offer && {
            id: offer.id,
            confirmed: true as const,
            priceVersion: offer.priceVersion,
            maximumCents: offer.maximumCents,
            ...(offer.pricing && { externalUsd: offer.pricing.externalUsd }),
            ...(add && { add }),
          },
        }
      },
      async accept(call, { add, ...order }) {
        if (add) await savePhrases(call, add)
        await buyLocalVolume(call.db, call.actor, call.site, order, supplier)
      },
    })
export const keywordLocalVolume = localVolume('keywords.local_volume')
export const researchLocalVolume = localVolume('research.local_volume')

const Search = z.object({ market: Preferences.shape.market, language: Preferences.shape.language })
// Country and language of saved keywords, each pair once. An order takes one of them.
export function keywordSearches(db: Database, actor: Principal, site: WorkspaceId, ids: string[]) {
  return moduleQuery('keywords', db, actor, site, z.array(Search), async (tx, s) => {
    const rows = await keywords.selected(tx, s, z.array(KeywordId).parse(ids))
    if (rows.length !== new Set(ids).size) throw new Fault('not_found')
    return [...new Map(rows.map((row) => [`${row.market} ${row.language}`, row])).values()]
  })
}
// What a preview for a research stores: the chosen phrases, or the most searched without a
// volume for the town.
export function researchVolume(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  number: number,
  wish: { place: number; fresh: boolean; keys?: string[]; filter?: object },
) {
  const { place, fresh, keys, filter } = wish
  return currentRun(db, actor, site, number, LocalVolumeWish.nullable(), async (tx, s, run) => {
    const rows = keys
      ? await store.candidatesByKey(tx, s.site, run, [...new Set(keys)])
      : await store.candidateList(
          tx,
          s.site,
          run,
          candidateFilter({ ...filter, place, onlyOpen: !fresh, sort: 'volume', desc: true }),
        )
    if (keys && rows.length !== new Set(keys).size) throw new Fault('not_found')
    const phrases = rows.slice(0, localVolumeLimit).map(({ phrase }) => phrase)
    if (!phrases.length) return null
    const { market, language } = Search.parse(run)
    return { market, language, place, fresh, source: { kind: 'phrases' as const, phrases } }
  })
}
