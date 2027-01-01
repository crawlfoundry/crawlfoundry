import { KeywordDataPreview } from '@crawlfoundry/contracts/agent/keyword-data'
import { sample } from '@crawlfoundry/contracts/agent/keywords'
import { localVolumeLimit } from '@crawlfoundry/contracts/local-volume'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { Fault, keywordIds, keywordSearches, savedPhrases } from '../index.ts'
import { previewDefaults } from '../purchases/keywords.ts'
import { wrong } from './execute.ts'
import { chosen } from './keyword-filter.ts'
import { homeOf } from './measuring.ts'
import { previewed } from './purchases.ts'
import { capability, tool, type Call } from './registry.ts'

type Choice = Pick<
  KeywordDataPreview,
  'keywordIds' | 'filter' | 'phrases' | 'market' | 'language' | 'device' | 'location'
>
// The keywords a preview is about. Phrases nobody saved yet come with add.
async function selected(call: Call, { keywordIds: named, filter, phrases, ...asked }: Choice) {
  const { db, actor, site } = call
  const [first, second] = Object.entries({ keywordIds: named, filter, phrases }).filter(
    ([, value]) => value,
  )
  if (!first) throw wrong('keywordIds', 'required')
  if (second) throw wrong(second[0], 'unrecognized_keys')
  if (!phrases) {
    const [stray] = Object.entries(asked).filter(([, value]) => value !== undefined)
    if (stray) throw wrong(stray[0], 'unrecognized_keys')
    const ids = named ?? (await keywordIds(db, actor, site.id, chosen(filter)))
    if (!ids.length) throw new Fault('not_found')
    return { ids: [...new Set(ids)].sort(), search: undefined, add: undefined }
  }
  const home = asked.market && asked.language ? undefined : await homeOf(call)
  const { market = home?.market, language = home?.language } = asked
  if (!market) throw wrong('market', 'required')
  if (!language) throw wrong('language', 'required')
  const { ids, missing } = await savedPhrases(db, actor, site.id, { market, language, phrases })
  // Saving keywords takes the right to change them, also when a purchase does it.
  if (missing.length && !call.as('keywords', 'write')) throw new Fault('forbidden')
  const defaults = missing.length ? await previewDefaults(db, actor, site.id) : undefined
  const add = defaults
    ? {
        market,
        language,
        phrases: missing.sort(),
        device: asked.device ?? defaults.device,
        location: asked.location === undefined ? defaults.place : asked.location,
      }
    : undefined
  return { ids: ids.sort(), search: { market, language }, add, defaults }
}

const preview = capability({
  id: 'keywords.data.preview',
  right: 'buy',
  title: { de: 'Preis für Keyword-Daten', en: 'Price of keyword data' },
  text: {
    de: 'Zeigt vor dem Kauf, was Suchvolumen, Schwierigkeit und Klickpreise, aktuelle Positionen oder das Suchvolumen einer Stadt für bis zu 1.000 gespeicherte Keywords oder 200 beliebige Begriffe (phrases) kosten, was davon schon gekauft vorliegt und ob das Budget reicht. Kauft und speichert nichts. Neue Begriffe legt erst der Kauf als Keywords an. Gekaufte Werte unter 30 Tagen (Positionen: ein Tag) kosten nichts. Selbst eingetragene zählen nicht dazu. Für beobachtete Keywords mit Ranking-Verlauf nimm rankings_preview.',
    en: 'Shows before buying what search volume, difficulty and click prices, current positions or the search volume of a town cost for up to 1,000 saved keywords or 200 phrases of your own, what of it was bought before and is free now, and whether the budget covers the rest. Buys and saves nothing. New phrases are saved as keywords by the purchase itself (newKeywords), so no keywords_save is needed before. Then purchases_confirm with previewId within five minutes. Bought values younger than 30 days (positions: one day) are reused. Figures entered by hand are not. For watched keywords with ranking history use rankings_preview.',
  },
  input: KeywordDataPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/keywords/data/preview' },
  idempotent: true,
  additive: true,
  example: { keywordIds: [sample.keyword, sample.planned] },
  async run(call, { data = 'metrics', depth, place, fresh = false, ...choice }) {
    if (depth && data !== 'positions') throw wrong('depth', 'unrecognized_keys')
    if (!place !== (data !== 'local_volume'))
      throw wrong('place', place ? 'unrecognized_keys' : 'required')
    const { ids, search: named, add, defaults } = await selected(call, choice)
    if (data === 'local_volume' && named)
      return previewed(call, 'keywords.local_volume', {
        ...{ ...named, place, fresh, source: { kind: 'phrases', phrases: choice.phrases } },
        ...(add && { add }),
      })
    if (data === 'local_volume') {
      if (ids.length > localVolumeLimit) throw new Fault('limit_reached')
      const [search, another] = await keywordSearches(call.db, call.actor, call.site.id, ids)
      // One order asks in one country and language.
      if (!search || another)
        throw wrong(choice.keywordIds ? 'keywordIds' : 'filter', 'several_languages')
      return previewed(call, 'keywords.local_volume', {
        market: search.market,
        language: search.language,
        ...{ place, fresh, source: { kind: 'ids', ids } },
      })
    }
    return previewed(call, 'keywords.data', {
      data,
      depth:
        data === 'positions'
          ? (depth ?? (defaults ?? (await previewDefaults(call.db, call.actor, call.site.id))).depth)
          : null,
      fresh,
      ids,
      ...(add && { add }),
    })
  },
})
export const purchaseTools = [
  tool({ name: 'keyword_data_preview', title: preview.title, text: preview.text }, preview),
]
