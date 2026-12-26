// The last look before anything leaves the installation. Whatever a person changed since
// the purchase counts, and an answer that got lost is looked up, never bought again.
import assert from 'node:assert/strict'
import type { Client } from 'pg'
import { test } from 'node:test'
import type { Connection } from '@crawlfoundry/contracts/agent/connections'
import { agentServer, type Program } from '../agent.ts'
import { tomorrow } from '../area-clock.ts'
import { expireLease, simulatedSupplier } from '../cloud-metrics.ts'
import { buying, hosted, shareable, type Buying } from '../purchases.ts'
import { setup } from '../setup.ts'
import { hour, selfhost, single } from './area-run-fixture.ts'
import { shop } from './domain-checks-shop.ts'
import { appRuns } from './visibility-app-runs.ts'

const decide = async (t: Buying, number: number) => {
  const { owner, a } = t.fixture
  const { offerId, preview } = await t.people.price(owner, a, number)
  const { maximumCents, supplierUsd } = preview
  const consent = {
    offerId: offerId ?? assert.fail(),
    maximumCents,
    supplierUsd,
    confirmed: true,
  } as const
  await t.people.approve(owner, a, number, consent)
}

await test('keyword data is stopped between the purchase and the request', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const cloud = await hosted(resources)
  const t = await buying(resources, cloud.installation)
  let word = 0
  const bought = async (program: Program) => {
    const purchase = await t.buy(program, ['wort ' + String(++word)])
    assert.equal(purchase.state, 'accepted')
    return purchase.runs[0] ?? assert.fail()
  }
  const program = async () => {
    const created = await t.server.connect('api')
    await t.agree(created)
    return created
  }
  // Nothing was asked and nothing stays reserved.
  const stopped = async (order: string) => {
    const asked = t.requests.length
    assert.notEqual(await t.deliver(order), 'completed')
    assert.equal(t.requests.length, asked)
    assert.equal((await t.wallet())?.reserved, 0)
  }

  const changes: Record<string, (program: Program) => Promise<unknown>> = {
    'the connection ended': (each) => t.server.end(each),
    'the budget is paused': (each) => t.setBudget(each, 'pause'),
    'the budget ended': (each) => t.setBudget(each, 'end'),
    'the budget ran out of time': ({ connection }) =>
      t.admin.query('UPDATE app.grant_mandate SET ends_at=starts_at+1 WHERE grant_id=$1', [
        connection.id,
      ]),
    'the right to buy was taken back': ({ connection }) =>
      t.admin.query("DELETE FROM app.grant_right WHERE grant_id=$1 AND need='buy'", [connection.id]),
  }
  for (const [name, change] of Object.entries(changes))
    await suite.test(name, async () => {
      const each = await program()
      const order = await bought(each)
      await change(each)
      await stopped(order)
    })

  await suite.test('a new budget keeps what the old one allowed', async () => {
    const each = await program()
    const order = await bought(each)
    await t.agree(each)
    assert.equal(await t.deliver(order), 'completed')
  })

  await suite.test('a pause does not stop what a person approved', async () => {
    const each = await program()
    await t.setBudget(each, 'pause')
    const asked = await t.buy(each, ['von hand'])
    assert.equal(asked.reason, 'paused')
    await decide(t, asked.approval?.number ?? assert.fail())
    const { runs } = await t.confirm(each, asked.previewId)
    assert.equal(await t.deliver(runs[0] ?? assert.fail()), 'completed')

    const second = await t.buy(each, ['noch einmal von hand'])
    await decide(t, second.approval?.number ?? assert.fail())
    const again = await t.confirm(each, second.previewId)
    await t.server.end(each)
    await stopped(again.runs[0] ?? assert.fail())
  })

  await suite.test('a lost answer is looked up and charged once', async () => {
    const each = await program()
    const purchase = await t.buy(each, ['verlust'])
    const order = purchase.runs[0] ?? assert.fail()
    const requests: string[] = []
    const send = simulatedSupplier(requests, () => undefined)
    await t.deliver(order, send)
    // Ended meanwhile: what already left is still settled.
    await t.server.end(each)
    await expireLease(t.admin, order)
    await t.deliver(order, send)
    const orders = requests.filter((path) => path.endsWith('/keyword_overview/live'))
    assert.equal(orders.length, 1, requests.join())
    assert.ok(requests.some((path) => path.endsWith('/id_list')))
    assert.equal((await t.wallet())?.reserved, 0)
  })

  await suite.test('the person behind the connection may no longer buy', async () => {
    const each = await program()
    const order = await bought(each)
    await t.admin.query("UPDATE app.membership SET role='member',level='read' WHERE user_id=$1", [
      t.fixture.owner.subject,
    ])
    await stopped(order)
  })
})

// An order as a program would have bought it, for sources whose tools come later.
async function assign(
  admin: Client,
  connection: Connection,
  site: string,
  { source, order, area }: { source: string; order: string; area: string },
) {
  await admin.query(
    `WITH o AS (INSERT INTO jobs.agent_offer(grant_id,workspace_id,organization_id,customer_id,epoch,stamp,kind,fingerprint,
       input,terms,shown,payer,maximum_cents,fresh,created_at,expires_at,state,accepted_at)
     SELECT g.id,$2,g.organization_id,g.customer_id,g.epoch,'',$5,repeat('0',64),'{}','{"quotes":[],"needs":[]}','{}','wallet',100,false,1,2,'accepted',1
     FROM app.access_grant g WHERE g.id=$1 RETURNING id)
     INSERT INTO jobs.agent_order(source,order_id,offer_id,created_at) SELECT $3,$4,o.id,1 FROM o`,
    [connection.id, site, source, order, area + '.test'],
  )
}

await test('a check of a domain is not sent for an ended connection', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send } = await shop(resources)
  const server = resources.use(await agentServer(t))
  for (const ended of [false, true]) {
    const program = await server.connect('mcp')
    const { id } = await quote()
    await accept(id)
    await assign(t.admin, program.connection, t.fixture.a, {
      source: 'market',
      order: id,
      area: 'backlinks',
    })
    if (ended) await server.end(program)
    assert.equal((await send(id, 1)).state, ended ? 'access' : 'send')
    await t.admin.query("UPDATE data.domain_check SET domain='andere.example'")
  }
})

await test('questions to AI systems stop with their connection', async () => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const runs = await appRuns(t, cleanup)
  const server = cleanup.use(await agentServer(t))
  await shareable(t.admin, t.epoch, 'selfhost', runs.account.hash, ['visibility_app'])
  for (const ended of [false, true]) {
    const program = await server.connect('mcp')
    await runs.start(
      [await runs.question(ended ? 'Wer liefert Holz?' : 'Wer baut Hochbeete?')],
      'chatgpt_app',
    )
    const [batch] = await runs.rows<{ id: string }>(
      'SELECT id FROM jobs.visibility_batch b WHERE NOT EXISTS(SELECT FROM jobs.agent_order o WHERE o.order_id=b.id)',
    )
    await assign(t.admin, program.connection, t.fixture.a, {
      source: 'visibility',
      order: batch?.id ?? assert.fail(),
      area: 'ai_visibility',
    })
    if (ended) await server.end(program)
    await runs.pass()
    await runs.later()
    await runs.pass()
    await runs.settle()
    assert.equal(runs.service.sent.length, 1)
    assert.equal((await runs.newest()).status === 'completed', !ended)
  }
})

await test('a grid that a connection pays for rests when it ends', async () => {
  for (const ended of [false, true]) {
    await using resources = new AsyncDisposableStack()
    const t = await selfhost(resources)
    const server = resources.use(await agentServer({ app: t.app, fixture: t }))
    const program = await server.connect('mcp')
    const order = await t.start(single)
    await assign(t.admin, program.connection, t.a, { source: 'schedule', order, area: 'local' })
    if (ended) await server.end(program)
    await t.setClock(tomorrow + 9 * hour)
    await t.tick()
    const { state, reason } = await t.plan(order)
    assert.deepEqual([state, reason], ended ? ['blocked', 'permission'] : ['active', null])
    assert.equal(t.supplier.posts, ended ? 0 : 1)
  }
})
