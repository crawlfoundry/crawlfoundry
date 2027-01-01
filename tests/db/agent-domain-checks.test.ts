import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import { CheckDetails, CheckRows } from '@crawlfoundry/contracts/agent/backlinks'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import type { CheckRequest } from '@crawlfoundry/contracts/domain-checks'
import { checkAccount } from '@crawlfoundry/core/check-account'
import { purchaseService } from '@crawlfoundry/core'
import { domainCheckService } from '@crawlfoundry/core/domain-checks'
import { organizations } from '@crawlfoundry/database'
import type { Program, Reply } from '../agent.ts'
import { runService } from '../../packages/core/src/runs.ts'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { buying, hosted, samePendingOrder } from '../purchases.ts'

// Checks of any domain that programs order, from a played supplier. Nothing leaves the computer.
const refused = ({ status, body }: Reply) => [status, body.error]
type Uses = Parameters<typeof hosted>[1]

async function cloud(resources: AsyncDisposableStack, uses?: Uses) {
  const { installation, paid, scope } = await hosted(resources, uses)
  const t = await buying(resources, installation)
  const { owner, org, a } = t.fixture
  const known = checkAccount(paid(scope), true) ?? assert.fail()
  const asked: string[] = []
  const play = simulateChecks()
  const account = {
    ...known,
    send: (request: Parameters<typeof play>[0]) => {
      if (request.method === 'POST' && !request.url.endsWith('/id_list')) asked.push(request.url)
      return play(request)
    },
  }
  // Every turn is a worker that knows nothing of the one before.
  async function work() {
    for (let turn = 0; turn < 4; turn++)
      await checkRunner(t.worker, () => account, new AbortController().signal)()
  }
  const ask = (program: Program, body: object) =>
    program.channel === 'mcp'
      ? t.server.call(program, 'backlinks_preview', { action: 'check', ...body })
      : t.send(program, '/domain-checks/previews', body)
  const price = async (program: Program, body: object) =>
    t.data(PurchasePreview, await ask(program, body))
  // What the program sees of a check, on the website or on the way of the organization.
  const read = async <T>(program: Program, schema: z.ZodType<T>, path: string, team = false) =>
    t.data(
      schema,
      await t.server.rest(
        program,
        'GET',
        `/api/v1/${team ? 'organizations/' + org : 'sites/' + (program.connection.sites[0]?.id ?? a)}/domain-checks/${path}`,
      ),
    )
  // The order among everything that runs for the website, under the ID the purchase named.
  const run = (id: string) => runService(t.app).get(owner, a, id)
  // The app names the current access of the organization with every call.
  const person = async () => {
    const found = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(owner.kind === 'session' && found)
    return { ...owner, expectedAccess: found.accessRevision }
  }
  const checks = domainCheckService(t.app, () => account)
  // The page on which a person answers, with the same account.
  const people = purchaseService(
    t.app,
    { keywordRates: undefined, schedules: { getRates: () => undefined }, checkAccounts: () => account },
    t.server.origin,
  )
  const approve = async (number: number) => {
    const { offerId, preview } = await people.price(owner, a, number)
    const { maximumCents, supplierUsd } = preview
    await people.approve(owner, a, number, {
      offerId: offerId ?? assert.fail(),
      ...{ maximumCents, supplierUsd, confirmed: true },
    })
  }
  return { ...t, asked, work, askCheck: ask, price, read, run, person, checks, approve }
}
const wish = { domain: 'fremd.example', parts: ['link_figures', 'linking_domains'], rows: 1000 }

await test('a program orders a check of any domain inside its budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const { org, b, customerB } = t.fixture
  const program = await t.server.connect('mcp')
  const second = await t.server.connect('api')
  await t.agree(program)
  let first = ''

  await suite.test('confirming twice orders once', async () => {
    const offer = await t.price(program, wish)
    assert.partialDeepStrictEqual(offer, {
      ...{ state: 'ready', kind: 'backlinks.domain_check', payer: 'wallet', supplierUsd: null },
      ...{ running: [], reused: { count: 0 }, availableCents: 1000 },
    })
    assert.deepEqual(
      offer.items.map(({ item, quantity, fee }) => [item, quantity, fee]),
      [
        ['link_figures', 1, null],
        ['linking_domains', 1000, null],
      ],
    )
    assert.equal(
      offer.items.reduce((sum, line) => sum + line.cents, 0),
      offer.maximumCents,
    )
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    first = bought.runs[0] ?? ''
    // It runs for the website, so its programs find it there.
    assert.partialDeepStrictEqual(await t.run(first), {
      ...{ kind: 'domainCheck', state: 'running', number: 1, subject: 'fremd.example' },
      connection: { id: program.connection.id },
    })
    // Nobody orders it a second time meanwhile.
    assert.partialDeepStrictEqual(await t.price(second, { ...wish, fresh: true }), {
      ...{ state: 'nothing_to_buy', previewId: null, running: [first] },
    })
  })
  await suite.test('the result is there for the customer and billed once', async () => {
    await t.work()
    assert.partialDeepStrictEqual(await t.run(first), { state: 'completed' })
    const { cost } = await t.run(first)
    const paid = Number(cost.chargedCents)
    assert.ok(paid > 0)
    const spent = await t.server.call(program, 'team_spending', { view: 'purchases' })
    const { items } = spent.body.data as { items: { id: string; charged: unknown }[] }
    const checks = items.filter(({ id }) => id === first)
    assert.equal(checks.length, 1)
    assert.partialDeepStrictEqual(checks[0], { charged: { cents: paid } })
    assert.deepEqual(await t.wallet(), { balance: 1000 - paid, reserved: 0 })
    const rows = await t.read(second, CheckRows, '1/rows?fields=all')
    assert.ok(rows.items.length > 0)
    assert.equal((await t.read(second, CheckDetails, '1', true)).parts.length, 2)
    // The program of another customer learns nothing of it.
    const theirs = await t.server.connect('api', { customer: customerB, sites: [b] })
    const path = `/api/v1/sites/${b}/domain-checks/1`
    assert.deepEqual(refused(await t.server.rest(theirs, 'GET', path)), [404, 'not_found'])
    const again = await t.price(program, wish)
    assert.deepEqual([again.state, again.reused.count], ['nothing_to_buy', 2])
  })
  await suite.test('more rows are another order of the same check', async () => {
    const more = await t.price(program, { check: 1, rows: 3000 })
    assert.equal(more.state, 'ready')
    assert.deepEqual(
      more.items.map(({ item }) => item),
      ['linking_domains'],
    )
    const { runs } = await t.confirm(program, more.previewId)
    await t.work()
    const next = runs[0] ?? ''
    assert.notEqual(next, first)
    for (const id of [first, next])
      assert.partialDeepStrictEqual(await t.run(id), { state: 'completed', number: 1 })
    const { parts } = await t.read(second, CheckDetails, '1')
    assert.ok((parts.find(({ part }) => part === 'linking_domains')?.rows ?? 0) > 1000)
  })
  await suite.test('buying it again needs a person, who orders for the same customer', async () => {
    const again = await t.price(program, { ...wish, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
    const { approval } = await t.confirm(program, again.previewId)
    const number = approval?.number ?? assert.fail()
    await t.approve(number)
    await t.work()
    assert.ok((await t.read(second, CheckRows, '2/rows?fields=all')).items.length > 0)
  })
  await suite.test('the way of the organization names the website that pays', async () => {
    const path = `/api/v1/organizations/${org}/domain-checks/previews`
    const send = (body: object, by = second) => t.server.rest(by, 'POST', path, body)
    const other = { ...wish, domain: 'andere.example' }
    assert.equal(t.data(PurchasePreview, await send(other)).state, 'needs_approval')
    const grouped = await t.server.connect('mcp', { whole: true })
    const check = (site?: string) =>
      t.server.call(grouped, 'backlinks_organization_buy', { ...other, websiteId: t.fixture.a, site })
    assert.equal(t.data(PurchasePreview, await check()).state, 'needs_approval')
    assert.deepEqual(refused(await check(b)), [404, 'not_found'])
    assert.deepEqual(refused(await send({ ...other, websiteId: b })), [404, 'not_found'])
    const { body } = await send({ ...other, domain: undefined })
    assert.deepEqual(body.fields, [{ path: 'domain', issue: 'required' }])
    assert.deepEqual(refused(await send({ check: 99 })), [404, 'not_found'])
  })
})

await test('without a budget a person is asked and nothing is reserved', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const reader = await t.server.connect('api')
  for (const [n, channel] of (['api', 'mcp'] as const).entries()) {
    const program = await t.server.connect(channel)
    const before = await t.wallet()
    const offer = await t.price(program, { ...wish, domain: `${channel}.example` })
    assert.deepEqual([offer.state, offer.reason], ['needs_approval', 'no_budget'])
    const asked = await t.confirm(program, offer.previewId)
    assert.deepEqual([asked.state, asked.runs], ['waiting_approval', []])
    assert.deepEqual(await t.wallet(), before)
    const number = asked.approval?.number ?? assert.fail()
    await t.approve(number)
    await t.work()
    assert.ok((await t.read(reader, CheckRows, `${String(n + 1)}/rows?fields=all`)).items.length > 0)
  }
})

await test('a program that ended sends nothing, and its money is free again', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const program = await t.server.connect('api')
  await t.agree(program)
  const { previewId } = await t.price(program, wish)
  const { state, runs } = await t.confirm(program, previewId)
  assert.deepEqual([state, runs.length], ['accepted', 1])
  await t.server.end(program)
  await t.work()
  assert.deepEqual(t.asked, [])
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  assert.partialDeepStrictEqual(await t.run(runs[0] ?? ''), { state: 'failed' })
})

await test('without an agreement for programs nothing is offered', async () => {
  for (const [open, closed] of [
    ['api', 'mcp'],
    ['mcp', 'api'],
  ] as const) {
    await using resources = new AsyncDisposableStack()
    const t = await cloud(resources, ['app', 'wallet', 'report', 'export', 'reuse', open])
    assert.deepEqual(refused(await t.askCheck(await t.server.connect(closed), wish)), [
      403,
      'not_shared',
    ])
    assert.equal((await t.price(await t.server.connect(open), wish)).state, 'needs_approval')
  }
})

await test('a person may start a check for one of the customers', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await cloud(resources)
  const { org, customerA, customerB, b } = t.fixture
  const owner = await t.person()
  const ask: CheckRequest = {
    check: { kind: 'links', domain: 'fremd.example', modules: [{ module: 'referrers', rows: 1000 }] },
  }
  async function start(request: CheckRequest) {
    const offer = await t.checks.quote(owner, org, request)
    assert.ok(offer.state === 'offer')
    const { id, maximumCents, priceVersion } = offer.quote
    const { number } = await t.checks.buy(owner, org, { id, maximumCents, priceVersion })
    await t.work()
    return number
  }
  const ours = await t.server.connect('api')
  const theirs = await t.server.connect('api', { customer: customerB, sites: [b] })
  const status = async (program: Program, number: number | null) => {
    const site = program.connection.sites[0]?.id ?? ''
    const path = `/api/v1/sites/${site}/domain-checks/${String(number)}`
    return (await t.server.rest(program, 'GET', path)).status
  }
  // Without a customer it stays with people.
  const nobody = await start(ask)
  assert.deepEqual([await status(ours, nobody), await status(theirs, nobody)], [404, 404])
  // A customer is never sent to the check of another one, and pays for its own.
  const named = await start({ ...ask, customer: customerA })
  assert.notEqual(named, nobody)
  assert.deepEqual([await status(ours, named), await status(theirs, named)], [200, 404])
  assert.equal((await t.checks.entry(owner, org, { number: named!, site: null })).customer, customerA)
  const { rows } = await t.admin.query<{ customer_id: string | null }>(
    'SELECT customer_id FROM jobs.check_order WHERE accepted_at IS NOT NULL ORDER BY accepted_at',
  )
  assert.deepEqual(
    rows.map((row) => row.customer_id),
    [null, customerA],
  )
  // Only customers whose websites this person works on.
  const foreign = { ...ask, customer: 'a0000000-0000-4000-8000-00000000dead' }
  await assert.rejects(t.checks.quote(owner, org, foreign), { code: 'forbidden' })
})
