import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import type {
  BulkChecks,
  BulkSaved,
  BulkView,
  CandidatesView,
  CheckedView,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { evaluationShop, place, read, refused } from '../evaluations.ts'

// Bulk checks: a few figures for many domains and pages, kept with a number.
type Checks = z.infer<typeof BulkChecks>
type View = z.infer<typeof BulkView>
type Saved = z.infer<typeof BulkSaved>
type Checked = z.infer<typeof CheckedView>
type Candidates = z.infer<typeof CandidatesView>

await test('many domains and pages are checked at once and kept with a number', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(program)
  const at = (rest: string) => `/api/v1/sites/${t.fixture.a}/bulk-checks${rest}`
  const compare = (input: object) => t.server.call(program, 'domains_compare', input)
  const view = async (number: number, input: object = {}) =>
    read<View>(
      await t.server.rest(
        api,
        'GET',
        at(`/${number}`) + '?' + String(new URLSearchParams({ fields: 'all', ...input })),
      ),
    )
  const targets = [
    'https://www.Alpha.auditfixture/',
    'https://beta.auditfixture/ratgeber/holz',
    'unbekannt.auditfixture',
    'gamma.auditfixture',
    // The same one twice counts once.
    'alpha.auditfixture',
  ]
  const { offer } = await t.buy(program, 'check', { ...place, targets, name: 'Linkpartner' })
  assert.deepEqual(
    offer.items.map(({ item, quantity }) => [item, quantity]),
    [
      ['bulk_search', 4],
      ['bulk_authority', 4],
      ['bulk_domains', 4],
    ],
  )

  await suite.test('every figure costs one request, whatever the number of targets', () => {
    assert.deepEqual(t.supplier.orders.map((path) => path.split('/').at(-2)).sort(), [
      'bulk_ranks',
      'bulk_referring_domains',
      'bulk_traffic_estimation',
    ])
  })
  await suite.test('the evaluation is read by its number', async () => {
    const { items } = read<Checks>(await compare({ view: 'checks' }))
    assert.partialDeepStrictEqual(items, [
      { number: 1, name: 'Linkpartner', state: 'complete', targets: 4 },
    ])
    const found = await view(1)
    assert.deepEqual(
      found.items.map(({ target, kind, traffic, authority }) => [target, kind, traffic, authority]),
      [
        ['alpha.auditfixture', 'domain', 10, 10],
        ['https://beta.auditfixture/ratgeber/holz', 'page', 11, 11],
        // Asked, and nothing is known about it.
        ['unbekannt.auditfixture', 'domain', null, null],
        ['gamma.auditfixture', 'domain', 13, 13],
      ],
    )
    assert.ok(found.items.every(({ measuredAt, backlinks }) => measuredAt && backlinks === null))
    assert.deepEqual([found.median.authority, found.median.backlinks], [11, null])
    const best = await view(1, { sort: '-authority', minAuthority: '11' })
    assert.deepEqual(
      best.items.map(({ target }) => target),
      ['gamma.auditfixture', 'https://beta.auditfixture/ratgeber/holz'],
    )
    // The middle value stays the one of all.
    assert.equal(best.median.authority, 11)
    assert.equal((await view(1, { kind: 'page' })).items.length, 1)
    assert.equal((await view(1, { q: 'GAMMA' })).items.length, 1)
  })
  await suite.test('a second check pays only for what is missing', async () => {
    const wish = {
      ...place,
      targets: ['alpha.auditfixture', 'delta.auditfixture'],
      figures: ['authority'],
    }
    const next = await t.price(program, 'check', wish)
    assert.deepEqual([next.reused.count, next.items[0]?.quantity], [1, 1])
    // Figures of links belong to no country, visitors do.
    const abroad = { ...wish, market: 'AT', targets: ['alpha.auditfixture'] }
    assert.equal((await t.price(program, 'check', abroad)).state, 'nothing_to_buy')
    const visitors = await t.price(program, 'check', { ...abroad, figures: ['search'] })
    assert.equal(visitors.items[0]?.quantity, 1)
    await t.confirm(program, next.previewId)
    assert.equal((await view(2)).check.state, 'waiting')
    await t.drain()
    const second = await view(2)
    assert.deepEqual(
      [second.check.state, second.items.map(({ authority }) => authority)],
      ['complete', [10, 10]],
    )
  })
  await suite.test('from stored figures a check is free', async () => {
    const save = (body: object) =>
      t.server.call(program, 'domains_save', { action: 'check', ...place, ...body })
    const sent = t.supplier.orders.length
    const { check, missing } = read<Saved>(
      await save({ targets: ['delta.auditfixture', 'neu.auditfixture'], figures: ['authority'] }),
    )
    assert.deepEqual([check.number, check.state, missing], [3, 'partial', 1])
    assert.equal(t.supplier.orders.length, sent)
    assert.equal((await view(3)).items[1]?.authority, null)
    const nothing = await save({ targets: ['neu.auditfixture'], figures: ['authority'] })
    assert.deepEqual(nothing.body.fields, [{ path: 'targets', issue: 'nothing_stored' }])
  })
  await suite.test('all checks together name every target once', async () => {
    const all = await compare({ view: 'checked' })
    const { lists, items } = read<Checked>(all)
    // Checks without a name are called by their number.
    assert.deepEqual(lists, [
      { name: '#3', targets: 2 },
      { name: '#2', targets: 2 },
      { name: 'Linkpartner', targets: 4 },
    ])
    assert.equal((all.body.page as { total: number }).total, 6)
    // The most visited one first, without figures last.
    assert.equal(items[0]?.target, 'gamma.auditfixture')
    const alpha = items.find(({ target }) => target === 'alpha.auditfixture')
    assert.deepEqual(alpha?.lists, ['#2', 'Linkpartner'])
    const list = await compare({ view: 'checked', list: 'Linkpartner', minAuthority: 11 })
    assert.equal(read<Checked>(list).items.length, 2)
  })
  await suite.test('known domains are offered by source', async () => {
    const offered = async (source: string, q?: string) =>
      read<Candidates>(await compare({ view: 'candidates', source, ...(q && { q }) })).items
    const known = await offered('checks')
    assert.equal(known.length, 6)
    assert.equal(known.find(({ target }) => target === 'neu.auditfixture')?.measuredAt, null)
    assert.ok(known.find(({ target }) => target === 'delta.auditfixture')?.measuredAt)
    assert.equal((await offered('checks', 'GAMMA')).length, 1)
    const { missing: none } = (await compare({ view: 'candidates', source: 'checks' })).body
    assert.deepEqual(none, [])
    for (const [source, next] of [
      ['competitors', null],
      ['partners', /competitors_preview/],
      ['backlinks', /backlinks_preview/],
      ['gaps', /competitors_preview/],
      ['serps', null],
    ] as const) {
      assert.deepEqual(await offered(source), [], source)
      // Data nobody fetched is no empty list.
      const { body } = await compare({ view: 'candidates', source })
      const [gap] = body.missing as { reason: string; next: string }[]
      assert.equal(gap?.reason, next ? 'not_measured' : undefined, source)
      if (next) assert.match(gap!.next, next)
    }
  })
  await suite.test('a check goes to the trash, comes back and becomes a file', async () => {
    const file = await t.server.rest(api, 'GET', at('/1/export?format=csv&kind=domain'))
    assert.equal(read<{ rows: number }>(file).rows, 3)
    assert.equal((await t.server.rest(api, 'DELETE', at('/1'))).status, 200)
    assert.deepEqual(refused(await compare({ view: 'check', number: 1 })), [404, 'not_found'])
    // Its figures belong to the website and stay, so nobody has to buy them again.
    const known = await t.price(program, 'check', { ...place, targets: ['gamma.auditfixture'] })
    assert.equal(known.state, 'nothing_to_buy')
    assert.equal((await t.server.rest(api, 'POST', at('/1/restore'), {})).status, 200)
    assert.equal((await view(1)).items.length, 4)
  })
  await suite.test('inputs that do not fit are named', async () => {
    const wrong = async (body: object) => (await t.ask(program, 'check', { ...place, ...body })).body
    const private_ = await wrong({ targets: ['alpha.auditfixture', 'localhost'] })
    assert.deepEqual(private_.fields, [{ path: 'targets.1', issue: 'public_address' }])
    assert.equal((await wrong({ targets: [] })).error, 'invalid_request')
    assert.equal(
      (await wrong({ targets: ['alpha.auditfixture'], figures: ['spam', 'spam'] })).error,
      'invalid_request',
    )
  })
})

await test('a thousand targets fit into one order and one answer stays short', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const targets = Array.from({ length: 1000 }, (_, n) => `firma${n}.auditfixture`)
  const figures = ['search', 'authority', 'domains', 'links', 'spam']
  const { offer, bought } = await t.buy(program, 'check', { ...place, targets, figures })
  assert.equal(t.supplier.orders.length, 5)
  assert.ok(bought.chargedCents !== null && bought.chargedCents <= offer.maximumCents)
  const reply = await t.server.call(program, 'domains_compare', { view: 'check', number: 1 })
  // A tool sends its answer twice, as text and as data.
  assert.ok(reply.text.length < 12_000, String(reply.text.length))
  assert.equal((reply.body.page as { total: number }).total, 1000)
  const one = await t.ask(program, 'check', { ...place, targets: [...targets, 'zu-viel.auditfixture'] })
  assert.deepEqual(refused(one), [400, 'invalid_request'])
})

await test('without the module for backlinks only visitors are offered', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('api')
  await t.agree(program)
  await t.buy(program, 'check', { ...place, targets: ['alpha.auditfixture'] })
  await t.admin.query("UPDATE app.organization SET disabled_modules='{backlinks}' WHERE id=$1", [
    t.fixture.org,
  ])
  const wish = { ...place, targets: ['beta.auditfixture'] }
  const links = await t.ask(program, 'check', { ...wish, figures: ['authority'] })
  assert.ok(links.status >= 400, links.text)
  assert.equal((await t.price(program, 'check', { ...wish, figures: ['search'] })).state, 'ready')
  const path = `/api/v1/sites/${t.fixture.a}/bulk-checks/1`
  const { items } = read<View>(await t.server.rest(program, 'GET', path))
  assert.deepEqual([items[0]?.traffic, items[0]?.authority], [10, null])
})
