import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import type { CheckSource } from '@crawlfoundry/contracts/agent/bulk-checks'
import {
  ReviewQuery as LocalReviews,
  type AskEvaluation,
  type BuyEvaluation,
  type EvaluationQuote,
} from '@crawlfoundry/contracts/evaluations'
import { discoveryRunner } from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { saveBusinessReference } from '@crawlfoundry/core/local-businesses'
import { resultOrders } from '../../packages/core/src/result-pages.ts'
import { priceReply } from '../dataforseo-rates.ts'
import {
  bulkFigures,
  businessListing,
  pathOf,
  reviewDesk,
  searchCourses,
  yearly,
} from '../evaluation-supplier.ts'
import { monthsAgo, pastPages, resultPage, usualHits } from '../serp-supplier.ts'
import { garbled, linkedInstallation, straight } from './connect-linked-fixture.ts'
import { value } from './connect-link-fixture.ts'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { evaluationService } from '@crawlfoundry/core/evaluations'
import { evaluationShop, place } from '../evaluations.ts'
import { signIn } from './route-access-fixture.ts'

// What a person buys in the browser without a research: the price, the order and what it brings.
const consent = ({ kind, offer }: EvaluationQuote): BuyEvaluation => {
  assert.ok(offer)
  const { id, maximumCents, priceVersion } = offer
  return { kind, id, maximumCents, priceVersion, confirmed: true }
}
const cents = (amount: string) => Math.round(Number(amount) * 100)

await test('a person sees the price, buys once and finds the courses', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { app, fixture } = t
  const [owner, site] = [fixture.owner, fixture.a]
  const service = evaluationService(app, t.research)
  const phrases = ['Gartenhaus', 'gartenbank ganzjährig']
  const ask = { kind: 'research.trends', phrases, ...place } as const

  await suite.test('the price names every item and adds up to the maximum', async () => {
    const quote = await service.quote(owner, site, ask)
    assert.partialDeepStrictEqual(quote, {
      ...{ payer: 'wallet', running: 0, reused: { count: 0, oldest: null } },
      offer: { usd: null, blocked: null, lines: [{ item: 'search_trend', fee: false, quantity: 2 }] },
    })
    const { offer } = quote
    assert.ok(offer && offer.maximumCents > 0 && (quote.availableCents ?? 0) >= offer.maximumCents)
    assert.equal(
      offer.lines.reduce((sum, { amount }) => sum + cents(amount), 0),
      offer.maximumCents,
    )
    assert.equal(t.supplier.orders.length, 0)
    // Another amount than the one that was shown never buys.
    const wrong = { ...consent(quote), maximumCents: offer.maximumCents + 1 } as BuyEvaluation
    await assert.rejects(service.buy(owner, site, randomUUID(), wrong), { code: 'conflict' })
    // The kind belongs to the consent.
    const other = { ...consent(quote), kind: 'domains.check' } as const
    await assert.rejects(service.buy(owner, site, randomUUID(), other), { code: 'not_found' })
  })
  await suite.test('two clicks order once, the order runs and then the rows are there', async () => {
    const bought = consent(await service.quote(owner, site, ask))
    const key = randomUUID()
    const { id } = await service.buy(owner, site, key, bought)
    assert.equal((await service.buy(owner, site, key, bought)).id, id)
    const [order] = (await service.orders(owner, site)).orders
    assert.partialDeepStrictEqual(order, {
      ...{ id, kind: 'research.trends', state: 'queued', asked: 2, subject: 'Gartenhaus' },
      canCancel: true,
    })
    // Meanwhile nobody buys the same again.
    const meanwhile = await service.quote(owner, site, ask)
    assert.deepEqual([meanwhile.offer, meanwhile.running], [null, 1])
    await t.drain()
    assert.equal(t.supplier.orders.length, 1)
    const [done] = (await service.orders(owner, site)).orders
    assert.equal(done?.state, 'completed')
    assert.ok(done.chargedCents !== null && done.chargedCents <= done.maximumCents)
    const again = await service.quote(owner, site, ask)
    assert.deepEqual([again.offer, again.reused.count, again.running], [null, 2, 0])
  })
  await suite.test('the table and one course come from the same rows', async () => {
    const page = await service.trends(owner, site, { page: 1, pageSize: 50, sort: 'urgency' })
    assert.deepEqual(
      page.rows.map(({ phrase }) => phrase),
      phrases,
    )
    assert.deepEqual([page.total, page.counts.all, page.places], [2, 2, [place]])
    assert.match(page.through ?? '', /^\d{4}-\d\d$/)
    assert.equal(page.month, new Date().toISOString().slice(0, 7))
    const [row] = page.rows
    assert.ok(row)
    const course = await service.trend(owner, site, row.id)
    assert.deepEqual([course.months.length, course.phrase], [48, 'Gartenhaus'])
    const second = await service.trends(owner, site, { page: 2, pageSize: 1 })
    assert.deepEqual([second.rows.length, second.total], [1, 2])
    // Another website of the same organization knows nothing of it.
    await assert.rejects(service.trend(owner, fixture.b, row.id), { code: 'not_found' })
    assert.equal((await service.trends(owner, fixture.b, { page: 1, pageSize: 50 })).total, 0)
  })
  await suite.test('rows go into the trash and come back', async () => {
    const { rows } = await service.trends(owner, site, { page: 1, pageSize: 50 })
    const items = rows.map(({ id }) => id)
    const { ids } = await service.remove(owner, site, { kind: 'research.trend', items })
    assert.equal((await service.trends(owner, site, { page: 1, pageSize: 50 })).total, 0)
    assert.deepEqual(await service.restore(owner, site, ids), { restored: 2 })
    assert.equal((await service.trends(owner, site, { page: 1, pageSize: 50 })).total, 2)
  })
  await suite.test('whoever only reads sees the courses and nothing of the purchase', async () => {
    const { reader } = await signIn(t)
    assert.equal((await service.trends(reader, site, { page: 1, pageSize: 50 })).total, 2)
    assert.deepEqual(await service.orders(reader, site), { orders: [] })
    await assert.rejects(service.quote(reader, site, { ...ask, fresh: true }), { code: 'forbidden' })
  })
  await suite.test('a file needs purchases that may leave', async () => {
    const file = { page: 1, pageSize: 50, file: true } as const
    assert.equal((await service.trends(owner, site, file)).total, 2)
    await t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at')
    await t.permit({ uses: ['app', 'wallet', 'api', 'mcp'] })
    await assert.rejects(service.trends(owner, site, file), { code: 'forbidden' })
  })
})

await test('a person checks known domains, sees them once and marks partners', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { app, fixture } = t
  const [owner, site] = [fixture.owner, fixture.a]
  const service = evaluationService(app, t.research)
  const page = { page: 1, pageSize: 50 } as const
  const saving = {
    ...place,
    targets: ['alpha.auditfixture', 'beta.auditfixture', 'unbekannt.auditfixture'],
  }
  const ask = { kind: 'domains.check' as const, ...saving, name: 'Linkpartner' }
  const buy = async (wish: AskEvaluation) => {
    const { id } = await service.buy(
      ...([owner, site, randomUUID()] as const),
      consent(await service.quote(owner, site, wish)),
    )
    return id
  }

  await suite.test('while the order runs the targets are there already', async () => {
    await buy(ask)
    const waiting = await service.checks(owner, site, page)
    assert.deepEqual([waiting.total, waiting.measuredAt], [3, null])
    assert.ok(waiting.rows.every(({ waiting, at }) => waiting && at === null))
    await t.drain()
    const { rows, lists, all } = await service.checks(owner, site, { ...page, sort: 'target' })
    assert.deepEqual([all, rows.map(({ waiting }) => waiting)], [3, [false, false, false]])
    assert.partialDeepStrictEqual(lists, [
      { name: 'Linkpartner', targets: 3, figures: ['search', 'authority', 'domains'] },
    ])
    assert.partialDeepStrictEqual(rows[0], { target: 'alpha.auditfixture', traffic: 10, authority: 10 })
    // Asked, and nothing is known about it.
    assert.deepEqual([rows[2]?.traffic, rows[2]?.at === null], [null, false])
  })
  await suite.test('a free check rejects a broken address beside a known target', async () => {
    const targets = ['alpha.auditfixture', 'shop.de\nother.de']
    await assert.rejects(service.save(owner, site, { ...saving, targets }), {
      code: 'invalid_request',
      details: { fields: [{ path: 'targets.1', issue: 'public_address' }] },
    })
  })
  await suite.test('a second check of the same name joins the list and is free', async () => {
    const again = await service.quote(owner, site, ask)
    assert.deepEqual([again.offer, again.reused.count], [null, 9])
    const wish = { ...saving, targets: ['alpha.auditfixture'] }
    assert.deepEqual(await service.save(owner, site, { ...wish, name: 'Linkpartner' }), {
      ...{ number: 2, missing: 0 },
    })
    await service.save(owner, site, { ...wish, name: 'Messe' })
    const { lists, rows } = await service.checks(owner, site, { ...page, list: 'Linkpartner' })
    assert.deepEqual(
      lists.map(({ name, targets }) => [name, targets]),
      [
        ['Messe', 1],
        ['Linkpartner', 3],
      ],
    )
    assert.equal(rows.length, 3)
    const { targets } = await service.targets(owner, site, { list: 'Messe' })
    assert.deepEqual(targets, ['alpha.auditfixture'])
  })
  await suite.test('only targets with both figures stand in the cloud', async () => {
    const { total, points } = await service.points(owner, site, {})
    assert.deepEqual([total, points.length], [2, 2])
    assert.partialDeepStrictEqual(points[0], { target: 'beta.auditfixture', traffic: 11 })
  })
  await suite.test('competitors, partners and result pages are offered', async () => {
    const offered = async (source: CheckSource, q?: string) =>
      (await service.candidates(owner, site, { source, ...(q && { q }) })).rows
    await competitorInsightService(app).change(owner, site, {
      ...{ domains: ['rival.example', 'alpha.auditfixture'], state: 'confirmed', source: 'manual' },
    })
    const rivals = await offered('competitors')
    assert.deepEqual(rivals.map(({ target, at }) => [target, at !== null]).sort(), [
      ['alpha.auditfixture', true],
      ['rival.example', false],
    ])
    assert.equal((await offered('competitors', 'RIVAL')).length, 1)
    assert.deepEqual(await offered('partners'), [])
    const marks = { domains: ['beta.auditfixture'], marked: true }
    assert.deepEqual(await service.mark(owner, site, marks), { changed: 1 })
    assert.partialDeepStrictEqual(await offered('partners'), [
      { target: 'beta.auditfixture', marked: true },
    ])
    const { rows } = await service.checks(owner, site, { ...page, list: 'Linkpartner' })
    assert.deepEqual(rows.filter(({ marked }) => marked).length, 1)
    await service.mark(owner, site, { ...marks, marked: false })
    assert.deepEqual(await offered('partners'), [])
    const program = await t.server.connect('mcp')
    await t.agree(program)
    const { previewId } = await t.lookUp(program, 'hochbeet')
    await t.confirm(program, previewId)
    await t.drain()
    const results = await offered('serps')
    assert.ok(results.length > 0 && results.every(({ target, count }) => target && count === 1))
    // The website itself is no candidate.
    assert.ok(!results.some(({ target }) => target === t.domain))
  })
  await suite.test('a list goes into the trash, its figures stay', async () => {
    const gone = { kind: 'domains.check', list: 'Linkpartner' } as const
    const { ids } = await service.remove(owner, site, gone)
    // Every check of that name, however many the page knew, and only here.
    await assert.rejects(service.remove(owner, site, gone), { code: 'not_found' })
    const left = await service.checks(owner, site, page)
    assert.deepEqual([left.all, left.rows[0]?.traffic], [1, 10])
    assert.deepEqual(await service.restore(owner, site, ids), { restored: 2 })
    assert.equal((await service.checks(owner, site, page)).all, 3)
  })
  await suite.test('others see nothing and a reader changes nothing', async () => {
    assert.equal((await service.checks(owner, fixture.b, page)).all, 0)
    const { reader } = await signIn(t)
    assert.equal((await service.checks(reader, site, page)).all, 3)
    const gone = { kind: 'domains.check', list: 'Linkpartner' } as const
    await assert.rejects(service.remove(reader, site, gone), { code: 'forbidden' })
    await assert.rejects(service.remove(owner, fixture.b, gone), { code: 'not_found' })
    const marks = { domains: ['beta.auditfixture'], marked: true }
    await assert.rejects(service.mark(reader, site, marks), { code: 'forbidden' })
    await assert.rejects(service.save(reader, site, saving), { code: 'forbidden' })
  })
})

await test('a person compares listings and reads the reviews', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { app, fixture } = t
  const [owner, site] = [fixture.owner, fixture.a]
  const service = evaluationService(app, t.research)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const [first = '', second = '', third = ''] = t.businesses

  await suite.test('without values the saved businesses are there to choose', async () => {
    const board = await service.profiles(owner, site, {})
    assert.equal(board.businesses.length, 5)
    assert.deepEqual([board.chosen?.weeklyHours, board.chosen?.attributes], [null, null])
    assert.deepEqual(board.comparedAttributes, [])
    assert.deepEqual(
      [board.chosen?.measuredAt, board.chosen?.known, board.against, board.measuredAt],
      [null, false, [], null],
    )
  })
  await suite.test('the chosen one stands beside the others with values', async () => {
    await t.buy(program, 'profiles', { ...place, businessIds: [first, second] })
    await t.buy(program, 'reviews', { ...place, businessIds: [first], reviews: 20 })
    const board = await service.profiles(owner, site, { business: 'c1001' })
    assert.partialDeepStrictEqual(board.chosen, {
      ...{ id: first, key: 'c1001', rating: 4.4, votes: 87, photos: 4, ours: true },
      ...{ category: 'Gärtnerei', otherCategories: ['Blumenladen'], openDays: ['monday'] },
      weeklyHours: 7.5,
      attributes: ['has_wheelchair_accessible_entrance'],
      topics: [
        { word: 'rosen', reviews: 30 },
        { word: 'beratung', reviews: 12 },
      ],
      reviews: { stored: 3, unanswered: 2, critical: 1, low: 1 },
    })
    assert.deepEqual(
      board.against.map(({ id }) => id),
      [second],
    )
    assert.equal(board.steps[0]?.step, 'critical_reviews')
    const picked = await service.profiles(owner, site, { business: 'c1002', against: ['c1003'] })
    assert.deepEqual([picked.chosen?.id, picked.against[0]?.id], [second, third])
    assert.equal(picked.against[0]?.measuredAt, null)
    assert.equal(picked.against[0]?.weeklyHours, null)
    assert.deepEqual(picked.comparedAttributes, ['has_wheelchair_accessible_entrance'])
    // Bought twice on one day, that is one point of the course.
    assert.equal(board.chosen?.history.length, 1)
    // Only an address without a selection opens the default business.
    assert.equal((await service.profiles(owner, site, {})).chosen?.id, first)
    await assert.rejects(service.profiles(owner, site, { business: 'c9' }), { code: 'not_found' })
    await assert.rejects(service.profiles(owner, fixture.b, { business: 'c1001' }), {
      code: 'not_found',
    })
    assert.equal((await service.profiles(owner, fixture.b, {})).businesses.length, 0)
  })
  await suite.test('the own business is known by its website', async () => {
    const { rows } = await t.admin.query<{ domain: string }>(
      'SELECT domain FROM app.workspace WHERE id=$1',
      [site],
    )
    await t.admin.query(
      `UPDATE data.business_measure SET facts=jsonb_set(facts,'{website}',to_jsonb('https://www.'||$2::text||'/'))
       WHERE business_id=$1 AND kind='profile'`,
      [second, rows[0]?.domain],
    )
    const board = await service.profiles(owner, site, {})
    assert.deepEqual([board.chosen?.id, board.chosen?.ours], [second, true])
    const other = await service.profiles(owner, site, { business: 'c1001' })
    assert.equal(other.chosen?.ours, false)
    // Another branch of the own company is no competitor.
    assert.deepEqual(other.against, [])
  })
  await suite.test('reviews are filtered, and only here', async () => {
    const list = async (query: object, at = site) => {
      const wish = { businessId: first, show: 'all', page: 1, pageSize: 50, ...query } as const
      const { total, rows } = await service.reviews(owner, at, LocalReviews.parse(wish))
      return [total, rows.map(({ rating }) => rating)]
    }
    assert.deepEqual(await list({}), [3, [5, 1, 4]])
    assert.deepEqual(await list({ show: 'open' }), [2, [1, 4]])
    assert.deepEqual(await list({ show: 'low' }), [1, [1]])
    assert.deepEqual(await list({ text: 'EMPFIEHLT' }), [1, [5]])
    assert.deepEqual(await list({ page: 2, pageSize: 25 }), [3, []])
    await assert.rejects(list({}, fixture.b), { code: 'not_found' })
  })
})

await test('Connect prices and collects each standalone purchase by its own product', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const desk = reviewDesk([], { waits: 0 })
  const products = [
    'keywordMetrics',
    'organic',
    'keywordDiscovery',
    'domainSnapshot',
    'marketLinks',
    'businessProfiles',
  ]
  let posts = 0
  const link = await linkedInstallation(
    stack,
    products,
    (request) =>
      new Promise<string>((resolve) => {
        const path = pathOf(request)
        if (path.endsWith('/appendix/user_data')) return resolve(priceReply())
        if (request.method === 'POST') posts++
        if (path.includes('/reviews/')) return resolve(desk.reply(request))
        if (path.includes('my_business_info')) return resolve(businessListing(request))
        if (path.includes('historical_search_volume'))
          return resolve(searchCourses(request, () => yearly(() => 42)))
        if (path.includes('bulk_')) return resolve(bulkFigures(request, () => 10))
        const hits = usualHits('garten.example')
        if (path.includes('historical_serps'))
          return resolve(
            pastPages(
              request,
              Array.from({ length: 12 }, (_, i) => ({ at: monthsAgo(i + 1, new Date()), hits })),
            ),
          )
        resolve(resultPage(request, hits))
      }),
  )
  const { own, worker, hub, wire } = link
  const {
    app,
    admin,
    fixture: { owner, a, c },
  } = own
  const deps = {
    profile: () => hub.profile(),
    autocomplete: () => undefined,
    meter: installationMeter(app),
  }
  const runner = discoveryRunner(worker, {
    ...deps,
    supplier: hub.supplier,
    laterDelays: [0],
    receiptDelays: [],
  })
  const service = evaluationService(app, deps)
  const pages = resultOrders(app, deps)
  const { id } = await saveBusinessReference(app, owner, a, { reference: '1001', name: 'Gärtnerei' })
  const phrases = ['gartenhaus bauen']
  const requests: AskEvaluation[] = [
    { kind: 'research.trends', phrases, ...place },
    {
      kind: 'domains.check',
      targets: ['garten.auditfixture'],
      figures: ['search', 'authority'],
      ...place,
    },
    { kind: 'local.profiles', businessIds: [id], ...place },
    { kind: 'local.reviews', businessIds: [id], reviews: 10, ...place },
  ]
  const cases = requests.map((ask) => ({
    kind: ask.kind,
    preview: async () => {
      const quote = await service.quote(owner, a, ask)
      return { ...quote, buy: () => service.buy(owner, a, randomUUID(), consent(quote)) }
    },
  }))
  const searches = (['serps', 'serp_history'] as const).map((kind) => ({
    kind,
    preview: async () => {
      const common = { phrases, ...place, fresh: false }
      const quote = await pages.quote(
        owner,
        a,
        kind === 'serps'
          ? { kind, ...common, device: 'desktop', location: null, depth: 10 }
          : { kind, ...common },
      )
      return {
        ...quote,
        buy: () => {
          assert.ok(quote.offer)
          const { id, maximumCents, priceVersion } = quote.offer
          return pages.confirm(owner, a, randomUUID(), {
            kind,
            id,
            maximumCents: Cents.parse(maximumCents),
            priceVersion,
            confirmed: true,
          })
        },
      }
    },
  }))
  await assert.rejects(service.quote(owner, c, requests[0]!), { code: 'not_found' })
  for (const { kind, preview } of [...cases, ...searches])
    await suite.test(kind, async () => {
      const before = await link.wallet()
      const previous = posts
      await admin.query(`UPDATE billing.connect_local SET status=jsonb_set(status,'{products}',
      (SELECT jsonb_agg(x) FROM jsonb_array_elements(status->'products') x WHERE x->>'product' NOT IN ('businessProfiles','areaMaps','localKeywordMetrics','visibility_app')))`)
      await assert.rejects(preview(), { code: 'not_configured' })
      await link.refresh()
      await admin.query(
        "UPDATE billing.connect_local SET status=jsonb_set(status,'{sellableCents}','0')",
      )
      const empty = await preview()
      assert.equal(empty.offer?.blocked, 'balance')
      await assert.rejects(empty.buy())
      assert.deepEqual(await link.wallet(), before)
      await link.refresh()
      const offer = await preview()
      assert.equal(offer.payer, 'connect')
      assert.ok(offer.offer && !offer.offer.blocked)
      const order = await offer.buy()
      wire.line = async (action, forward) => {
        const reply = await forward()
        return action === 'send' ? garbled() : reply
      }
      await runner.step(order.id)
      wire.line = straight
      await link.upkeep()
      const n = kind === 'domains.check' ? 2 : 1
      assert.equal(posts - previous, n)
      assert.equal(
        await value(admin, 'state FROM data.discovery_task WHERE id=$1', [order.id]),
        'completed',
      )
      const cost = await value<number>(
        admin,
        `sum(o.charged)::int FROM data.discovery_task t
      JOIN billing.connect_order o ON o.organization_id=t.organization_id AND o.source='discovery'
        AND t.plan->'relayParts' @> jsonb_build_array(jsonb_build_object('operation',o.id))
      WHERE t.id=$1 AND o.state='complete' HAVING count(*)=$2`,
        [order.id, n],
      )
      assert.ok(cost > 0 && cost <= offer.offer.maximumCents)
      assert.equal(
        await value(admin, 'charged_cents FROM data.discovery_task WHERE id=$1', [order.id]),
        cost,
      )
      assert.deepEqual(await link.wallet(), { balance: before.balance - cost, reserved: 0 })
    })
})
