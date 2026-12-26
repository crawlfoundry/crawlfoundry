// Runs for programs: a connection sees and stops only what belongs to areas it may use, on
// its own websites (jobs.run_area in automation_opening.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { startAudit } from '@crawlfoundry/core'
import { agentServer, type Program, type Reply } from '../agent.ts'
import { setup, standard } from '../setup.ts'
import { world } from './keyword-discovery-fixture.ts'

type Item = Record<string, unknown> & { id: string }
const data = ({ body, text }: Reply) => (body.data ?? assert.fail(text)) as Item
const ids = (reply: Reply) => (data(reply).items as Item[]).map(({ id }) => id)
const refusal = ({ status, body }: Reply) => [status, body.error]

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
