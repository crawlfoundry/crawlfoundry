import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditedFound, ResearchSummary, SerpCourseView } from '@crawlfoundry/contracts/agent/research'
import { courseCsv } from '@crawlfoundry/core/result-pages'
import { agentServer } from '../agent.ts'
import { serpShop } from '../serp-purchases.ts'
import { monthsAgo, pastPages, resultPage, usualHits } from '../serp-supplier.ts'
import { setup } from '../setup.ts'

const market = { market: 'DE', language: 'de' } as const

async function hide(starts: string) {
  await using t = await setup()
  await using server = await agentServer(t)
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const created = await server.call(mcp, 'research_start', {
    action: 'start',
    seeds: ['Rosen', 'Tulpen'],
    ...market,
  })
  assert.equal(created.status, 200, created.text)
  const { run, keywords, hidden } = ResearchSummary.parse(created.body.data)
  assert.deepEqual([keywords, hidden], [2, 0])
  const path = `/api/v1/sites/${t.fixture.a}/research-runs/${run}/keywords`
  const edit = await server.rest(api, 'PATCH', path, { filter: { starts }, hidden: true })
  if (starts === '%') {
    assert.equal(edit.status, 400)
    assert.partialDeepStrictEqual(edit.body, {
      error: 'invalid_request',
      fields: [{ path: 'filter.starts', issue: 'use_letters_or_numbers' }],
    })
  }
  const refused = edit.status === 400 && edit.body.error === 'invalid_request'
  if (!refused) assert.equal(edit.status, 200, edit.text)
  const summary = await server.call(mcp, 'research_get', { view: 'summary', run })
  assert.equal(summary.status, 200, summary.text)
  const after = ResearchSummary.parse(summary.body.data)
  return {
    changed: refused ? 0 : EditedFound.parse(edit.body.data).changed,
    visible: after.keywords,
    hidden: after.hidden,
  }
}

await test('Ein Präfix ohne Buchstaben oder Zahlen darf nicht alle Treffer ausblenden', async () => {
  assert.deepEqual(
    await hide('%'),
    { changed: 0, visible: 2, hidden: 0 },
    'Weder Rosen noch Tulpen beginnen mit %. Beide müssen sichtbar bleiben',
  )
})

await test('Ein lesbares Präfix schränkt die Sammeländerung ein', async () => {
  assert.deepEqual(await hide('Ros'), { changed: 1, visible: 1, hidden: 1 }, 'Nur Rosen beginnt mit Ros')
})

async function course(kind: 'pages' | 'history', readable: boolean) {
  await using resources = new AsyncDisposableStack()
  const at = kind === 'pages' ? Date.now() : monthsAgo(1)
  let domain = ''
  const t = await serpShop(resources, (request) => {
    const absent = request.body?.includes('carport')
    const hits = usualHits(absent ? 'rival.example' : domain)
    const raw = kind === 'pages' ? resultPage(request, hits, at) : pastPages(request, [{ at, hits }])
    if (readable || absent) return raw
    // Keep the domain and rank 3, omit just its URL.
    const partial = raw.replace(`,"url":"https://${domain}/gartenhaus"`, '')
    assert.notEqual(partial, raw)
    return partial
  })
  domain = t.domain
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const phrases = readable ? ['gartenhaus'] : ['gartenhaus', 'carport']
  const offer = await t.price(program, kind, { ...market, phrases })
  await t.confirm(program, offer.previewId)
  await t.drain()
  async function places(phrase: string) {
    const reply = await t.server.call(program, 'serp_get', { view: 'course', ...market, phrase })
    const { months, sites } = t.data(SerpCourseView, reply)
    const source = kind === 'pages' ? 'measured' : 'archive'
    const index = months.findIndex((month) => month.from === source)
    const [own] = sites
    assert.ok(index >= 0 && own?.own)
    assert.ok(
      sites.some((site) => site.positions[index] === 10),
      'Rang 10 bleibt belegt',
    )
    return { month: months[index], own }
  }
  const found = await places('gartenhaus')
  if (readable) {
    assert.equal(found.month?.unknown, undefined)
    assert.ok(found.own.positions.includes(3), 'Die lesbare eigene URL muss Platz 3 belegen')
    return
  }
  assert.ok(
    found.own.positions.every((rank) => rank === null),
    'Eine Domain allein belegt Platz 3 nicht',
  )
  assert.deepEqual(found.month?.unknown, [3])
  const file = (phrase: string) =>
    courseCsv(t.app, t.fixture.owner, t.fixture.a, {
      ...market,
      phrase,
      device: 'desktop',
      location: null,
    })
  assert.match((await file('gartenhaus'))[1] ?? '', /"unknown"/)
  assert.doesNotMatch((await file('carport'))[1] ?? '', /"unknown"/)
  assert.notDeepEqual(
    found,
    await places('carport'),
    'Der Verlauf muss einen unlesbaren Rang 3 von zehn sicher fremden Treffern unterscheiden',
  )
}

await test('Unbekannter Rang im Verlauf einer Ergebnisseite', () => course('pages', false))
await test('Eigene URL auf der Ergebnisseite', () => course('pages', true))
await test('Unbekannter Rang im gekauften Archivmonat', () => course('history', false))
await test('Eigene URL im Archivmonat', () => course('history', true))
