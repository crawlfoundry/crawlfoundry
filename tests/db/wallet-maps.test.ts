// Google Maps rankings from the balance of the Cloud. They need an agreement of their own:
// one for organic checks does not cover them, and the other way round.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AreaScheduleCommand, type AreaConfig } from '@crawlfoundry/contracts/documents'
import { revokeAgreement } from '../../packages/database/src/purchase-channel.ts'
import { activate, hosted, morning, single } from './area-run-fixture.ts'
import { businessSearch, mapsGrid } from './maps-run-fixture.ts'
import { listedSpending, past } from './spending-fixture.ts'

type Cloud = Awaited<ReturnType<typeof hosted>>
const plan = (config: AreaConfig) => ({
  config,
  cadence: 'daily' as const,
  maximumRuns: 1,
  capPerRunCents: null,
  capTotalCents: null,
})
const quoted = ({ service, owner, a }: Cloud, config: AreaConfig) =>
  service.preview(owner, a, { ...plan(config), firstAt: morning })
const buy = ({ service, owner, a }: Cloud, config: AreaConfig) =>
  activate(service, owner, a, config, { maximumRuns: 1 })

// A closed product shows no price, and a made-up offer does not open it.
async function refused(t: Cloud, config: AreaConfig) {
  const before = await t.wallet()
  const quote = await quoted(t, config)
  assert.deepEqual([quote.priced, quote.reason, quote.offerId], [false, 'rates', undefined])
  const { item } = await t.service.change(t.owner, t.a, {
    action: 'save',
    firstAt: morning,
    ...plan(config),
  })
  assert.ok(item)
  await assert.rejects(
    t.service.change(
      t.owner,
      t.a,
      AreaScheduleCommand.parse({
        action: 'activate',
        id: item.id,
        version: item.version,
        offerId: randomUUID(),
        confirmed: true,
        maximumRuns: 1,
        priceVersion: 2,
        maximumCents: 1,
        totalCents: 1,
        externalUsd: null,
        totalExternalUsd: null,
        firstAt: morning,
      }),
    ),
    { code: 'not_configured' },
  )
  await t.tick()
  assert.equal((await t.run(item.id)).length, 0)
  assert.deepEqual(await t.wallet(), before)
}
const runOf = async (t: Cloud, schedule: string) => {
  const { rows } = await t.cash.query<{ id: string }>(
    'SELECT id FROM jobs.area_run WHERE schedule_id=$1',
    [schedule],
  )
  assert.ok(rows[0])
  return rows[0].id
}
// What the lock in front of every reservation asks, without the exception for test databases.
const asked = async (t: Cloud, run: string, team = t.org) =>
  (
    await t.cash.query<{ product: string; open: boolean }>(
      `SELECT n.product,billing.product_open('cloud',n.supplier,n.product,n.account_hash) AS open
       FROM billing.order_needs('area',$1,$2) n`,
      [team, run],
    )
  ).rows

await test('an agreement for organic checks sells no Google Maps rankings, its own one does', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  const grid = await mapsGrid(t.app, t.owner, t.a)
  const search = await businessSearch(t.cash)
  t.supplier.ready = true
  await refused(t, grid)
  await refused(t, search)
  assert.equal(t.supplier.posts, 0)
  assert.equal((await quoted(t, single)).priced, true)

  // 9 points × 0.0006 USD with the markup, rounded up once.
  const agreement = await t.agree({ products: ['areaMaps'] })
  const quote = await quoted(t, grid)
  assert.deepEqual(
    [quote.priced, quote.reason, quote.maximumCents, quote.totalCents, quote.externalUsd],
    [true, null, 1, 1, null],
  )
  const bought = await buy(t, grid)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  await t.tick(3)
  assert.equal(t.supplier.posts, 1)
  assert.partialDeepStrictEqual(await t.run(bought), [
    { state: 'ready', cost: 1, maximum: 1, documents: 1 },
  ])
  assert.deepEqual(await t.wallet(), { balance: 999, reserved: 0 })
  const run = await runOf(t, bought)
  assert.deepEqual(await t.spent(run), [{ kind: 'paid', cents: 1 }])

  // The search is a purchase of the same product.
  const found = await buy(t, search)
  await t.tick(3)
  assert.equal(t.supplier.posts, 2)
  assert.partialDeepStrictEqual(await t.run(found), [{ state: 'ready', cost: 1, documents: 0 }])
  assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })

  // Both purchases stand in the spending report of their website. It ends at the real time, so
  // what happened on the simulated day moves there.
  await past(t.cash, async () => {
    const now = Date.now() - 1000
    await t.cash.query('UPDATE jobs.area_run SET accepted_at=$1', [now])
    await t.cash.query("UPDATE billing.ledger_event SET at=$1 WHERE source='area'", [now])
  })
  const spending = await listedSpending(t.app, t.owner, t.org)
  for (const id of [run, await runOf(t, found)])
    assert.deepEqual(spending.get(id), ['area', t.a, 'delivered', 1, null, null])

  // The lock knows the product from the run and nothing of a foreign or missing run.
  for (const id of [run, await runOf(t, found)])
    assert.deepEqual(await asked(t, id), [{ product: 'areaMaps', open: true }])
  assert.deepEqual(await asked(t, run, t.foreignOrg), [])
  assert.deepEqual(await asked(t, randomUUID()), [])
  await assert.rejects(
    t.cash.query("SELECT billing.purchase_reserve($1,'area',$2,$3,1,2,$4)", [
      t.org,
      randomUUID(),
      t.owner.subject,
      Date.now(),
    ]),
    { code: '42501' },
  )
  assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })

  // Withdrawn between the approval and the date: nothing is reserved or sent.
  const late = await buy(t, grid)
  assert.equal(await revokeAgreement(t.cash, t.epoch, agreement), true)
  await t.tick(2)
  assert.equal(t.supplier.posts, 2)
  assert.deepEqual(await t.run(late), [])
  assert.partialDeepStrictEqual(await t.plan(late), { state: 'blocked', reason: 'rates' })
  assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })
  assert.deepEqual(await asked(t, run), [{ product: 'areaMaps', open: false }])
  await refused(t, grid)

  // Another organization sees neither the price nor the place.
  await assert.rejects(t.service.preview(t.other, t.a, plan(grid)), { code: 'not_found' })
  assert.deepEqual(await t.wallet(t.foreignOrg), { balance: 0, reserved: 0 })
})

await test('an agreement for Google Maps rankings sells no organic checks', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await hosted(resources)
  const grid = await mapsGrid(t.app, t.owner, t.a)
  t.supplier.ready = true
  const organic = await buy(t, single)
  await t.tick(3)
  const run = await runOf(t, organic)
  assert.deepEqual(await asked(t, run), [{ product: 'area', open: true }])

  await t.cash.query('UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE epoch=$1', [
    t.epoch,
  ])
  await t.agree({ products: ['areaMaps'] })
  await refused(t, single)
  assert.deepEqual(await asked(t, run), [{ product: 'area', open: false }])
  assert.equal(t.supplier.posts, 1)
  await buy(t, grid)
  await t.tick(3)
  assert.equal(t.supplier.posts, 2)
})
