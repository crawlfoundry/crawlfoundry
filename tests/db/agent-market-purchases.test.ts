import { savedStudy } from '../capabilities/competitors.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { LinkPackages } from '@crawlfoundry/contracts/agent/backlinks'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { digest } from '@crawlfoundry/core'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { without, type Program, type Reply } from '../agent.ts'
import { buying, hosted, samePendingOrder } from '../purchases.ts'
import { setup } from '../setup.ts'
import { marketReceipt, marketSupplier } from './market-channel-fixture.ts'
import { supplier } from './market-dispatch-fixture.ts'
import { keyword, ranked, save } from './market-lists-fixture.ts'
import { domain as shop, targetSupplier } from './market-targets-order.ts'

// What programs buy about domains, competitors and links, from a simulated supplier.
// Nothing leaves the computer.
const refused = ({ status, body }: Reply) => [status, body.error]
const paths: Record<'domains' | 'competitors' | 'backlinks', (domain: unknown) => string> = {
  domains: (domain) => `/domains/${String(domain)}/previews`,
  competitors: () => '/competitors/previews',
  backlinks: () => '/backlinks/previews',
}

function asking(t: Awaited<ReturnType<typeof buying>>) {
  const ask = (
    program: Program,
    area: keyof typeof paths,
    { domain, ...body }: Record<string, unknown>,
  ) =>
    program.channel === 'mcp'
      ? t.server.call(program, area + '_preview', {
          ...(area !== 'competitors' && { action: 'data' }),
          ...(domain !== undefined && { domain }),
          ...body,
        })
      : area === 'domains'
        ? t.send(program, paths.domains(domain), body)
        : t.send(program, paths[area](domain), { ...(domain !== undefined && { domain }), ...body })
  const price = async (...asked: Parameters<typeof ask>) => t.data(PurchasePreview, await ask(...asked))
  return { ask, price }
}
async function cloud(resources: AsyncDisposableStack, uses?: Parameters<typeof hosted>[1]) {
  const { installation, paid, scope, epoch } = await hosted(resources, uses)
  const t = await buying(resources, installation)
  const { bought, send } = supplier()
  const deliver = (id: string, by = send) =>
    marketProcessor(t.worker, new AbortController().signal, {
      ...{ config: paid(scope), send: by },
    }).processOrder(id)
  const state = async (id: string) =>
    (
      await t.admin.query<{ state: string; failure: string | null; bundle: string | null }>(
        'SELECT state,failure,bundle_kind AS bundle FROM jobs.market_order WHERE id=$1',
        [id],
      )
    ).rows[0]
  return { ...t, ...asking(t), epoch, bought, deliver, state }
}

await test('a program buys the lists of a domain once and inside its budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const program = await t.server.connect('mcp')
  const second = await t.server.connect('api')
  await t.agree(program)
  const wish = { domain: 'blumen.example', parts: ['keywords'], rows: 100 }

  // 0.012 + 100 × 0.00012 = 0.024 USD, with 50 % 3.6 cents, rounded up once.
  const offer = await t.price(program, 'domains', wish)
  assert.partialDeepStrictEqual(offer, {
    ...{ state: 'ready', reason: null, kind: 'domains.data', payer: 'wallet', supplierUsd: null },
    ...{ reused: { count: 0, oldestAt: null }, running: [], maximumCents: 4, availableCents: 1000 },
  })
  // One price for the customer. What the data costs us stays with us.
  assert.deepEqual(offer.items, [
    { item: 'keywords', quantity: 100, unitPrice: '0.0004', fee: null, cents: 4 },
  ])

  await suite.test('ads and losses have their own prices in MCP and REST', async () => {
    for (const caller of [program, second]) {
      const parts = ['paid_keywords', 'lost_keywords']
      const extra = await t.price(caller, 'domains', { ...wish, parts })
      assert.deepEqual(
        extra.items.map(({ item, quantity }) => [item, quantity]),
        parts.map((part) => [part, 100]),
      )
      assert.equal(extra.maximumCents, 8)
    }
  })

  await suite.test('confirming twice orders once', async () => {
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    assert.equal(bought.budget?.periodLeftCents, 1996)
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 4 })
    const [run] = bought.runs
    assert.ok(run)
    assert.partialDeepStrictEqual(await t.state(run), { state: 'queued', bundle: 'domain' })
    // Another program sees that it is on its way.
    assert.partialDeepStrictEqual(await t.price(second, 'domains', wish), {
      ...{ state: 'nothing_to_buy', previewId: null, running: [run], maximumCents: 0 },
    })
    await t.deliver(run)
    await t.deliver(run)
    assert.deepEqual(t.bought, ['blumen.example'])
    const done = await t.confirm(program, offer.previewId)
    assert.equal(done.chargedCents, 2)
    assert.equal(done.budget?.totalLeftCents, 5998)
    assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })
  })
  await suite.test('current lists are free, and buying them again needs a person', async () => {
    const known = await t.price(second, 'domains', wish)
    assert.deepEqual([known.state, known.reused.count], ['nothing_to_buy', 1])
    assert.ok(known.reused.oldestAt)
    // What was fetched today is as fresh as it gets.
    const today = await t.price(program, 'domains', { ...wish, fresh: true })
    assert.deepEqual([today.state, today.reused.count], ['nothing_to_buy', 1])
    const id = await save(t, t.fixture.a, 'domainSnapshot', 3, {
      ...ranked([keyword('rosen kaufen', 3, 40)]),
      domain: 'rosen.example',
    })
    await marketReceipt({ admin: t.admin, epoch: t.epoch }, t.fixture.a, id)
    const older = { ...wish, domain: 'rosen.example' }
    assert.equal((await t.price(program, 'domains', older)).state, 'nothing_to_buy')
    const again = await t.price(program, 'domains', { ...older, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
    // Without a choice only what is missing costs something.
    const rest = await t.price(program, 'domains', { domain: 'blumen.example' })
    assert.equal(rest.reused.count, 1)
    assert.deepEqual(
      rest.items.map(({ item }) => item),
      ['figures', 'history', 'pages', 'rivals'],
    )
    assert.equal(
      rest.maximumCents,
      rest.items.reduce((sum, { cents }) => sum + cents, 0),
    )
  })
  await suite.test('competitors and links have prices of their own', async () => {
    const compared = await t.price(program, 'competitors', {
      domains: ['blumen.example', 'rosen.example'],
      parts: ['figures', 'keyword_gap', 'link_gap'],
      rows: 50,
    })
    assert.equal(compared.kind, 'competitors.data')
    assert.deepEqual(
      compared.items.map(({ item, quantity }) => [item, quantity]),
      [
        ['figures', 2],
        ['keyword_gap', 100],
        ['link_gap', 100],
      ],
    )
    const links = await t.price(program, 'backlinks', { domain: 'blumen.example' })
    assert.equal(links.kind, 'backlinks.data')
    assert.ok(!links.items.some(({ item }) => item === 'links'))
    assert.equal(links.items.length, 7)
    const single = await t.price(program, 'backlinks', {
      ...{ domain: 'blumen.example', parts: ['links'], rows: 30 },
    })
    assert.deepEqual([single.items[0]?.quantity, single.items.length], [30, 1])
    for (const [offer, lists, bundle] of [
      [compared, 6, 'competitors'],
      [links, 7, 'links'],
    ] as const) {
      const before = (await t.wallet())?.reserved ?? 0
      const bought = await t.confirm(program, offer.previewId)
      assert.equal(new Set(bought.runs).size, lists)
      assert.equal((await t.state(bought.runs[0] ?? ''))?.bundle, bundle)
      samePendingOrder(bought, await t.confirm(program, offer.previewId))
      assert.equal((await t.wallet())?.reserved, before + offer.maximumCents)
    }
  })
  await suite.test('bought links arrive, and the program reads them', async () => {
    const { live, send } = targetSupplier('targetLinks', ['/gartenbank', '/teakholz'])
    const links = { domain: shop, parts: ['links'], rows: 30 }
    const list = { site: t.fixture.a, view: 'links', domain: shop }
    const read = async () => {
      const { body } = await t.server.call(program, 'backlinks_list', list)
      return (body.data as { items: { to: string }[] }).items.map(({ to }) => new URL(to).pathname)
    }
    assert.deepEqual(await read(), [])
    const offered = await t.price(program, 'backlinks', links)
    const { runs } = await t.confirm(program, offered.previewId)
    for (const run of [...runs, ...runs]) await t.deliver(run, send)
    assert.equal(live.length, 1)
    assert.equal((await t.state(runs[0] ?? ''))?.state, 'complete')
    assert.deepEqual((await read()).sort(), ['/gartenbank', '/teakholz'])
    assert.equal((await t.price(second, 'backlinks', links)).state, 'nothing_to_buy')
  })
  await suite.test('inputs that do not fit are named', async () => {
    const wrong = async (area: keyof typeof paths, body: Record<string, unknown>) => {
      const { status, body: answer } = await t.ask(program, area, body)
      return [status, (answer.fields as { path: string }[] | undefined)?.map(({ path }) => path)]
    }
    const named = { domain: 'blumen.example' }
    assert.deepEqual(await wrong('domains', { ...named, parts: ['links'] }), [400, ['parts.0']])
    assert.deepEqual(await wrong('domains', { ...named, market: 'AT' }), [400, ['language']])
    assert.deepEqual(await wrong('backlinks', { ...named, rows: 0 }), [400, ['rows']])
    // Nobody lacks what its own subdomain has.
    const { rows } = await t.admin.query<{ domain: string }>(
      'SELECT domain FROM app.workspace WHERE id=$1',
      [t.fixture.a],
    )
    const own = 'shop.' + (rows[0]?.domain ?? '')
    assert.deepEqual(await wrong('competitors', { domains: [own], parts: ['link_gap'] }), [
      400,
      ['domains'],
    ])
    // No competitor is confirmed yet.
    assert.deepEqual(refused(await t.ask(program, 'competitors', {})), [404, 'not_found'])
  })
  await suite.test('ending the connection stops what was not sent', async () => {
    const leaving = await t.server.connect('api')
    await t.agree(leaving)
    const before = await t.wallet()
    const next = await t.price(leaving, 'domains', { ...wish, domain: 'wartet.example' })
    const { runs } = await t.confirm(leaving, next.previewId)
    const [run] = runs
    assert.ok(run)
    await t.server.end(leaving)
    await t.deliver(run)
    assert.deepEqual(t.bought, ['blumen.example'])
    assert.partialDeepStrictEqual(await t.state(run), { state: 'failed', failure: 'revoked' })
    assert.deepEqual(await t.wallet(), before)
  })
  await suite.test('another website is out of reach', async () => {
    const reply = await t.send(second, '/backlinks/previews', {}, t.fixture.b)
    assert.deepEqual(refused(reply), [404, 'not_found'])
  })
})

await test('an installation with its own account sees the invoice in US dollars', async () => {
  await using resources = new AsyncDisposableStack()
  const system = resources.use(await setup())
  const worker = resources.adopt(await system.worker(), (db) => db.close())
  const config = marketSupplier(system, system.fixture.a)
  const t = await buying(resources, {
    ...{ app: system.app, worker, admin: system.admin, fixture: system.fixture },
    options: { providers: { marketSupplier: config } },
    source: () => assert.fail(),
  })
  const { ask, price } = asking(t)
  const program = await t.server.connect('mcp')
  const wish = { domain: 'blumen.example', parts: ['keywords', 'pages'] }
  // The supplier has to agree to every program by name.
  assert.deepEqual(refused(await ask(program, 'domains', wish)), [403, 'not_shared'])
  const reference = randomUUID()
  await system.admin.query(
    `INSERT INTO billing.supplier_contract
       (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,
        reference,evidence_hash,expires_at)
     VALUES ($1::uuid,$2,'selfhost',$3,$4,'dataforseo',$5,'mcp','domainSnapshot',$6,$1::text,$7,$8)`,
    [
      ...[reference, system.epoch, system.fixture.org, system.fixture.a, supplierScope(config)],
      ...[program.connection.id, digest(reference), Date.now() + 600000],
    ],
  )
  const offer = await price(program, 'domains', wish)
  assert.partialDeepStrictEqual(offer, {
    ...{ state: 'needs_approval', reason: 'no_budget', payer: 'supplier', availableCents: null },
  })
  // Both lists for 0.012 USD and 0.00012 USD a row, 100 rows each.
  assert.equal(offer.supplierUsd, '0.048')
  assert.deepEqual(
    offer.items.map(({ item, quantity, unitPrice, fee }) => [item, quantity, unitPrice, fee]),
    [
      ['keywords', 100, '0.00012', '0.012'],
      ['pages', 100, '0.00012', '0.012'],
    ],
  )
  await t.agree(program)
  assert.equal((await price(program, 'domains', wish)).state, 'ready')
  // Links are another product.
  const links = await ask(program, 'backlinks', { domain: 'blumen.example' })
  assert.deepEqual(refused(links), [403, 'not_shared'])
})

const wishes = {
  domains: { domain: 'blumen.example' },
  competitors: { domains: ['blumen.example'] },
  backlinks: { domain: 'blumen.example' },
}
const areas = ['domains', 'competitors', 'backlinks'] as const

await test('without a budget a person is asked and nothing is reserved', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  for (const channel of ['api', 'mcp'] as const) {
    const program = await t.server.connect(channel)
    for (const area of areas) {
      const offer = await t.price(program, area, wishes[area])
      assert.deepEqual([offer.state, offer.reason], ['needs_approval', 'no_budget'], area)
      const asked = await t.confirm(program, offer.previewId)
      assert.deepEqual([asked.state, asked.runs], ['waiting_approval', []], area)
      assert.ok(asked.approval, area)
    }
  }
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.deepEqual(t.bought, [])
})

await test('without an agreement for programs nothing is offered', async () => {
  for (const [open, closed] of [
    ['api', 'mcp'],
    ['mcp', 'api'],
  ] as const) {
    await using resources = new AsyncDisposableStack()
    const t = await cloud(resources, ['app', 'wallet', 'report', 'export', 'reuse', open])
    const without = await t.server.connect(closed)
    const having = await t.server.connect(open)
    for (const area of areas) {
      assert.deepEqual(refused(await t.ask(without, area, wishes[area])), [403, 'not_shared'], area)
      assert.equal((await t.price(having, area, wishes[area])).state, 'needs_approval', area)
    }
  }
})

await test('REST and MCP price one copy per selected backlink package and reserve exactly that', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const program = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(program)
  const request = { domain: 'pakete.example', packages: ['links', 'overview', 'overview'] }
  const offer = await t.price(program, 'backlinks', request)
  const other = await t.price(api, 'backlinks', request)
  assert.deepEqual(other.items, offer.items)
  assert.equal(offer.items.length, 10)
  assert.equal(offer.items.filter((part) => part.item === 'link_figures').length, 1)
  assert.equal(
    offer.maximumCents,
    offer.items.reduce((sum, item) => sum + item.cents, 0),
  )
  const bought = await t.confirm(program, offer.previewId)
  assert.equal(bought.runs.length, 10)
  assert.equal((await t.wallet())?.reserved, offer.maximumCents)
  samePendingOrder(bought, await t.confirm(program, offer.previewId))
  assert.equal((await t.price(api, 'backlinks', request)).maximumCents, 0)
})

await test('a package that arrives in part costs what arrived and offers the rest again', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const wish = { domain: shop, packages: ['links'] }
  const offer = await t.price(program, 'backlinks', wish)
  const { runs } = await t.confirm(program, offer.previewId)
  assert.equal(runs.length, 6)
  const { rows } = await t.admin.query<{ id: string }>(
    `SELECT id FROM jobs.market_order WHERE id=ANY($1::uuid[]) AND NOT plan ?| '{report,lost,linkScope}'`,
    [runs],
  )
  assert.equal(rows.length, 1)
  const { send } = targetSupplier('targetLinks', ['/gartenbank', '/teakholz'])
  // The supplier takes the request and answers that it has no such data. That costs nothing.
  const down: typeof send = (request) => {
    if (request.url.endsWith('/user_data')) return send(request)
    const path = new URL(request.url).pathname.slice(1).split('/')
    const [asked] = JSON.parse(request.body ?? '[]') as [object]
    const data = { api: 'backlinks', function: path[2], ...asked }
    const task = { id: randomUUID(), cost: 0, status_code: 40501, path, data, result: null }
    const reply = { status_code: 20000, cost: 0, tasks_count: 1, tasks_error: 1 }
    return Promise.resolve(JSON.stringify({ ...reply, tasks: [{ ...task, result_count: 0 }] }))
  }
  for (const run of runs) await t.deliver(run, run === rows[0]?.id ? send : down)
  const charged = await t.admin.query<{ state: string; n: number; cents: number }>(
    `SELECT state,count(*)::integer AS n,sum(charged)::integer AS cents FROM jobs.market_order
     WHERE id=ANY($1::uuid[]) GROUP BY state ORDER BY state`,
    [runs],
  )
  const [arrived, failed] = charged.rows
  assert.partialDeepStrictEqual(
    [arrived, failed],
    [
      { state: 'complete', n: 1 },
      { state: 'failed', n: 5, cents: 0 },
    ],
  )
  assert.ok(arrived && arrived.cents > 0)
  assert.deepEqual(await t.wallet(), { balance: 1000 - arrived.cents, reserved: 0 })
  // The next preview holds the five lists that failed and nothing that arrived.
  const next = await t.price(program, 'backlinks', wish)
  assert.deepEqual(next.items.map(({ item }) => item).sort(), [
    'anchors',
    'best_links',
    'linked_pages',
    'linking_domains',
    'lost_links',
  ])
  assert.equal(next.reused.count, 1)
  const api = await t.server.connect('api')
  const path = `/api/v1/sites/${t.fixture.a}/backlinks/packages?domain=${shop}`
  const views = [
    await t.server.rest(api, 'GET', path),
    await t.server.call(program, 'backlinks_get', { site: t.fixture.a, view: 'packages', domain: shop }),
  ]
  for (const { body } of views) {
    assert.ok(body.data, JSON.stringify(body))
    const { packages } = body.data as {
      packages: { id: string; parts: { part: string; state: string; failure: unknown }[] }[]
    }
    const parts = packages.find(({ id }) => id === 'links')?.parts ?? []
    assert.deepEqual(
      parts
        .filter(({ failure }) => failure)
        .map(({ part }) => part)
        .sort(),
      next.items.map(({ item }) => item).sort(),
    )
    assert.equal(parts.find(({ part }) => part === 'links')?.state, 'fresh')
  }
  assert.deepEqual(views[0]?.body.data, views[1]?.body.data)
  assert.match(JSON.stringify(views[0]?.body.data), /"maximumCents":/)
  const rights = without('backlinks', 'buy')
  const reader = await t.server.connect('api', { rights })
  const limited = await t.server.connect('mcp', { rights })
  const attention = await t.server.rest(reader, 'GET', `/api/v1/sites/${t.fixture.a}/orders/attention`)
  assert.partialDeepStrictEqual(attention.body.data, {
    groups: [{ charged: null, reports: [{ maximumCents: null }] }],
  })
  for (const reply of [
    await t.server.rest(reader, 'GET', path),
    await t.server.call(limited, 'backlinks_get', { site: t.fixture.a, view: 'packages', domain: shop }),
  ]) {
    assert.equal(reply.status, 200, reply.text)
    const { packages } = LinkPackages.parse(reply.body.data)
    assert.ok(packages.some((item) => item.parts.length))
    for (const item of packages) {
      assert.equal(item.maximumCents, null)
      for (const part of item.parts) assert.equal(part.maximumCents, null)
    }
  }
})

await test('the links of one domain are priced alike for every caller', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const mcp = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(mcp)
  const wish = { domain: 'pakete.example', packages: ['links'], referrer: 'blog.magazin.example' }
  const offer = await t.price(mcp, 'backlinks', wish)
  assert.deepEqual((await t.price(api, 'backlinks', wish)).items, offer.items)
  assert.partialDeepStrictEqual(offer.items, [{ item: 'referrer_links', cents: offer.maximumCents }])
  const { runs } = await t.confirm(mcp, offer.previewId)
  const { rows } = await t.admin.query(
    "SELECT plan->>'linkScope' AS scope,(plan->>'rows')::integer<=1000 AS short FROM jobs.market_order WHERE id=ANY($1::uuid[])",
    [runs],
  )
  assert.deepEqual(rows, [{ scope: 'magazin.example', short: true }])
  // The same domain under another name is on its way already.
  const again = await t.price(api, 'backlinks', { ...wish, referrer: 'www.magazin.example' })
  assert.deepEqual([again.maximumCents, again.running], [0, runs])
  for (const body of [
    { ...wish, referrer: 'shop.pakete.example' },
    { ...wish, packages: ['links', 'overview'] },
    { ...wish, rows: 1001 },
  ])
    for (const program of [mcp, api])
      assert.equal((await t.ask(program, 'backlinks', body)).status, 400, JSON.stringify(body))
})

await test('wording with a cloud wallet is closed through REST and MCP and never reserves money', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const { owner, a: site, org } = t.fixture
  const { run } = await savedStudy({ ...t, site, owner, org })
  const before = await t.wallet()
  for (const channel of ['api', 'mcp'] as const) {
    const program = await t.server.connect(channel)
    const result =
      channel === 'api'
        ? await t.send(program, '/competitors/studies/' + run.id + '/wording-preview', {
            language: 'de',
          })
        : await t.server.call(program, 'competitors_wording_preview', {
            site,
            id: run.id,
            language: 'de',
          })
    const preview = PurchasePreview.parse(result.body.data)
    assert.equal(preview.unavailable, 'closed')
    assert.equal(preview.previewId, null)
  }
  assert.deepEqual(await t.wallet(), before)
  assert.deepEqual(t.bought, [])
})
