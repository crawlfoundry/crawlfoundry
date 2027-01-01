import { sorted } from '@crawlfoundry/contracts/agent/common'
import { rankDepths, type RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { MeasurePreview, sample } from '@crawlfoundry/contracts/agent/rankings'
import { Fault, missedKeywords, tableKeywords, watchedOf } from '../index.ts'
import { previewDefaults } from '../purchases/keywords.ts'
import { wrong } from './execute.ts'
import { rankSpan } from './measuring.ts'
import { fewer, previewed, previewedWithin } from './purchases.ts'
import { tableQuery } from './ranking-query.ts'
import { capability, tool, type Call } from './registry.ts'

type Choice = Omit<MeasurePreview, 'depth' | 'fresh' | 'maxCents'>
async function chosen(call: Call, { keywordIds, runId, first, sort, filter, measured }: Choice) {
  const { db, actor, site } = call
  const narrowed = Object.entries({ filter, measured, sort, first }).find(([, value]) => value)
  const named = keywordIds ? 'keywordIds' : runId ? 'runId' : null
  if (named && narrowed) throw wrong(narrowed[0], 'unrecognized_keys')
  if (keywordIds && runId) throw wrong('runId', 'unrecognized_keys')
  if (runId) return missedKeywords(db, actor, site.id, runId)
  if (keywordIds) {
    const wanted = [...new Set(keywordIds)]
    const watched = await watchedOf(db, actor, site.id, wanted)
    if (watched.length < wanted.length) throw wrong('keywordIds', 'not_watched')
    return { ids: wanted, depth: null }
  }
  const { by, desc } = sorted(sort ?? 'position')
  const query = tableQuery(rankSpan(call, {}, '1m').period, {
    filter: { ...filter, tracked: true },
    measured,
  })
  const ids = await tableKeywords(db, actor, site.id, { ...query, sort: by, desc }, first)
  return { ids, depth: null }
}

const preview = capability({
  id: 'rankings.preview',
  right: 'buy',
  title: { de: 'Preis einer Ranking-Messung', en: 'Price of a ranking measurement' },
  text: {
    de: 'Zeigt vor dem Kauf, was es kostet, beobachtete Keywords jetzt bei Google zu messen: alle, eine Auswahl, benannte oder was ein Lauf nicht geliefert hat, bis zu 1.000 auf einmal. Was heute schon gemessen wurde, kostet nichts. maxCents findet die größte Messung für einen Betrag. maximumCents hält eine zweite Messung zurück, expectedCents nennt den Preis ohne sie. Kauft nichts. Für einmalige Daten zu beliebigen Begriffen nimm keyword_data_preview.',
    en: 'Shows before buying what it costs to measure watched keywords on Google now: all of them, a choice such as the best 20, named ones or what a run did not deliver, up to 1,000 at once. What was measured within the last day is reused for free. Buys nothing. maxCents finds the largest measurement for a given amount in one call. maximumCents holds a second measurement back, expectedCents is what it costs without one. Then purchases_confirm with previewId within five minutes. runs_get follows the measurement, rankings_keywords shows the new positions. For one-off data on arbitrary phrases use keyword_data_preview.',
  },
  input: MeasurePreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/rankings/measurements/preview' },
  idempotent: true,
  additive: true,
  example: { keywordIds: [sample.keyword] },
  async run(call, { depth, fresh = false, maxCents, ...choice }) {
    const { ids, depth: missed } = await chosen(call, choice)
    if (!ids.length) {
      if (choice.runId) throw new Fault('not_found')
      throw new Fault('not_found', { fields: [{ path: 'keywordIds', issue: 'not_watched' }] })
    }
    const named = missed ?? depth
    const defaults = named ? undefined : await previewDefaults(call.db, call.actor, call.site.id)
    const ceiling = named ?? (defaults?.revision ? defaults.depth : 100)
    const wish = (count: number, depth: RankDepth) => ({
      input: () => ({ ids: ids.slice(0, count).sort(), depth, fresh }),
      ...{ count, depth },
    })
    if (maxCents === undefined)
      return previewed(call, 'rankings.measurement', wish(ids.length, ceiling).input())
    // A named depth stays. Otherwise all keywords in a shallower search come before fewer of them.
    const depths = named ? [named] : rankDepths.filter((d) => d <= ceiling).reverse()
    const least = depths.at(-1) ?? 10
    const choices = [
      ...depths.map((depth) => wish(ids.length, depth)),
      ...fewer(ids.length).map((count) => wish(count, least)),
    ]
    return previewedWithin(call, 'rankings.measurement', choices, maxCents)
  },
})
export const rankingPurchases = [
  tool({ name: 'rankings_preview', title: preview.title, text: preview.text }, preview),
]
