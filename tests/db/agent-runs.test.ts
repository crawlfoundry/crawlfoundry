// Runs for programs: a connection sees and stops only what belongs to areas it may use, on
// its own websites (jobs.run_area in automation_opening.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import {
  buyMarket,
  dashboard,
  digest,
  keywordOrderService,
  ordersPage,
  quoteMarket,
  startAudit,
} from '@crawlfoundry/core'
import { backlinkService } from '@crawlfoundry/core/backlinks'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import type { Principal } from '@crawlfoundry/database'
import { agentServer, origin, type Program, type Reply } from '../agent.ts'
import { setup, standard } from '../setup.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'
import { order as buyDomain, orderKeyword } from './market-dispatch-fixture.ts'
import { world } from './keyword-discovery-fixture.ts'

type Item = Record<string, unknown> & { id: string }
const data = ({ body, text }: Reply) => (body.data ?? assert.fail(text)) as Item
const ids = (reply: Reply) => (data(reply).items as Item[]).map(({ id }) => id)
const refusal = ({ status, body }: Reply) => [status, body.error]

// failure_supplier.sql: only the operator can settle an account of the installation.
await test('a refused purchase names its supplier to nobody but the signed-in operator', async () => {
  await using t = await setup()
  const { a, owner, other } = t.fixture
  const domain = 'garten.example'
  const day = new Date().toISOString().slice(0, 10)
  const base = marketSupplier(t, a)
  assert.ok(base.dataforseo)
  const config = { ...base, dataforseo: { ...base.dataforseo, keywords: true } }
  const wish = { kind: 'marketLinks', domain, from: day, to: day, page: 1, market }
  const order = { selection: MarketSelection.parse(wish), refresh: true }
  const { id, priceVersion, maximumCents, pricing } = await quoteMarket(t.app, owner, a, order, config)
  const consent = { id, priceVersion, maximumCents, confirmed: true as const }
  await buyMarket(t.app, owner, a, { ...consent, externalUsd: pricing?.externalUsd }, config)
  await buyDomain(t, config, domain)
  await orderKeyword(t, config, 'gartenschere')
  for (const [table, state] of [
    ['market_order', 'failed'],
    ['keyword_order', 'blocked'],
  ])
    await t.admin.query(
      `UPDATE jobs.${table} SET state='${state}',failure='balance',charged=0,settled_at=$1`,
      [Date.now()],
    )
  const operator = (who: { subject: string }) =>
    t.admin.query('UPDATE app.installation SET operator_id=$1', [who.subject])
  const links = backlinkService(t.app)
  const profile = domainProfileService(t.app)
  const named = async () => {
    const { packages } = await links.prices(owner, a, { domain })
    const parts = packages?.flatMap((pack) => pack.parts.flatMap(({ failure }) => failure ?? []))
    const { failed } = await links.view(owner, a, { domain, span: 30 })
    const { modules } = await profile.status(owner, a, { domain, group: 'keywords', market })
    const states = modules.filter(({ state }) => state === 'failed')
    const { orders } = await keywordOrderService(t.app).list(owner, a)
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    const history = await ordersPage(t.app, owner, { view, workspaceId: a })
    const found = [parts, failed, states, orders, history.rows.map(({ detail }) => detail)]
    return found.map((list) => {
      const issues = list as { supplier?: string; reason?: string; failure?: string }[]
      for (const issue of issues) assert.equal(issue.reason ?? issue.failure, 'balance')
      return issues.map((issue) => ('supplier' in issue ? issue.supplier : null))
    })
  }
  // Packages, the links page, the domain page, the keyword orders and all three receipts.
  const everywhere = (name: string | null) => [[name], [name], [name], [name], [name, name, name]]
  assert.deepEqual(await named(), everywhere(null))
  await operator(owner)
  assert.deepEqual(await named(), everywhere('dataforseo'))
  await assert.rejects(links.view(other, a, { domain, span: 30 }), { code: 'not_found' })

  // The operator's own programs do not learn it either, whatever they ask the database.
  await using server = await agentServer(t)
  for (const kind of ['api', 'mcp'] as const) {
    const program = await server.connect(kind, { sites: [a], rights: { backlinks: ['read'] } })
    const signed = {
      ...{ kind, digest: digest(program.token), client: '', area: 'backlinks', right: 'read' },
      resource: new URL(program.address, origin).href,
    } as Principal
    const { rows } = await t.app.read(signed, (tx) =>
      tx.execute(sql`SELECT jobs.failure_supplier(${id}::uuid,true,'balance') AS name`),
    )
    assert.deepEqual(rows, [{ name: null }])
  }
  const api = await server.connect('api', { sites: [a], rights: { backlinks: ['read'] } })
  for (const path of ['runs/' + id, 'backlinks/packages']) {
    const reply = await server.rest(api, 'GET', `/api/v1/sites/${a}/${path}`)
    assert.equal(reply.status, 200)
    assert.match(reply.text, /"balance"/)
    assert.doesNotMatch(reply.text, /dataforseo/i)
  }

  // Paid from a balance, so no account of the operator stands behind it.
  await t.admin.query(`UPDATE jobs.market_order SET plan=plan||'{"wallet":{}}'`)
  await t.admin.query("UPDATE jobs.keyword_order SET plan=plan#-'{rates,direct}'")
  assert.deepEqual(await named(), everywhere(null))
})

await test('research refused by the account of the supplier says so to the operator alone', async (suite) => {
  const refusal = JSON.stringify({ status_code: 40100, cost: 0, tasks: [] })
  const answer = (reply: string) => {
    const envelope = JSON.parse(reply) as { tasks: object[] }
    const empty = { status_code: 40200, cost: 0, result: null, result_count: 0 }
    const tasks = envelope.tasks.map((task) => ({ ...task, ...empty }))
    return JSON.stringify({ ...envelope, cost: 0, tasks_error: 1, tasks })
  }
  // The free account check before a request, and the answer to the request itself.
  for (const [name, reason, hooks] of [
    ['the account check', 'refused', { accountCheck: () => refusal }],
    ['the answer', 'balance', { dataforseo: (_, reply) => Promise.resolve(answer(reply())) }],
  ] satisfies [string, string, Parameters<typeof world>[1]][])
    await suite.test(name, async () => {
      await using t = await setup()
      const { a, owner, other } = t.fixture
      await using w = await world(t, hooks)
      await w.start()
      const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
      const { id } = await w.confirm(owner, a, 1, quote)
      await w.drain()
      const order = async () =>
        (await w.discovery.orders(owner, a, 1)).orders.find((found) => found.id === id)
      const free = { state: 'failed', chargedCents: 0, heldCents: 0 }
      assert.partialDeepStrictEqual(await order(), { ...free, supplier: 'dataforseo', reason })
      await t.admin.query('UPDATE app.installation SET operator_id=$1', [other.subject])
      const plain = await order()
      assert.partialDeepStrictEqual(plain, free)
      assert.ok(plain && !('supplier' in plain) && !('reason' in plain))
    })
})

await test('programs follow and stop the runs of their areas', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, org, foreignOrg, customerA, owner } = t.fixture
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  await using w = await world(t)
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  const { id: order } = await w.confirm(owner, a, 1, quote)
  const crawl = async (site: WorkspaceId) =>
    (await startAudit(t.app, owner, site, randomUUID(), standard)).operationId
  const [mine, next, foreign] = [await crawl(a), await crawl(sibling), await crawl(b)]

  const connect = (rights: ConnectionRights) => server.connect('mcp', { sites: [a, sibling], rights })
  const look = await connect({ audit: ['read'] })
  const crawler = await connect({ audit: ['read', 'run'], research: ['read'] })
  const list = (from: Program, args: object = {}, site: string = a) =>
    server.call(from, 'runs_get', { site, view: 'list', ...args })
  const one = (from: Program, runId: string, site: string = a) =>
    server.call(from, 'runs_get', { site, view: 'one', runId })
  const cancel = (from: Program, runId: string, site: string = a) =>
    server.call(from, 'runs_cancel', { site, runId })

  await suite.test('the list and one run show only areas with the right to read', async () => {
    assert.deepEqual(ids(await list(look)), [mine])
    assert.ok(!ids(await list(look, { kinds: ['discovery'] })).length)
    assert.deepEqual(refusal(await one(look, order)), [404, 'not_found'])
    assert.ok(ids(await list(crawler)).includes(order))
    assert.partialDeepStrictEqual(data(await one(crawler, order)), {
      kind: 'discovery',
      area: 'research',
    })
    // An area that no run belongs to shows none.
    assert.deepEqual(ids(await list(await connect({ sites: ['read'] }))), [])
  })

  await suite.test('a run belongs to one website', async () => {
    assert.deepEqual(ids(await list(look, {}, sibling)), [next])
    assert.deepEqual(refusal(await one(look, next)), [404, 'not_found'])
    assert.deepEqual(refusal(await cancel(crawler, next)), [404, 'not_found'])
    assert.equal((await list(look, {}, b)).status, 404)
  })

  await suite.test('stopping needs the right to run in the area of the run', async () => {
    assert.deepEqual(refusal(await cancel(look, mine)), [403, 'forbidden'])
    assert.deepEqual(refusal(await cancel(crawler, order)), [403, 'forbidden'])
    assert.equal(data(await one(look, mine)).state, 'queued')
    const stopped = data(await cancel(crawler, mine))
    assert.partialDeepStrictEqual(stopped, { id: mine, state: 'cancelled', cancellable: false })
    // Sent twice by a program that saw no answer.
    assert.equal(data(await cancel(crawler, mine)).state, 'cancelled')
    assert.equal(data(await one(look, next, sibling)).state, 'queued')
  })

  await suite.test('the organization shows only the websites of the connection', async () => {
    const program = await server.connect('api', { sites: [a, sibling], rights: { audit: ['read'] } })
    const base = `/api/v1/organizations/${org}/runs`
    assert.deepEqual(ids(await server.rest(program, 'GET', base)), [next, mine])
    const only = await server.rest(program, 'GET', `${base}?siteIds[]=${b}`)
    assert.ok(only.status !== 200 || !ids(only).length, only.text)
    assert.equal((await server.rest(program, 'GET', `${base}/${foreign}`)).status, 404)
    assert.equal((await server.rest(program, 'GET', `${base}/${next}`)).status, 200)
    const foreignBase = `/api/v1/organizations/${foreignOrg}/runs`
    assert.equal((await server.rest(program, 'GET', foreignBase)).status, 404)
    assert.equal((await server.rest(program, 'POST', `${base}/${next}/cancel`, {})).status, 403)
  })
})
