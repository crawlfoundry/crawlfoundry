import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { organizationService, spendingService } from '@crawlfoundry/core'
import { bind, company, listScopes, organizations } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { answer, briefSystem, click, usage, useful, written } from './company-brief-fixture.ts'

const zone = 'Europe/Berlin'

await test('a text about the company counts for the person and in the report, to the cent', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { a, org, owner, editor } = t.fixture
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { briefs, play, sent } = await briefSystem({ app, admin, worker, owner })
  const spending = spendingService(app)
  const service = organizationService(app, randomBytes(32))
  const session = async (actor = owner) => {
    const info = await app.read(actor, (tx) => organizations.info(tx, org))
    assert.ok(info)
    return { ...actor, expectedAccess: info.accessRevision }
  }
  const mine = async (actor = owner) => (await spending.mine(await session(actor), org)).usedCents
  const report = async () => {
    const who = await session()
    const view = await service.spending(who, org, { zone })
    const { rows, total } = await service.spendingJobs(
      who,
      org,
      SpendingJobsRequest.parse({
        ...{ zone, asOf: view.asOf, sort: 'time', descending: false, page: 1, size: 500 },
      }),
    )
    return { ...view, rows, total }
  }
  const held = async () =>
    (
      await admin.query<{ reserved: number }>(
        'SELECT coalesce(sum(reserved),0)::int AS reserved FROM billing.counter',
      )
    ).rows[0]!.reserved

  // While the call runs, its highest price is held everywhere.
  let during = 0
  play.reply = async () => {
    during = await held()
    return answer(useful, '0.0123')
  }
  const ready = { status: 'ready', text: written, paid: { cents: 2, exact: true } }
  assert.deepEqual(await briefs.write(owner, a, click(3)), ready)
  const [first] = await usage(admin)
  const { holds } = (
    await admin.query<{ holds: number }>(
      'SELECT jsonb_array_length(holds) AS holds FROM jobs.company_brief',
    )
  ).rows[0]!
  // At least the month of the organization and the person.
  assert.ok(holds >= 2)
  assert.deepEqual([during, await held()], [holds * first!.maximum, 0])
  // 0.0123 dollars at one euro each are 1.23 cents, rounded up once.
  assert.deepEqual([first!.cost, await mine(), await mine(editor)], [2, 2, 0])

  let view = await report()
  assert.deepEqual([view.totals.jobs, view.totals.cents, view.totals.usd], [1, 0, '0.0123'])
  assert.deepEqual(
    view.tools.map(({ tool, jobs, usd }) => [tool, jobs, usd]),
    [['companyBrief', 1, '0.0123']],
  )
  assert.deepEqual(
    view.sites.map(({ site, usd }) => [site, usd]),
    [[a, '0.0123']],
  )
  assert.partialDeepStrictEqual(view.month, { consumedCents: 2, reservedCents: 0 })
  assert.equal(view.month?.days.at(-1)?.cents, 2)

  // An answer without a usable text costs the operator the same and is named.
  play.reply = () => Promise.resolve(answer({ enough: false }, '0.001'))
  assert.equal((await briefs.write(owner, a, click(3))).status, 'little')
  // A lost answer counts with its highest price. Its dollars stay unknown.
  play.reply = () => Promise.reject(new Error('Lost'))
  assert.equal((await briefs.write(owner, a, click(3))).status, 'failed')
  const most = first!.maximum
  assert.deepEqual([await mine(), await held()], [3 + most, 0])
  view = await report()
  assert.deepEqual(
    view.rows.map(({ tool, result, cents, usd, undeliveredUsd }) => {
      return [tool, result, cents, usd, undeliveredUsd]
    }),
    [
      ['companyBrief', 'delivered', null, '0.0123', '0'],
      ['companyBrief', 'none', null, '0.001', '0.001'],
      ['companyBrief', 'unclear', null, null, null],
    ],
  )
  assert.partialDeepStrictEqual(view.totals, { usd: '0.0133', undeliveredUsd: '0.001' })
  assert.partialDeepStrictEqual(view.total, { usd: '0.0133', undeliveredUsd: '0.001' })
  assert.equal(view.month?.consumedCents, 3 + most)

  // The server stopped during a call. The worker closes it, and an answer that
  // arrives later changes no amount.
  let arrive: (reply: string) => void = () => undefined
  play.reply = () => new Promise((resolve) => (arrive = resolve))
  const late = briefs.write(owner, a, click(3))
  while (sent.length < 4) await delay(10)
  assert.equal((await report()).rows.at(-1)?.result, 'running')
  await company.closeBriefs(worker)
  assert.ok((await held()) > 0, 'a call that just started is left alone')
  await admin.query(
    'UPDATE jobs.company_brief SET created_at=created_at-600001 WHERE settled_at IS NULL',
  )
  await company.closeBriefs(worker)
  await company.closeBriefs(worker)
  assert.deepEqual([await held(), await mine()], [0, 3 + 2 * most])
  arrive(answer(useful, '0.0123'))
  assert.deepEqual(await late, {
    ...{ status: 'ready', text: written, paid: { cents: 3 + 2 * most, exact: false } },
  })
  assert.deepEqual([await held(), await mine()], [0, 3 + 2 * most])
  // The operator's own account keeps its reservation until the invoice is checked.
  assert.deepEqual(
    (await usage(admin)).map((row) => row.cost),
    [2, 1, null, null],
  )

  // The limit of the organization stops the next call before anything is sent.
  await admin.query(
    `UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1 AND unit='cents'`,
    [org, 3 + 2 * most],
  )
  await assert.rejects(briefs.write(owner, a, click(3)), { code: 'unavailable' })
  // The same when the limit is reached between the price and the order.
  const order = await app.write(owner, async (tx) => {
    const [scope] = await listScopes(tx, a)
    await bind(tx, scope!, 'start')
    return company.orderBrief(tx, scope!, {
      ...{ ref: randomUUID(), automatic: false, source: 'document', maximumCents: 1 },
      ...{ supplierCents: 1, binding: {} },
    })
  })
  assert.equal(order, 'limit')
  assert.deepEqual([sent.length, (await usage(admin)).length, await held()], [4, 4, 0])
})
