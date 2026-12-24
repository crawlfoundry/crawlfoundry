// The monthly purchase limit of the cloud and an installation of the former
// profile. A refusal is a signed receipt over zero cents: the order ends, both
// reservations are free again and the supplier never hears of it.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { connectAction, dashboard, keywordOrderService } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { Transport } from '@crawlfoundry/core/providers'
import { Challenge, ConnectOverview, Consent } from '@crawlfoundry/contracts/connect'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { maintain } from '@crawlfoundry/database/operator'
import { connectRoutes } from '../../apps/server/src/routes/connect-test.ts'
import { simulatedSupplier } from '../cloud-metrics.ts'
import { connectSettings } from '../connect-profile.ts'
import { fund, installation, profile } from '../connect-installation.ts'
import { confirmation } from '../keyword-orders.ts'

await test('former pairing: no limit, a used up limit and the last place for one of two', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources, 'connect-local')
  const cloud = await installation(resources, 'connect-cloud')
  const cash = cloud.sql
  const settings = connectSettings(cloud.fixture.org)
  const relay = { ...settings.relay, epoch: cloud.epoch }
  const requests: string[] = []
  const server = profile(
    relay,
    simulatedSupplier(requests, () => undefined),
  )
  assert.ok(server.side === 'cloud')
  const routes = connectRoutes({ db: cloud.db, actor: () => Promise.resolve(cloud.admin) }, server)
  routes.onError((_error, c) => c.json({ error: 'denied' }, 403))
  const transport: Transport = async ({ url, headers, body }) => {
    const result = await routes.request(url, {
      method: 'POST',
      headers: headers ?? {},
      body: body ?? '',
    })
    if (!result.ok) throw new Error('Rejected request')
    return result.text()
  }
  const peer = profile(
    { ...settings.client, epoch: site.epoch, organizationId: site.fixture.org },
    transport,
  )
  assert.ok(peer.side === 'local')
  const { org, a, owner } = site.fixture
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const challenge = Challenge.parse(
    await connectAction(site.db, site.admin, org, peer, { action: 'begin' }),
  )
  const terms = Consent.parse({ ...challenge, dailyLimit: 50 })
  await connectAction(cloud.db, cloud.admin, cloud.fixture.org, server, {
    action: 'approve',
    terms,
    confirmed: true,
  })
  await connectAction(site.db, site.admin, org, peer, { action: 'activate', terms, confirmed: true })
  await fund(cash, cloud, terms.id, relay.agreement.reference)
  await connectAction(site.db, site.admin, org, peer, {
    action: 'allocate',
    id: terms.id,
    dailyLimit: 50,
    confirmed: true,
  })

  const orders = keywordOrderService(site.db, peer.rates)
  const workers = [await site.worker(), await site.worker()] as const
  const confirm = async (phrase: string) => {
    const quote = await orders.quote(site.actor, a, {
      kind: 'metrics',
      depth: null,
      fresh: false,
      targets: await site.add([phrase]),
    })
    assert.equal(quote.maximumCents, 2)
    await orders.admit(site.actor, a, randomUUID(), confirmation(quote))
    return KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  }
  const run = (job: KeywordDelivery, worker: (typeof workers)[number] = workers[0]) =>
    processKeywordOrder(worker, job, { rates: peer.rates, connect: peer })
  const limit = (cents: number) =>
    cash.query('SELECT billing.set_connect_supply_limit($1,$2)', [cents, 'test'])
  const money = async () => {
    const { rows } = await cash.query<{ balance: number; reserved: number; used: number }>(
      `SELECT balance::int,reserved::int,billing.connect_supply_used(billing.now_ms())::int AS used
       FROM billing.wallet WHERE organization_id=$1`,
      [cloud.fixture.org],
    )
    return rows[0]!
  }
  const left = async () => {
    const team = (await dashboard(site.db, owner)).directory?.organizations.find(
      (row) => row.organizationId === org,
    )
    assert.ok(team)
    const operator = { ...owner, expectedAccess: team.accessRevision }
    return ConnectOverview.parse(
      await connectAction(site.db, operator, org, peer, { action: 'overview' }),
    ).localRemainingCents
  }
  const stored = async ({ id }: KeywordDelivery) =>
    (
      await site.sql.query<{ state: string; failure: string | null; charged: number }>(
        'SELECT state,failure,charged FROM jobs.keyword_order WHERE id=$1',
        [id],
      )
    ).rows[0]
  const declined = { state: 'failed', failure: 'declined', charged: 0 }
  const refusals = async () =>
    (
      await cash.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM billing.connect_sale WHERE state='denied' AND charged=0",
      )
    ).rows[0]!.n
  const status = () => maintain(cloud.urls.migrate, cloud.epoch, { action: 'status' })
  const start = await money()
  const room = await left()
  assert.deepEqual([start.reserved, start.used, room], [0, 0, 50])

  await suite.test('no limit is recorded', async () => {
    assert.ok(!('connectLimit' in (await status())))
    await cash.query('DELETE FROM billing.connect_supply_limit')
    assert.partialDeepStrictEqual(await status(), { connectLimit: 'missing' })
    const job = await confirm('Tulpen')
    assert.equal(await left(), 48, 'the confirmed maximum is held here')
    assert.equal(await run(job), 'failed')
    assert.deepEqual(await stored(job), declined)
    assert.equal(await run(job), null, 'nothing stays open')
    assert.deepEqual([await money(), await left(), await refusals()], [start, room, 1])
    assert.deepEqual(requests, [])
  })
  await suite.test('the limit is used up', async () => {
    await limit(1)
    assert.ok(!('connectLimit' in (await status())))
    const job = await confirm('Rosen')
    assert.equal(await run(job), 'failed')
    assert.deepEqual(await stored(job), declined)
    assert.deepEqual([await money(), await left(), await refusals()], [start, room, 2])
    assert.deepEqual(requests, [])
    const { rows } = await cash.query(
      'SELECT refused_at IS NOT NULL AS told FROM billing.connect_supply_limit',
    )
    assert.deepEqual(rows, [{ told: true }], 'the operator hears of it')
  })
  await suite.test('two purchases at once and room for one', async () => {
    await limit(3)
    const jobs = [await confirm('Nelken'), await confirm('Lilien')] as const
    const states = await Promise.all(jobs.map((job, i) => run(job, workers[i])))
    assert.deepEqual(states.toSorted(), ['completed', 'failed'])
    assert.deepEqual(await stored(jobs[states.indexOf('failed')]!), declined)
    assert.deepEqual(await money(), { balance: start.balance - 2, reserved: 0, used: 2 })
    assert.deepEqual([await left(), await refusals()], [48, 3])
  })
  await suite.test('an order confirmed before runs once the limit is raised', async () => {
    const job = await confirm('Astern')
    await limit(1000)
    assert.equal(await run(job), 'completed')
    assert.deepEqual(await money(), { balance: start.balance - 4, reserved: 0, used: 4 })
  })
})
