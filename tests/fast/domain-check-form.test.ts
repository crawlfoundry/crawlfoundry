import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceId } from '../../packages/contracts/src/access.ts'
import {
  aiModules,
  CheckEntry,
  checkModules,
  type CheckPrices,
} from '../../packages/contracts/src/domain-checks.ts'
import {
  draftOf,
  emptyDraft,
  estimate,
  linkPartCents,
  partLabel,
  placeFor,
  progressOf,
  readFacts,
  requestOf,
  valueOf,
  type Draft,
} from '../../apps/web/src/checks-data.ts'

const own = [{ domain: 'www.gartenwerk.example', displayName: 'Gartenwerk' }]
const draft = (part: Partial<Draft>): Draft => ({ ...emptyDraft, ...part })
const entry = (part: Partial<CheckEntry>) =>
  CheckEntry.parse({
    number: 3,
    kind: 'links',
    domain: 'rad.example',
    market: 'global',
    state: 'complete',
    reason: null,
    asked: {},
    wanted: [],
    simulated: true,
    createdAt: 1,
    own: true,
    manages: true,
    figures: [],
    modules: {},
    cost: null,
    ...part,
  })

await test('the market follows the domain and stays a choice', () => {
  assert.equal(placeFor('laden.at', 'de').market, 'AT')
  assert.equal(placeFor('shop.co.uk', 'de').market, 'GB')
  assert.equal(placeFor('laden.com', 'de').market, 'DE')
  assert.equal(placeFor('laden.com', 'en').market, 'US')
  const asked = draft({ lead: 'laden.at', topic: 'Laufrad' })
  assert.deepEqual(requestOf('mentions', asked, 'de', own)?.place, { market: 'AT', language: 'de' })
  const chosen = { ...asked, place: { market: 'US', language: 'en' } as const }
  assert.equal(requestOf('mentions', chosen, 'de', own)?.place?.market, 'US')
})

await test('nothing can be bought before the entry is complete', () => {
  assert.equal(requestOf('links', draft({ lead: 'gartenwerk' }), 'de', own), undefined)
  assert.equal(requestOf('mentions', draft({ lead: 'rad.example' }), 'de', own), undefined)
  assert.equal(requestOf('brand', draft({ lead: '  ' }), 'de', own), undefined)
  assert.equal(requestOf('prompt', draft({ lead: '' }), 'de', own), undefined)
  // The totals date a check, so they are always part of it.
  const links = requestOf(
    'links',
    draft({ lead: 'rad.example', parts: ['links'], amount: 1000 }),
    'de',
    own,
  )
  assert.deepEqual(links?.check.kind === 'links' && links.check.modules.map((item) => item.module), [
    'linkTotals',
    'linkHistory',
    'links',
  ])
  assert.equal(links?.place, undefined)
})

await test('a check names a client only when somebody chose one', () => {
  const customer = 'b0000000-0000-4000-8000-000000000001'
  const named = requestOf('brand', draft({ lead: 'Dr. Oetker', customer }), 'de', own)
  assert.equal(named?.customer, customer)
  const plain = requestOf('brand', draft({ lead: 'Dr. Oetker' }), 'de', own)
  assert.ok(plain && !('customer' in plain))
  // A question of one website belongs to its client already.
  const site = WorkspaceId.parse('a0000000-0000-4000-8000-000000000001')
  const asked = requestOf(
    'prompt',
    draft({ lead: 'Wer baut Gärten?', brand: 'Gartenwerk', customer }),
    'de',
    own,
    site,
  )
  assert.ok(asked && !('customer' in asked))
  assert.equal(
    draftOf(entry({ customer: CheckEntry.shape.customer.parse(customer) })).customer,
    customer,
  )
})

await test('one field names the brand and its website', () => {
  const found = requestOf(
    'brand',
    draft({ lead: 'gartenwerk.example', facts: 'Angebot: Laufräder, Kinderräder, Sitz: Köln' }),
    'de',
    own,
  )
  assert.ok(found?.check.kind === 'brand')
  assert.equal(found.check.brand, 'Gartenwerk')
  assert.equal(found.check.domain, 'gartenwerk.example')
  assert.match(found.check.questions.advice, /Laufräder, Kinderräder/)
  assert.deepEqual(readFacts('Sitz: Köln\nohne Angabe'), [{ label: 'Sitz', value: 'Köln' }])
  const plain = requestOf('brand', draft({ lead: 'Dr. Oetker' }), 'de', own)
  assert.ok(plain?.check.kind === 'brand')
  assert.equal(plain.check.domain, null)
})

await test('a sum is rounded once and grows with the scope', () => {
  const prices: CheckPrices = Object.fromEntries(
    ['linkTotals', 'linkHistory', 'referrers', 'links', 'anchors', 'linkPages'].map((id) => [
      id,
      { base: 0.4, row: 0.0001 },
    ]),
  )
  const small = estimate(prices, 'links', draft({ parts: ['overview'], amount: 1000 }))
  assert.equal(small, 1)
  assert.ok(linkPartCents(prices, 'links', 5000) > linkPartCents(prices, 'links', 1000))
  const all = estimate(prices, 'links', draft({ amount: 50000 }))
  assert.ok(Number.isInteger(all) && all > small)
})

await test('every part of a check has a name', () => {
  for (const id of [...checkModules, ...aiModules]) assert.ok(partLabel(id), id)
  assert.equal(partLabel('chatgpt'), null)
})

await test('a check fills the form again and tells how far it is', () => {
  const wanted = [
    { module: 'linkTotals', rows: 1 },
    { module: 'linkHistory', rows: 12 },
    { module: 'links', rows: 5000 },
  ]
  const links = entry({ wanted })
  assert.deepEqual(draftOf(links).parts, ['overview', 'links'])
  assert.equal(draftOf(links).amount, 5000)
  const day = '2026-12-23'
  const running = entry({
    wanted,
    state: 'running',
    modules: {
      linkTotals: { day, rows: 1, total: 1, pages: 1, next: false },
      linkHistory: { day, rows: 12, total: 12, pages: 1, next: false },
      links: { day, rows: 2000, total: 2600, pages: 2, next: true },
    },
  })
  assert.deepEqual(progressOf(running), { done: 4, total: 5, module: 'links' })
  assert.deepEqual(valueOf(running), ['ckRunning'])
  // The figures stay when the raw rows are gone.
  const old = { linkTotals: { day, rows: 1, total: 1, pages: 1, next: false } }
  assert.equal(valueOf(entry({ modules: old, figures: [{ rank: 312, links: 4 }] })), '31')
  assert.deepEqual(valueOf(entry({ state: 'failed' })), ['ckFailed'])
})
