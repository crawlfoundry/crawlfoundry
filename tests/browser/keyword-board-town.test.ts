// The board with a chosen town: which figures its cards name and what decides their order.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordRow, KeywordStages, KeywordTotals } from '@crawlfoundry/contracts/keywords'
import { withComponent } from './component-page.ts'

const site = '00000000-0000-4000-8000-000000000001'
const at = Date.UTC(2026, 11, 20)
const stages = KeywordStages.parse({
  workspaceId: site,
  stages: [{ key: 'backlog', name: null, color: 'slate', count: 5 }],
})
const totals = KeywordTotals.parse({
  place: {
    code: 1004234,
    name: 'Munich,Bavaria,Germany',
    town: 'Munich',
    labelDe: 'München',
    region: 'Bavaria',
    kind: 'City',
  },
  retired: false,
  volume: 130,
  states: { value: 3, none: 0, omitted: 0, open: 2, refused: 0 },
  demand: [],
  since: at,
})
// The country ranks these keywords the other way round, so a wrong order shows at once.
const rows = [
  { phrase: 'zahnarzt', local: 90, national: 500 },
  { phrase: 'implantat', local: 40, national: 9000 },
  { phrase: 'bleaching', local: 0, national: 700 },
  { phrase: 'krone', local: null, national: 12000 },
  { phrase: 'prothese', local: null, national: null },
].map(({ phrase, local, national }, index) =>
  KeywordRow.parse({
    id: `10000000-0000-4000-8000-00000000000${index + 1}`,
    phrase,
    topic: null,
    source: 'manual',
    lists: [],
    status: 'backlog',
    tags: [],
    tracked: false,
    createdAt: at,
    updatedAt: at,
    version: 1,
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    local: {
      state: local === null ? 'open' : 'value',
      volume: local,
      competition: null,
      cpc: null,
      trend: [],
      observedAt: local === null ? null : at,
      spelled: null,
      shared: 0,
    },
    metrics:
      national === null
        ? null
        : {
            kind: 'metrics',
            source: 'manual',
            observedAt: at,
            costCents: 0,
            value: {
              volume: national,
              difficulty: null,
              competition: null,
              cpc: null,
              intent: null,
              trend: [],
            },
          },
    position: null,
    previous: null,
  }),
)
// The played library sorts by the order it is asked for, rows without a figure come last.
const component = `
  import {createRoot} from 'react-dom/client'
  import {QueryClient,QueryClientProvider} from '@tanstack/react-query'
  import {PageContext,SessionContext} from './context.ts'
  import {translator} from './messages.ts'
  import {KeywordBoard} from './keyword-library-board.tsx'
  import {readState} from './keyword-library-state.ts'
  const root=createRoot(document.getElementById('root'))
  const figure={localVolume:(row)=>row.local?.volume,volume:(row)=>row.metrics?.value.volume}
  function App({view,locale,search,rows,totals,stages}) {
    const library=async(filter)=>{
      document.body.dataset.asked=JSON.stringify({place:filter.place,order:filter.order,desc:filter.desc})
      const value=(row)=>figure[filter.order](row)??null
      const items=rows
        .map(({local,...row})=>filter.place===undefined?row:{...row,local})
        .sort((a,b)=>value(a)===null?1:value(b)===null?-1:(value(a)-value(b))*(filter.desc?-1:1))
      return {workspaceId:'${site}',page:filter.page,total:items.length,items,
        ...(filter.place!==undefined&&{local:totals})}
    }
    const page={locale,t:translator(locale),generation:1,path:'/keywords',search:{},go:()=>undefined,
      client:{library,keywordStages:async()=>stages},
      feed:{getSnapshot:()=>({generation:1}),refresh:()=>undefined,fail:()=>undefined},
      site:{workspaceId:'${site}',organizationId:'${site}',accessRevision:'a',revision:1}}
    return <SessionContext.Provider value={page}><PageContext.Provider value={page}>
      <main data-view={view}><KeywordBoard filter={readState(search,'',25).filter} tags={[]}
        editable={false} busy={false} open={()=>undefined} move={()=>undefined}/></main>
    </PageContext.Provider></SessionContext.Provider>
  }
  window.addEventListener('show',({detail})=>root.render(
    <QueryClientProvider client={new QueryClient()} key={detail.view}><App {...detail}/></QueryClientProvider>))
`
const town = { kbPlace: 1004234, kwMarket: 'DE', kwLanguage: 'de' }

await test('board cards name the town and the country, and the first figure decides their order', async () => {
  await withComponent(component, async (page, mount) => {
    page.setDefaultTimeout(20_000)
    await page.route('http://board.test/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Test</title><div id="root"></div>',
      }),
    )
    await page.goto('http://board.test/')
    await mount()
    let view = 0
    const show = async (search: object, locale: 'de' | 'en' = 'de') => {
      const detail = { view: ++view, locale, search, rows, totals, stages }
      await page.evaluate((value) => {
        window.dispatchEvent(new CustomEvent('show', { detail: value }))
      }, detail)
      const cards = page.locator(`main[data-view="${view}"] .kb-card`)
      await cards.nth(rows.length - 1).waitFor()
      return {
        asked: JSON.parse((await page.locator('body').getAttribute('data-asked')) ?? 'null') as unknown,
        cards: await cards.evaluateAll((all) =>
          all.map((card) => {
            const figures = [...card.querySelectorAll('.kb-facts > span')]
            return [
              card.querySelector('.kb-phrase')?.textContent,
              ...(figures.length ? figures : [card.querySelector('.kb-facts')]).map(
                (x) => x?.textContent,
              ),
            ]
          }),
        ),
        titles: await cards
          .first()
          .locator('.kb-facts > span')
          .evaluateAll((all) => all.map((x) => x.getAttribute('aria-description')?.split('. ')[0])),
      }
    }

    const local = await show(town)
    assert.deepEqual(local.asked, { place: 1004234, order: 'localVolume', desc: true })
    // Zero is a figure. A keyword the town has none for never borrows that of the country.
    assert.deepEqual(local.cards, [
      ['zahnarzt', '90 München', '500 Deutschland'],
      ['implantat', '40 München', '9.000 Deutschland'],
      ['bleaching', '0 München', '700 Deutschland'],
      ['krone', '12.000 Deutschland'],
      ['prothese', 'Ohne Messwerte'],
    ])
    assert.deepEqual(local.titles, ['Volumen München', 'Volumen Deutschland'])

    const rising = await show({ ...town, kbSort: 'localVolume', kbAsc: '1' })
    assert.deepEqual(
      rising.cards.map(([phrase, first]) => [phrase, first]),
      [
        ['bleaching', '0 München'],
        ['implantat', '40 München'],
        ['zahnarzt', '90 München'],
        ['krone', '12.000 Deutschland'],
        ['prothese', 'Ohne Messwerte'],
      ],
    )

    const english = await show(town, 'en')
    assert.deepEqual(english.cards[1], ['implantat', '40 Munich', '9,000 Germany'])

    // Without a town the board stays as it was: one figure without an area.
    const plain = await show({})
    assert.deepEqual(plain.asked, { order: 'volume', desc: true })
    assert.deepEqual(plain.cards, [
      ['krone', '12.000 Suchen'],
      ['implantat', '9.000 Suchen'],
      ['bleaching', '700 Suchen'],
      ['zahnarzt', '500 Suchen'],
      ['prothese', 'Ohne Messwerte'],
    ])
    assert.deepEqual(plain.titles, ['Volumen'])
  })
})
