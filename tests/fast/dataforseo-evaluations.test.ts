import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import {
  discoveryOrder,
  read,
  readLater,
} from '../../packages/core/src/providers/dataforseo-discovery.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import type { MarketRequest } from '../../packages/core/src/providers/dataforseo-orders.ts'
import { withoutName } from '../../packages/core/src/reviewer-names.ts'
import {
  bulkFigures,
  businessListing,
  reviewDesk,
  searchCourses,
  yearly,
} from '../evaluation-supplier.ts'

// What the supplier answers for many domains, courses, listings and reviews, and what of it is taken.
const ask = (request: MarketRequest) => {
  const order = discoveryOrder(request, { market: 'DE' }, 'de', 'tag-1')
  const url = 'https://api.dataforseo.com/v3/' + products[request.product].path
  const sent: ProviderRequest = { method: 'POST', url, headers: {}, body: JSON.stringify([order.sent]) }
  return { order, sent }
}

function unknownTotal(raw: string) {
  const data = JSON.parse(raw) as { tasks: [{ result: [Record<string, unknown>] }] }
  data.tasks[0].result[0].total_count = null
  return JSON.stringify(data)
}

await test('figures belong to the targets as they were asked for', () => {
  const targets = ['a.example', 'www2.b.example', 'https://www.c.example/seite/']
  for (const [product, figure, first] of [
    ['bulkTraffic', 'search', 0.4],
    ['bulkRanks', 'authority', 0],
    ['bulkReferrers', 'domains', 0],
    ['bulkLinks', 'links', 0],
    ['bulkSpam', 'spam', 0],
  ] as const) {
    const { order, sent } = ask({ product, targets })
    const text = bulkFigures(sent, (_, n) => n * 7, ['www2.b.example']).replace(
      '"target":"https://www.c.example/seite/"',
      '"target":"www.c.example/seite"',
    )
    const found = read(text, order)
    assert.ok(found.ok && found.bought?.kind === 'figures', product)
    assert.equal(found.bought.figure, figure)
    assert.deepEqual(read(unknownTotal(text), order), found)
    const none = read(unknownTotal(bulkFigures(sent, () => 0, targets)), order)
    assert.ok(none.ok && none.bought?.kind === 'figures')
    assert.ok(none.bought.rows.every((row) => row.value === null))
    assert.deepEqual(
      found.bought.rows.map(({ target, value }) => [target, value]),
      [
        ['a.example', first],
        ['www2.b.example', null],
        ['https://www.c.example/seite/', 14 + first],
      ],
    )
    // A target nobody asked for makes the whole answer foreign.
    const other = read(text.replaceAll('"target":"a.example"', '"target":"fremd.example"'), order)
    assert.ok(!other.ok || !other.bought)
  }
})
await test('a course is read oldest first, and an unknown phrase is empty', () => {
  const { order, sent } = ask({ product: 'searchHistory', keywords: ['Gartenhaus', 'unbekannt'] })
  const text = searchCourses(sent, (phrase) => (phrase === 'Gartenhaus' ? yearly((m) => m * 10) : null))
  const found = read(text, order)
  assert.ok(found.ok && found.bought?.kind === 'courses')
  assert.deepEqual(read(unknownTotal(text), order), found)
  const none = read(unknownTotal(searchCourses(sent, () => null)), order)
  assert.ok(none.ok && none.bought?.kind === 'courses')
  assert.deepEqual(
    none.bought.rows.map((row) => row.months),
    [[], []],
  )
  const [first, second] = found.bought.rows
  assert.equal(first?.months.length, 48)
  assert.ok(first.months[0]!.month < first.months[47]!.month)
  assert.deepEqual(second, { phrase: 'unbekannt', months: [] })
  assert.equal(Number(found.costUsd), 0.01212)
})
const cid = '12368344280360434539'
await test('a listing keeps its facts and never its raw form', () => {
  const { order, sent } = ask({ product: 'businessProfile', place: { cid } })
  const listing = businessListing(sent)
  const found = read(listing, order)
  assert.deepEqual(read(unknownTotal(listing), order), found)
  assert.ok(found.ok && found.bought?.kind === 'listing')
  const { facts, stars, rating, votes } = found.bought
  assert.deepEqual([rating, votes, stars?.[5]], [4.4, 87, 56])
  assert.partialDeepStrictEqual(facts, {
    ...{ title: 'Gärtnerei Nord', category: 'Gärtnerei', categories: ['Gärtnerei', 'Blumenladen'] },
    ...{ claimed: true, status: 'open', photos: 4, website: 'https://nord.example/' },
    hours: [
      { day: 'monday', open: '09:00', close: '12:30' },
      { day: 'monday', open: '14:00', close: '18:00' },
    ],
    topics: [
      { word: 'rosen', reviews: 30 },
      { word: 'beratung', reviews: 12 },
    ],
  })
  // Another listing is no answer, and none at all is one.
  const other = read(businessListing(sent, { cid: '99' }), order)
  assert.ok(!other.ok || !other.bought)
  const incomplete = businessListing(sent, null).replace('"items_count":0', '"items_count":1')
  assert.equal(read(incomplete, order).ok, false)
  const empty = businessListing(sent, null)
  const none = read(empty, order)
  assert.deepEqual(read(unknownTotal(empty), order), none)
  assert.ok(none.ok && none.bought?.kind === 'listing' && none.bought.facts === null)
})
await test('reviews arrive later and carry nobody', () => {
  const { order, sent } = ask({ product: 'businessReviews', place: { cid }, depth: 10 })
  const text = 'Erika Muster hier. Frau Muster war begeistert'
  const answer = 'Liebe Erika, danke! Ihr Team, Frau Muster'
  const desk = reviewDesk([{ id: 'r1', name: 'Erika Muster', text, stars: 5, age: 3, answer }])
  const taken = read(desk.reply(sent), order)
  assert.ok(taken.ok && taken.ticket && !taken.bought)
  assert.equal(Number(taken.costUsd), 0.0015)
  const { ticket } = taken
  const url = `https://api.dataforseo.com/v3/business_data/google/reviews/task_get/${ticket}`
  const get: ProviderRequest = { method: 'GET', url, headers: {} }
  assert.equal(readLater(desk.reply(get), order, ticket), 'waiting')
  const raw = desk.reply(get)
  const incomplete = raw.replace('"items_count":1', '"items_count":2')
  assert.equal(readLater(incomplete, order, ticket), undefined)
  const found = readLater(raw, order, ticket)
  assert.deepEqual(readLater(unknownTotal(raw), order, ticket), found)
  const reply = JSON.parse(raw) as { tasks: [{ result_count: number; result: unknown }] }
  const task = reply.tasks[0]
  task.result = [{ items: null, items_count: 0, total_count: null }]
  const empty = readLater(JSON.stringify(reply), order, ticket)
  assert.ok(empty && empty !== 'waiting' && empty.kind === 'reviews')
  assert.deepEqual(empty.rows, [])
  task.result_count = 0
  for (const result of [null, [], undefined]) {
    task.result = result
    assert.deepEqual(readLater(JSON.stringify(reply), order, ticket), empty)
  }
  assert.ok(found && found !== 'waiting' && found.kind === 'reviews')
  assert.deepEqual([found.rating, found.votes, found.rows.length], [4.4, 87, 1])
  assert.deepEqual(
    [found.rows[0]?.text, found.rows[0]?.answer],
    ['[…] hier. Frau Muster war begeistert', 'Liebe […], danke! Ihr Team, Frau […]'],
  )
  assert.ok(!/Erika|contrib|lh3|1000200030004/.test(JSON.stringify(found)))
  // An answer about another order is none.
  assert.equal(readLater(raw, order, 'anderer'), 'waiting')
})
await test('names leave the texts without tearing words apart', () => {
  assert.equal(withoutName('Hello Jean-Luc!', 'Jean-Luc Dupont', 'answer'), 'Hello […]!')
  assert.equal(withoutName('Danke Max!', 'Max Moritz', 'answer'), 'Danke […]!')
  assert.equal(withoutName('Maximal gut', 'Max Moritz', 'answer'), 'Maximal gut')
  assert.equal(withoutName('Der Rosen wegen', 'Rosen', 'review'), 'Der […] wegen')
  assert.equal(withoutName('Hallo Max Moritz', 'max  moritz', 'review'), 'Hallo […]')
  assert.equal(withoutName('J. war da', 'J', 'answer'), '[…]. war da')
  assert.equal(withoutName('Alles gut', '', 'answer'), 'Alles gut')
})

await test('bulk figures distinguish exact addresses and never guess between aliases', () => {
  const targets = ['http://a.example/A', 'https://www.a.example/a/', 'b.example']
  const { order, sent } = ask({ product: 'bulkRanks', targets })
  const text = bulkFigures(sent, (_, n) => n + 1, [])
  const values = (body: string) => {
    const found = read(body, order)
    assert.ok(found.ok && found.bought?.kind === 'figures')
    return found.bought.rows.map((row) => row.value)
  }
  assert.deepEqual(values(text), [1, 2, 3])
  assert.deepEqual(values(text.replace('"target":"http://a.example/A"', '"target":"a.example/a"')), [
    null,
    2,
    3,
  ])
})
