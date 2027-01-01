import { questionIssue, shortGoal, unreadable } from '../../apps/web/src/input-issues.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceId } from '../../packages/contracts/src/access.ts'
import {
  aiModules,
  CheckEntry,
  checkModules,
  extensionDeadline,
  oldestCheckDay,
  partCents,
  type CheckPrices,
} from '../../packages/contracts/src/domain-checks.ts'
import {
  draftOf,
  emptyDraft,
  estimate,
  linkPartCents,
  longerLists,
  missingEngines,
  retryRequest,
  partLabel,
  placeFor,
  previousOffer,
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
  const named = requestOf('brand', draft({ lead: 'Dr. Testkorn', customer }), 'de', own)
  assert.equal(named?.customer, customer)
  const plain = requestOf('brand', draft({ lead: 'Dr. Testkorn' }), 'de', own)
  assert.ok(plain && !('customer' in plain))
  // A question of one website belongs to its client already.
  const site = WorkspaceId.parse('a0000000-0000-4000-8000-000000000001')
  const asked = requestOf(
    'prompt',
    draft({ lead: 'Wer baut Gärten?', brand: 'Gartenwerk', customer }),
    'de',
    own,
    { workspaceId: site, domain: own[0]!.domain },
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
  const saved = entry({ kind: 'brand', domain: found.check.domain, asked: { facts: found.check.facts } })
  const same = draft({ lead: 'gartenwerk.example' })
  assert.equal(previousOffer(same, [saved]), 'Laufräder, Kinderräder')
  assert.equal(previousOffer({ ...same, customer: 'another' }, [saved]), '')
  assert.equal(previousOffer({ ...same, lead: 'other.example' }, [saved]), '')
  assert.deepEqual(readFacts('Sitz: Köln\nohne Angabe'), [{ label: 'Sitz', value: 'Köln' }])
  const plain = requestOf('brand', draft({ lead: 'Dr. Testkorn' }), 'de', own)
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

await test('a partial prompt offers only engines without a delivered page', () => {
  const question = 'Wer baut Gärten?'
  const check = entry({
    kind: 'prompt',
    state: 'partial',
    market: 'DE|de',
    asked: { question, brand: null, engines: ['gemini', 'chatgpt'] },
    figures: [{ engine: 'gemini', answered: false }],
  })
  const missing = missingEngines(check, {
    kind: 'prompt',
    data: {
      question,
      brand: null,
      domain: check.domain,
      answers: [{ engine: 'gemini', answer: null, sources: [], names: [], searches: [] }],
    },
  })
  const request = retryRequest(check, missing)
  assert.ok(request?.check.kind === 'prompt')
  assert.deepEqual(request.check.engines, ['chatgpt'])
  assert.deepEqual(draftOf(check).engines, request.check.engines)
  assert.equal(retryRequest(check, []), undefined)
})

await test('a prompt keeps the selected website with a different or empty brand', () => {
  const site = {
    workspaceId: WorkspaceId.parse('a0000000-0000-4000-8000-000000000001'),
    domain: 'www.gartenwerk.example',
  }
  const ask = (brand: string) =>
    requestOf('prompt', draft({ lead: 'Wer liefert?', brand }), 'de', own, site)
  for (const brand of ['', 'Blumenladen']) {
    const request = ask(brand)
    assert.ok(request?.check.kind === 'prompt')
    assert.equal(request.site, site.workspaceId)
    assert.equal(request.check.domain, 'gartenwerk.example')
    assert.equal(request.check.brand, brand || null)
  }
  assert.equal(ask('fremd.example'), undefined)
})

await test('more only extends selected lists that can still grow', () => {
  const prices = { links: { base: 1, row: 0.01, pageSize: 500 } }
  assert.equal(partCents(prices, 'links', 10, true), 6)
  assert.equal(partCents(prices, 'links', 510), 12)
  const part = { day: '2026-12-01', pages: 1, rows: 1000, total: 2500, next: false }
  assert.deepEqual(longerLists(entry({ modules: { links: part } })), ['links'])
  assert.deepEqual(longerLists(entry({ modules: { referrers: part } })), ['referrers'])
  assert.deepEqual(
    longerLists(entry({ modules: { referrers: part, links: { ...part, total: 1000 } } })),
    ['referrers'],
  )
})

await test('the oldest delivery dates the whole check and expires after seven UTC days', () => {
  const links = { day: '2027-01-03', pages: 1, rows: 1000, total: 2500, next: false }
  const modules = { links, linkHistory: { ...links, day: '2026-12-31' } }
  assert.equal(oldestCheckDay(modules), '2026-12-31')
  assert.equal(extensionDeadline(modules), Date.parse('2027-01-07'))
})

await test('the form explains a short goal, the bad line and unreadable check input', () => {
  assert.ok(shortGoal(' abc '))
  assert.equal(shortGoal('abcd'), false)
  assert.deepEqual(questionIssue('Gut?\n\n' + 'a'.repeat(1201)), { label: 'kvLongLine', line: 3 })
  assert.equal(questionIssue('Gut?\n' + 'a'.repeat(1200)), undefined)
  for (const kind of ['prompt', 'brand'] as const) {
    const lead = kind === 'prompt' ? 'Wer liefert?' : 'Gartenwerk'
    assert.ok(unreadable(lead + '\0'))
    assert.equal(unreadable(lead), false)
    assert.ok(requestOf(kind, draft({ lead }), 'de', own))
  }
})
