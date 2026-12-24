// The service stops while the requests of a check are on their way or still being checked.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { finishPurchases } from '@crawlfoundry/core'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { closeWorker } from '@crawlfoundry/worker/run'
import { organizations, type Database } from '@crawlfoundry/database'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { domainCheckService } from '../../packages/core/src/domain-checks.ts'
import { checkAccount, type CheckAccount } from '../../packages/core/src/providers/check-account.ts'
import { MarketSupplier } from '../../packages/core/src/providers/market-supplier.ts'
import { setup, type TestSystem } from '../setup.ts'

const requests = {
  links: {
    check: {
      kind: 'links' as const,
      domain: 'fremd.example',
      modules: [
        { module: 'linkTotals' as const, rows: 1 },
        { module: 'anchors' as const, rows: 1000 },
      ],
    },
  },
  // Both systems are asked at once.
  prompt: {
    check: {
      kind: 'prompt' as const,
      domain: 'fremd.example',
      brand: 'Fremd',
      question: 'Welche Werkzeuge helfen bei der Suche?',
      engines: ['chatgpt' as const, 'gemini' as const],
    },
    place: { market: 'DE' as const, language: 'de' as const },
  },
}
type Kind = keyof typeof requests
const paid = ({ method, url }: ProviderRequest) => method === 'POST' && !url.endsWith('/id_list')

async function bought(t: TestSystem, kind: Kind, hold: (request: ProviderRequest) => Promise<unknown>) {
  const { org } = t.fixture
  const played = checkAccount(
    MarketSupplier.parse({
      organizationId: org,
      workspaceId: randomUUID(),
      customerId: randomUUID(),
      grantId: randomUUID(),
      keepCopy: true,
      origin: 'https://market.example.test',
      bearer: 'x'.repeat(40),
      simulated: true,
      validUntil: Date.now() + 3600000,
      priceVersion: 1,
      dailyBudgetCents: 500,
      domainSnapshot: { maximumCents: 10, rows: 100 },
      marketLinks: { maximumCents: 10, rows: 100 },
    }),
    true,
  )!
  const sent: string[] = []
  const account: CheckAccount = {
    ...played,
    channel: 'cloud',
    send: async (request) => {
      if (paid(request)) sent.push(request.url)
      await hold(request)
      return played.send!(request)
    },
  }
  const found = await t.app.read(t.fixture.owner, (tx) => organizations.info(tx, org))
  assert.ok(t.fixture.owner.kind === 'session' && found)
  const owner = { ...t.fixture.owner, expectedAccess: found.accessRevision }
  const checks = domainCheckService(t.app, () => account)
  const before = await wallet(t)
  const offer = await checks.quote(owner, org, requests[kind])
  assert.ok(offer.state === 'offer')
  const { id, maximumCents, priceVersion } = offer.quote
  const { number } = await checks.buy(owner, org, { id, maximumCents, priceVersion })
  assert.ok(number)
  const entry = () => checks.entry(owner, org, { number, site: null })
  // The whole price stays reserved until the check has ended, whatever is stored by then.
  const held = { ...before, reserved: before.reserved + maximumCents }
  assert.deepEqual(await wallet(t), held)
  // A later service brings it to its end. Only what arrived is paid, once.
  const complete = async () => {
    const next = await t.worker()
    try {
      for (let turn = 0; turn < 12 && (await entry()).state === 'running'; turn++)
        await checkRunner(next, () => account, new AbortController().signal)()
    } finally {
      await next.close()
    }
    const { state, cost } = await entry()
    assert.equal(state, 'complete')
    assert.ok(cost && cost.spentCents > 0 && cost.spentCents <= maximumCents)
    assert.deepEqual(await wallet(t), {
      balance: before.balance - cost.spentCents,
      reserved: before.reserved,
    })
    // Both requests left exactly once.
    assert.equal(sent.length, 2)
    assert.equal(new Set(sent).size, 2)
  }
  return { account, sent, held, complete, state: async () => (await entry()).state }
}
type Wallet = { balance: number; reserved: number }
const wallet = async (t: TestSystem) =>
  (
    await t.admin.query<Wallet>('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
      t.fixture.org,
    ])
  ).rows[0]!
const calls = async (t: TestSystem) =>
  (await t.admin.query<{ state: string }>('SELECT state FROM jobs.check_call')).rows.map(
    (row) => row.state,
  )
// Records what is stored at the moment the service closes its database.
function watchClose(context: TestContext, t: TestSystem, db: Database) {
  const close = db.close.bind(db)
  const stored: { calls: string[]; wallet: Wallet }[] = []
  context.mock.method(db, 'close', async () => {
    stored.push({ calls: await calls(t), wallet: await wallet(t) })
    await close()
  })
  return stored
}

for (const kind of ['links', 'prompt'] as const) {
  // The links are asked one after the other, the systems all at once.
  const underway = kind === 'links' ? 1 : 2

  await test(`${kind}: what left is stored before the database closes, nothing new leaves`, async (context) => {
    await using t = await setup({ price: 1 })
    const db = await t.worker()
    const stored = watchClose(context, t, db)
    const shutdown = new AbortController()
    const closing = Promise.withResolvers<void>()
    let out = 0
    const { account, sent, held, complete } = await bought(t, kind, async (request) => {
      if (!paid(request)) return
      if (++out === underway) {
        shutdown.abort()
        closing.resolve(closeWorker(db, []))
      }
      // Hold every answer in real time. A service that does not wait closes here.
      await Promise.race([closing.promise, delay(200)])
    })
    await checkRunner(db, () => account, shutdown.signal)()
    await closing.promise
    assert.deepEqual(stored, [{ calls: Array(underway).fill('stored'), wallet: held }])
    assert.equal(sent.length, underway)

    // The next service goes on behind the stored answers and asks none of them again.
    await complete()
  })

  await test(`${kind}: a request that is still being checked never leaves nor delays the stop`, async () => {
    await using t = await setup({ price: 1 })
    const db = await t.worker()
    const shutdown = new AbortController()
    const checking = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    const { account, sent, held, state, complete } = await bought(t, kind, async (request) => {
      if (paid(request)) return
      checking.resolve()
      await answer.promise
    })
    try {
      const run = checkRunner(db, () => account, shutdown.signal)()
      await checking.promise
      shutdown.abort()
      await finishPurchases(db)
      // The account check answers only now, after the run has already ended.
      await run
      answer.resolve()
      await delay(50)
      assert.deepEqual(sent, [])
      assert.deepEqual(await calls(t), [])
      assert.equal(await state(), 'running')
      assert.deepEqual(await wallet(t), held)
    } finally {
      answer.resolve()
      await db.close()
    }
    await complete()
  })
}
