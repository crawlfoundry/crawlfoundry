import { reply } from './model-orders.ts'
import {
  GridPreview,
  GridSchedulePreview,
  sample,
  SearchPreview,
} from '@crawlfoundry/contracts/agent/local'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  BusinessSearchConfig,
  coordinateKey,
  mapsDepth,
  type AreaGridConfig,
  type AreaSchedule,
} from '@crawlfoundry/contracts/documents'
import { Fault, gridChoice } from '../index.ts'
import { townOf } from '../market-places.ts'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import { allGrids, placed, spoken } from './local-grids.ts'
import { landOf } from './local-work.ts'
import { homeOf } from './measuring.ts'
import { fewer, previewed, previewedWithin } from './purchases.ts'
import { profilesPreview, reviewsPreview } from './local-profiles.ts'
import { capability, tool, type Call } from './registry.ts'

const within = <T>(few: readonly T[], all: readonly T[]) => few.every((item) => all.includes(item))
// Two descriptions of the same place, so a purchase adds no second grid for it.
const sameSpot = (a: AreaGridConfig, b: AreaGridConfig) =>
  a.business?.id === b.business?.id &&
  coordinateKey(a.center) === coordinateKey(b.center) &&
  (['radiusM', 'grid', 'depth', 'market', 'language', 'surface'] as const).every(
    (name) => a[name] === b[name],
  )
const known = ({ id, version }: AreaSchedule) => ({ id, version })

type Wanted = Omit<GridPreview, 'fresh' | 'maxCents'>
async function chosen(call: Call, { gridId, keywords, devices, ...asked }: Wanted) {
  const grids = await allGrids(call)
  if (!gridId) {
    if (!keywords) throw wrong('keywords', 'required')
    const config = await placed(call, { keywords, ...asked, ...(devices && { devices }) })
    const grid = grids.find(
      (item) =>
        sameSpot(item.config, config) &&
        within(config.keywords, item.config.keywords) &&
        within(config.devices, item.config.devices),
    )
    return { grid: grid ? known(grid) : null, config }
  }
  const [extra] = Object.keys(asked)
  if (extra) throw wrong(extra, 'unrecognized_keys')
  const grid = grids.find(({ id }) => id === gridId)
  if (!grid) throw new Fault('not_found')
  spoken(keywords)
  const config = gridChoice(grid.config, { keywords, devices })
  return { grid: known(grid), config }
}

const gridPreview = capability({
  id: 'local.grid_preview',
  right: 'buy',
  title: { de: 'Preis einer lokalen Messung', en: 'Price of a local measurement' },
  text: {
    de: 'Preis einer einmaligen Messung im Raster, für ein gespeichertes Raster oder einen neuen Ort. Kauft nichts.',
    en: 'Price of measuring a grid once, a saved one or a new place, which the purchase then saves. Buys nothing.',
  },
  input: GridPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/measurements/preview' },
  idempotent: true,
  additive: true,
  example: { gridId: sample.grid },
  async run(call, { fresh = false, maxCents, ...wanted }) {
    const wish = await chosen(call, wanted)
    if (maxCents === undefined) return previewed(call, 'local.grid', { ...wish, fresh })
    const { keywords, grid } = wish.config
    // A saved or named grid stays. Otherwise fewer points come before fewer keywords.
    const sizes = wanted.gridId || wanted.grid ? [grid] : ([grid, '3x3'] as const)
    const least = sizes.at(-1) ?? grid
    const smaller = (count: number, size: typeof grid) => ({
      input: async () => {
        const less = { keywords: keywords.slice(0, count), ...(size !== grid && { grid: size }) }
        return { ...(await chosen(call, { ...wanted, ...less })), fresh }
      },
      ...{ count, grid: size },
    })
    const choices = [
      ...sizes.map((size) => smaller(keywords.length, size)),
      ...fewer(keywords.length).map((count) => smaller(count, least)),
    ]
    return previewedWithin(call, 'local.grid', choices, maxCents)
  },
})
const schedulePreview = capability({
  id: 'local.schedule_preview',
  right: 'buy',
  title: { de: 'Preis einer Messreihe', en: 'Price of a grid schedule' },
  text: {
    de: 'Zeigt den nächsten Termin und den Höchstbetrag je Messung und für alle ausstehenden Messungen. Erst die Bestätigung startet die Reihe.',
    en: 'Shows the next date and the maximum per run and for all remaining runs. Only confirmation starts the schedule.',
  },
  input: GridSchedulePreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/grids/{gridId}/preview' },
  idempotent: true,
  additive: true,
  example: { gridId: sample.grid, version: 0 },
  run: (call, input) => previewed(call, 'local.schedule', input),
})
const searchPreview = capability({
  id: 'local.search_preview',
  right: 'buy',
  title: { de: 'Preis einer Suche nach einem Unternehmen', en: 'Price of finding a business' },
  text: {
    de: 'Preis, um ein Unternehmen nach Namen in einem Ort auf Google Maps zu suchen. Kauft und speichert nichts.',
    en: 'Price of looking a business up by name in one town on Google Maps. Buys and saves nothing.',
  },
  input: SearchPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/business-searches/preview' },
  idempotent: true,
  additive: true,
  example: { phrase: 'gärtnerei', place: 1004074 },
  async run(call, { phrase, place, market, language, fresh = false }) {
    spoken([phrase])
    const home = await homeOf(call)
    const land = await landOf(call, market)
    const town = await townOf(call.db, call.actor, call.site.id, land, place)
    if (!town) throw new Fault('not_found')
    const config = programInput(BusinessSearchConfig, {
      ...{ surface: 'maps', grid: 'point', engine: 'google', devices: ['mobile'], depth: mapsDepth },
      ...{ market: land, language: language ?? home.language, keywords: [phrase] },
      place: { code: town.code, name: town.name },
    })
    return previewed(call, 'local.search', { config, fresh })
  },
})
export const localPurchases = [
  tool(
    {
      name: 'local_preview',
      title: { de: 'Preise lokaler Daten', en: 'Prices of local data' },
      text: {
        de: 'Zeigt vor dem Kauf, was lokale Daten kosten. schedule: Entwurf mit gridId und version starten oder mit resume eine Reihe fortsetzen. Lege Beginn, Rhythmus und Laufzahl in local_save fest. Jede Messung kostet erneut. grid: ein Raster über einem Ort einmal messen, gespeichert (gridId) oder neu mit center und für Google Maps zusätzlich businessId. search: ein Unternehmen nach Namen in einem Ort finden. profiles: Kategorien, Öffnungszeiten, Kontakt und Bewertung gespeicherter Unternehmen, eigener wie fremder. reviews: ihre neuesten Rezensionen mit Antwort. Mit reply kannst du einen Antwortentwurf anfragen. Messungen und Suchen, die jünger als ein Tag sind, und Profile und Rezensionen der letzten sieben Tage kosten nichts. maxCents findet das größte Raster für einen Betrag. Kauft nichts. Danach purchases_confirm. Lesen mit local_get oder local_businesses.',
        en: 'Shows before buying what local data costs. schedule: start a saved draft with gridId and version, or resume a paused grid with resume true. Set cadence, maximumRuns and firstAt with local_save. Each date measures again. grid: measure a grid over a town once, a saved one (gridId) or a new place with center and, for Google Maps, businessId. 5x5 points if left out, a new place is saved as a grid when bought. search: find a business by name in a town, when it is not saved yet. profiles: categories, opening hours, contact and rating of saved businesses on Google Maps, own ones and rivals. reviews: their newest reviews with the answers, ready after a few minutes. Use reply to preview a reply draft. Measurements and searches less than a day old, profiles and reviews younger than seven days are reused for free. maxCents finds the largest grid for a given amount. Buys nothing. Then purchases_confirm with previewId within five minutes. The run appears in runs_get once it starts, a large grid may wait until midnight UTC. Read a grid with local_get, everything else with local_businesses.',
      },
    },
    {
      action: {
        ...{ grid: gridPreview, schedule: schedulePreview, search: searchPreview },
        ...{ profiles: profilesPreview, reviews: reviewsPreview, reply },
      },
    },
  ),
]
