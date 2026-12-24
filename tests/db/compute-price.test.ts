// Crawls priced by our own computing (compute_price.sql): the start reserves the
// binding maximum, the end charges the checked pages rounded up once, a stopped
// run its delivered part, a run without a page nothing, and an installation
// without an active price (self hosting) nothing at all.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import * as audit from '@crawlfoundry/contracts/audit'
import { cancelAudit, dashboard, getOperation, startAudit, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { auditPerformance as labStore, work, type Database } from '@crawlfoundry/database'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import { samples } from '@crawlfoundry/worker/sample'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { setup, type TestSystem } from '../setup.ts'
import { articlePage } from './article-page.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
function site(size: number) {
  let count = 0
  let hook: (count: number) => void = () => {}
  const fetch: FetchPage = ({ path }) => {
    hook(++count)
    return articlePage(path, size, 'plain')
  }
  return {
    fetch,
    on: (next: (count: number) => void) => {
      hook = next
    },
  }
}
const cents = async (t: TestSystem, pages: number, rendered: number, cap: number | null = null) =>
  (
    await t.admin.query<{ value: number }>('SELECT billing.compute_cents(1,$1,$2,$3) AS value', [
      pages,
      rendered,
      cap,
    ])
  ).rows[0]?.value
// A billed installation: version 1 active and a synthetic opening balance.
async function billed(t: TestSystem, balance = 1000) {
  await t.admin.query('UPDATE billing.compute_price SET active=(version=1)')
  await t.admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
    t.fixture.org,
    balance,
  ])
}
async function crawlable(t: TestSystem, worker: Database) {
  await t.admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [
    t.fixture.a,
    domain,
  ])
  await work.markSiteCrawl(worker, true)
}
const wallet = async (t: TestSystem) =>
  (
    await t.admin.query<{ balance: number; reserved: number }>(
      'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
      [t.fixture.org],
    )
  ).rows[0]
const overview = async (t: TestSystem) => {
  const view = (await dashboard(t.app, t.fixture.editor)).sites.find(
    (x) => x.workspaceId === t.fixture.a,
  )
  assert.ok(view)
  return view
}

const counts = (path: string): [string, ...number[]] => [path, ...Array<number>(11).fill(0)]
async function effectOf(t: TestSystem, id: string) {
  const row = await t.admin.query<{ effect: string }>(
    'SELECT effect_id::text AS effect FROM jobs.intent WHERE operation_id=$1',
    [id],
  )
  assert.ok(row.rows[0]?.effect)
  return row.rows[0].effect
}

const charge = async (t: TestSystem, id: string) =>
  (await getOperation(t.app, t.fixture.editor, t.fixture.a, id as never)).crawlCharge

await test('the price list sums before rounding, rounds up once and keeps the cap', async () => {
  await using t = await setup()
  assert.equal(await cents(t, 500, 0), 1)
  assert.equal(await cents(t, 500, 500), 3)
  assert.equal(await cents(t, 1200, 0), 2)
  assert.equal(await cents(t, 1, 0), 1)
  assert.equal(await cents(t, 0, 0), 0)
  assert.equal(await cents(t, 5000, 5000, 10), 10)
  // A version never changes. A new price is a new version.
  await assert.rejects(t.admin.query('UPDATE billing.compute_price SET pages_per_1000=2'), {
    code: '55000',
  })
  await assert.rejects(t.admin.query('DELETE FROM billing.compute_price'), { code: '55000' })
  await t.admin.query('INSERT INTO billing.compute_price VALUES (2,2,6,2,false,1)')
  await t.admin.query('UPDATE billing.compute_price SET active=(version=2)')
  await assert.rejects(t.admin.query('UPDATE billing.compute_price SET active=true'), { code: '23505' })
})

await test('self hosting without an active price crawls for free', async () => {
  await using t = await setup()
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    const view = await overview(t)
    assert.equal(view.crawlCentsPer1000Pages, null)
    assert.equal(view.crawlPriceVersion, null)
    assert.equal(audit.crawlOffer(view, 30), null)
    await assert.rejects(
      startSiteCrawl(t.app, t.fixture.editor, t.fixture.a, randomUUID(), {
        pageLimit: 30,
        priceVersion: 1,
        maximumCents: 1,
        lighthouseUrls: 10,
      }),
      { code: 'conflict' },
    )
    const { operationId } = await startSiteCrawl(t.app, t.fixture.editor, t.fixture.a, randomUUID(), {
      pageLimit: 30,
      priceVersion: null,
    })
    await processAudit(worker, samples(undefined, site(40).fetch), operationId)
    const job = await getOperation(t.app, t.fixture.editor, t.fixture.a, operationId)
    assert.equal(job.status, 'completed')
    assert.equal(job.chargedCents, 0)
    assert.equal(job.crawlCharge, null)
    assert.deepEqual(await wallet(t), { balance: 0, reserved: 0 })
  } finally {
    await worker.close()
  }
})

await test('a carried crawl settles before the monthly worker tick and frees only the unused amount', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, editor, org } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  await crawlable(t, worker)
  await billed(t)
  const run = () => startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 5000, priceVersion: 1 })
  const { operationId } = await run()
  const budget = (
    await t.admin.query<{ id: string }>(
      `UPDATE billing.budget SET maximum=5 WHERE kind='organization' AND subject=$1
       AND unit='cents' AND period='monthly' RETURNING id`,
      [org],
    )
  ).rows[0]!.id
  await t.admin.query(`UPDATE billing.counter SET consumed=3 WHERE budget=$1 AND "window"='monthly'`, [
    budget,
  ])
  await t.admin.query(
    `UPDATE billing.period_state SET zone='Europe/Berlin',
       started_at=billing.month_start($2,'Europe/Berlin') WHERE budget=$1`,
    [budget, Date.now() - 70 * 86400000],
  )
  await processAudit(worker, samples(undefined, site(0).fetch), operationId)
  assert.deepEqual(await wallet(t), { balance: 999, reserved: 0 })
  const amounts = await t.admin.query(
    `SELECT c.reserved,c.consumed,p.consumed::int AS previous
     FROM billing.counter c JOIN billing.period_close p USING(budget)
     WHERE c.budget=$1 AND c."window"='monthly'`,
    [budget],
  )
  assert.deepEqual(amounts.rows, [{ reserved: 0, consumed: 1, previous: 3 }])
  await assert.rejects(run(), { code: 'limit_reached' })
})

await test('a priced crawl reserves its maximum and charges the checked pages', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    const view = await overview(t)
    assert.deepEqual(
      [
        view.crawlCentsPer1000Pages,
        view.renderedCentsPer1000Pages,
        view.lighthouseCentsPer100Urls,
        view.crawlPriceVersion,
      ],
      [1, 5, 2, 1],
    )
    // A start with another price version than the current one is refused.
    await assert.rejects(
      startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500, priceVersion: 2 }),
      { code: 'conflict' },
    )
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), {
      pageLimit: 5000,
      priceVersion: 1,
    })
    // The binding maximum includes ten URLs at two cents per hundred.
    assert.deepEqual(await charge(t, operationId), {
      priceVersion: 1,
      combined: true,
      maximumCents: 6,
      chargedCents: null,
      pages: null,
      renderedPages: null,
      // The sample upper bound is included in the reservation.
      lighthouse: { maximumCents: 1, chargedCents: null, urls: null, reserved: true, skipped: false },
    })
    assert.deepEqual(await wallet(t), { balance: 1000, reserved: 6 })
    await processAudit(worker, samples(undefined, site(49).fetch), operationId)
    const job = await getOperation(t.app, editor, a, operationId)
    assert.equal(job.status, 'completed')
    // 50 pages (the homepage and 49 articles) cost 1 cent, the rest is released.
    assert.deepEqual(job.crawlCharge, {
      priceVersion: 1,
      combined: true,
      maximumCents: 6,
      chargedCents: 1,
      pages: 50,
      renderedPages: 0,
      lighthouse: { maximumCents: 1, chargedCents: null, urls: null, reserved: true },
    })
    assert.equal(job.chargedCents, 1)
    assert.deepEqual(await wallet(t), { balance: 999, reserved: 0 })
    assert.deepEqual(
      (
        await t.admin.query(
          'SELECT entry,amount FROM billing.journal WHERE operation_id=$1 ORDER BY entry',
          [operationId],
        )
      ).rows,
      [
        { entry: 'capture', amount: 1 },
        { entry: 'release', amount: 5 },
        { entry: 'reserve', amount: 6 },
      ],
    )
  } finally {
    await worker.close()
  }
})

await test('the audit start of the page refuses another crawl price version', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await authorizedHttps(t, t.admin, worker)
  } finally {
    await worker.close()
  }
  await billed(t)
  await assert.rejects(
    startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25, priceVersion: 2 }),
    { code: 'conflict' },
  )
  const view = await overview(t)
  const offer = audit.crawlOffer(view, 25)
  assert.deepEqual(offer, { priceVersion: 1, maximumCents: 1, lighthouseUrls: 10 })
  for (const stale of [
    { priceVersion: null },
    { maximumCents: 1 },
    { lighthouseUrls: 10 },
    { ...offer, maximumCents: 2 },
    { ...offer, lighthouseUrls: 9 },
  ])
    await assert.rejects(
      startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25, ...stale }),
      { code: 'conflict' },
    )
  assert.deepEqual(await wallet(t), { balance: 1000, reserved: 0 })
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
    mode: 'http',
    pageLimit: 25,
    ...offer,
  })
  assert.equal((await charge(t, operationId))?.priceVersion, 1)
})

await test('a crawl stopped after 120 pages at 1 cent per 100 charges 2 cents and a failed one nothing', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    // Ten times the usual price passes the first cent after 100 instead of 1,000 pages.
    await t.admin.query(
      'UPDATE billing.compute_price SET active=false; INSERT INTO billing.compute_price VALUES (2,10,50,2,true,1)',
    )
    // A list crawl checks exactly the pasted paths, one request each.
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), {
      pageLimit: 500,
      crawl: 'list',
      urls: ['/', ...Array.from({ length: 299 }, (_, i) => '/artikel/' + (i + 1))],
    })
    const pages = site(400)
    let stopping: Promise<unknown> | undefined
    pages.on((count) => {
      if (count === 120) stopping = cancelAudit(t.app, editor, a, operationId, { confirmed: true })
    })
    await processAudit(worker, samples(undefined, pages.fetch), operationId)
    await stopping
    const stopped = await getOperation(t.app, editor, a, operationId)
    assert.equal(stopped.status, 'cancelled')
    assert.equal(stopped.crawlCharge?.chargedCents, 2)
    const counted = stopped.crawlCharge?.pages ?? 0
    assert.ok(counted > 100 && counted <= 170, String(counted))
    assert.deepEqual(await wallet(t), { balance: 998, reserved: 0 })

    // A website that never answers delivers no page and costs nothing.
    await t.admin.query(
      'UPDATE billing.compute_price SET active=false; UPDATE billing.compute_price SET active=true WHERE version=1',
    )
    const failed = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 })
    const down: FetchPage = ({ path }) => Promise.resolve({ ok: false, path, reason: 'unreachable' })
    await processAudit(worker, samples(undefined, down), failed.operationId)
    const job = await getOperation(t.app, editor, a, failed.operationId)
    assert.notEqual(job.status, 'completed')
    assert.equal(job.chargedCents, 0)
    assert.equal(job.retryCents, 1)
    assert.deepEqual(job.crawlCharge, {
      priceVersion: 1,
      combined: true,
      maximumCents: 1,
      chargedCents: 0,
      pages: 0,
      renderedPages: 0,
      lighthouse: { maximumCents: 1, chargedCents: null, urls: null, reserved: false, skipped: false },
    })
    assert.deepEqual(await wallet(t), { balance: 998, reserved: 0 })
  } finally {
    await worker.close()
  }
})

const measured = (measuredAt: number): LabMeasurement => ({
  state: 'measured',
  measuredAt,
  score: 91,
  ttfb: 100,
  fcp: 900,
  lcp: 1500,
  cls: 0,
  tbt: 10,
  tti: 2000,
  domContentLoaded: 800,
  load: 1600,
  mainThread: { total: 300, script: 100, layout: 50, style: 20 },
  longTasks: 0,
  domElements: 120,
  requests: 4,
  blocked: 0,
  transfer: {
    total: 10,
    document: 10,
    script: 0,
    stylesheet: 0,
    image: 0,
    font: 0,
    media: 0,
    fetch: 0,
    other: 0,
  },
  document: { status: 200, transfer: 10, html: 10, encoding: null, cacheControl: null, protocol: null },
  lcpElement: null,
  lcpPhases: null,
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})

await test('the shared maximum rounds 61 pages and two new Lighthouse URLs only once', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    // A sample of up to 100 URLs costs at most 2 cents.
    await t.admin.query(
      'INSERT INTO app.audit_lab_setting(workspace_id,pages,changed_at) VALUES($1,100,1)',
      [a],
    )
    const crawl = async () => {
      const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 })
      await processAudit(worker, samples(undefined, site(60).fetch), operationId)
      const effect = await effectOf(t, operationId)
      const stored = await labStore.store(worker, operationId, effect, {
        lab: true,
        pages: [counts('/'), counts('/artikel/1'), counts('/artikel/2'), counts('/artikel/3')],
      })
      assert.equal(stored?.stored, true)
      return { id: operationId, effect }
    }
    const first = await crawl()
    // While the sample can still add a cent, the original three cents stay held.
    assert.deepEqual((await charge(t, first.id))?.lighthouse, {
      maximumCents: 2,
      chargedCents: null,
      urls: null,
      reserved: true,
    })
    assert.deepEqual(await wallet(t), { balance: 1000, reserved: 3 })
    const now = Date.now()
    assert.deepEqual(
      await labStore.startLab(worker, first.id, first.effect, ['/', '/artikel/1', '/artikel/2']),
      [],
    )
    assert.equal(await labStore.storeLabPage(worker, first.id, first.effect, '/', measured(now)), true)
    assert.equal(
      await labStore.storeLabPage(worker, first.id, first.effect, '/artikel/1', measured(now)),
      true,
    )
    assert.equal(
      await labStore.storeLabPage(worker, first.id, first.effect, '/artikel/2', {
        state: 'failed',
        reason: 'timeout',
      } as never),
      true,
    )
    assert.equal(
      await labStore.storeLab(worker, first.id, first.effect, {
        state: 'partial',
        browser: null,
        pages: [],
      }),
      true,
    )
    // 61/1,000 + 2 × 2/100 = 0.101 cents. The failed URL is free.
    assert.deepEqual(await wallet(t), { balance: 999, reserved: 0 })
    assert.deepEqual((await charge(t, first.id))?.lighthouse, {
      maximumCents: 2,
      chargedCents: 0,
      urls: 2,
      reserved: true,
    })
    assert.equal(
      await labStore.storeLab(worker, first.id, first.effect, {
        state: 'measured',
        browser: null,
        pages: [],
      }),
      false,
    )

    // A queued measurement superseded by a newer run is released without a charge.
    const second = await crawl()
    const third = await crawl()
    assert.deepEqual((await charge(t, second.id))?.lighthouse, {
      maximumCents: 2,
      chargedCents: 0,
      urls: 0,
      reserved: true,
    })
    // The newest run reuses the fresh results of the first: reused URLs are free.
    assert.deepEqual(
      (await labStore.startLab(worker, third.id, third.effect, ['/', '/artikel/1']))?.sort(),
      ['/', '/artikel/1'],
    )
    assert.equal(
      await labStore.storeLab(worker, third.id, third.effect, {
        state: 'measured',
        browser: null,
        pages: [],
      }),
      true,
    )
    assert.deepEqual((await charge(t, third.id))?.lighthouse?.chargedCents, 0)
    // Three crawls of 1 cent including the sample, nothing held.
    assert.deepEqual(await wallet(t), { balance: 997, reserved: 0 })
  } finally {
    await worker.close()
  }
})

// A queued legacy contract with a separate lab maximum, before 0082.
async function unfunded(lab: boolean) {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 })
    // For 500 plain pages the old and new page reservations both amount to
    // one cent. The migrated row has no bound sample size.
    await t.admin.query('UPDATE jobs.operation SET compute_lab_urls=null WHERE id=$1', [operationId])
    await processAudit(worker, samples(undefined, site(20).fetch), operationId)
    const effect = await effectOf(t, operationId)
    // Finished, the measurement not yet queued: nothing is reserved and nothing skipped.
    const pending = { maximumCents: 1, chargedCents: null, urls: null, reserved: false }
    assert.deepEqual((await charge(t, operationId))?.lighthouse, { ...pending, skipped: false })
    await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [t.fixture.org])
    assert.equal(
      (await labStore.store(worker, operationId, effect, { lab, pages: [counts('/')] }))?.stored,
      true,
    )
    return { lighthouse: (await charge(t, operationId))?.lighthouse, pending }
  } finally {
    await worker.close()
  }
}

await test('a Lighthouse share the balance cannot hold is skipped, never while it is pending', async () => {
  const { lighthouse, pending } = await unfunded(true)
  assert.deepEqual(lighthouse, { ...pending, skipped: true })
})

await test('an installation that measures nothing never skips a Lighthouse share', async () => {
  const { lighthouse, pending } = await unfunded(false)
  assert.deepEqual(lighthouse, { ...pending, skipped: false })
})

await test('one cent covers the whole authorized sample even with no balance left', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { a, editor } = t.fixture
  await crawlable(t, worker)
  await billed(t, 1)
  const view = await overview(t)
  const offer = audit.crawlOffer(view, 500)
  assert.deepEqual(offer, { priceVersion: 1, maximumCents: 1, lighthouseUrls: 10 })
  assert.deepEqual(audit.crawlOffer(view, 3), { ...offer, lighthouseUrls: 3 })
  assert.equal(audit.crawlOffer({ ...view, lighthousePageLimit: undefined }, 500), undefined)
  assert.equal(audit.crawlOffer({ ...view, crawlRendering: true }, 500)?.maximumCents, 3)
  assert.equal(audit.crawlOffer({ ...view, crawlRendering: true }, 500, 'off')?.maximumCents, 1)
  await assert.rejects(
    startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 1000, priceVersion: 1 }),
    { code: 'limit_reached' },
  )
  const key = randomUUID()
  // Pre-401 clients accept the current sample. The new reservation still includes it.
  const run = () => startSiteCrawl(t.app, editor, a, key, { pageLimit: 500 })
  const { operationId: id } = await run()
  assert.deepEqual(await wallet(t), { balance: 1, reserved: 1 })
  await processAudit(worker, samples(undefined, site(20).fetch), id)
  assert.deepEqual(await wallet(t), { balance: 0, reserved: 0 })
  const effect = await effectOf(t, id)
  const doc = { lab: true, pages: [counts('/')] }
  assert.equal(await labStore.store(worker, id, randomUUID(), doc), undefined)
  assert.deepEqual(await labStore.store(worker, id, effect, doc), { stored: true, pages: 10 })
  assert.deepEqual(await labStore.startLab(worker, id, effect, ['/']), [])
  assert.equal(
    await labStore.storeLab(worker, id, effect, {
      state: 'measured',
      browser: null,
      pages: [['/', measured(Date.now())]],
    }),
    true,
  )
  assert.deepEqual((await charge(t, id))?.lighthouse, {
    maximumCents: 1,
    chargedCents: 0,
    urls: 1,
    reserved: true,
  })
  assert.equal((await run()).operationId, id)
  assert.deepEqual(await wallet(t), { balance: 0, reserved: 0 })
})

await test('one authorization covers a partial crawl and late sample across a month boundary', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { a, editor, org } = t.fixture
  await crawlable(t, worker)
  await billed(t, 3)
  await t.admin.query(
    'UPDATE billing.compute_price SET active=false; INSERT INTO billing.compute_price VALUES (2,100,500,2,true,1)',
  )
  const offer = audit.crawlOffer(await overview(t), 20)
  assert.deepEqual(offer, { priceVersion: 2, maximumCents: 3, lighthouseUrls: 10 })
  const budget = (
    await t.admin.query<{ id: string }>(
      `UPDATE billing.budget SET maximum=2
    WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly' RETURNING id`,
      [org],
    )
  ).rows[0]!.id
  const run = (key: string, seen: audit.SiteCrawl) => startSiteCrawl(t.app, editor, a, key, seen)
  const body = { pageLimit: 20, ...offer }
  // A price-only legacy request must not pass a budget just covering the pages.
  await assert.rejects(run(randomUUID(), { pageLimit: 20, priceVersion: 2 }), { code: 'limit_reached' })
  await t.admin.query('UPDATE billing.budget SET maximum=3 WHERE id=$1', [budget])
  for (const stale of [
    { priceVersion: null },
    { maximumCents: 3, priceVersion: 2 },
    { lighthouseUrls: 10, maximumCents: 3 },
    { ...body, maximumCents: 2 },
    { ...body, lighthouseUrls: 9 },
  ])
    await assert.rejects(run(randomUUID(), { pageLimit: 20, ...stale }), { code: 'conflict' })
  assert.deepEqual(await wallet(t), { balance: 3, reserved: 0 })
  const key = randomUUID()
  const { operationId: id } = await run(key, body)
  assert.deepEqual(await wallet(t), { balance: 3, reserved: 3 })
  await t.admin.query(
    'INSERT INTO app.audit_lab_setting(workspace_id,pages,changed_at) VALUES($1,100,1)',
    [a],
  )
  await t.admin.query(
    'UPDATE billing.compute_price SET active=false; UPDATE billing.compute_price SET active=true WHERE version=1',
  )
  assert.equal((await run(key, body)).operationId, id)
  await assert.rejects(run(key, { ...body, lighthouseUrls: 11 }), { code: 'conflict' })
  await processAudit(worker, samples(undefined, site(9).fetch), id)
  const job = await getOperation(t.app, editor, a, id)
  assert.equal(job.chargedCents, null)
  assert.equal(job.crawlCharge?.chargedCents, 1)
  assert.equal(job.crawlCharge?.pages, 10)
  const effect = await effectOf(t, id)
  assert.deepEqual(await labStore.store(worker, id, effect, { lab: true, pages: [counts('/')] }), {
    stored: true,
    pages: 10,
  })
  assert.deepEqual(await labStore.startLab(worker, id, effect, ['/']), [])
  assert.equal(await labStore.storeLabPage(worker, id, effect, '/', measured(Date.now())), true)
  assert.deepEqual(await wallet(t), { balance: 3, reserved: 3 })
  const state = async () =>
    (
      await t.admin.query<{ reserved: number; consumed: number }>(
        `SELECT reserved,consumed FROM billing.counter WHERE budget=$1 AND "window"='monthly'`,
        [budget],
      )
    ).rows[0]
  assert.deepEqual(await state(), { reserved: 3, consumed: 0 })
  assert.equal(
    (
      await t.admin.query(
        `SELECT FROM billing.hold h JOIN billing.budget b ON b.id=h.budget
 WHERE h.operation_id=$1 AND b.unit<>'cents' AND NOT h.settled`,
        [id],
      )
    ).rowCount,
    0,
  )
  await t.admin.query(
    `UPDATE billing.period_state SET zone='Europe/Berlin',
 started_at=billing.month_start($2,'Europe/Berlin') WHERE budget=$1`,
    [budget, Date.now() - 70 * 86400000],
  )
  const finish = () =>
    labStore.storeLab(worker, id, effect, { state: 'partial', browser: null, pages: [] })
  assert.deepEqual((await Promise.all([finish(), finish()])).sort(), [false, true])
  await labStore.expireLabs(worker)
  assert.deepEqual(await state(), { reserved: 0, consumed: 2 })
  assert.deepEqual(
    (await t.admin.query('SELECT consumed::int FROM billing.period_close WHERE budget=$1', [budget]))
      .rows,
    [{ consumed: 0 }],
  )
  assert.deepEqual(await wallet(t), { balance: 1, reserved: 0 })
  assert.equal((await getOperation(t.app, editor, a, id)).chargedCents, 2)
  assert.equal((await charge(t, id))?.lighthouse?.chargedCents, 1)
  assert.deepEqual(
    (
      await t.admin.query(
        `SELECT kind,cents FROM billing.ledger_event
 WHERE organization_id=$1 AND source='audit' ORDER BY kind`,
        [org],
      )
    ).rows,
    [
      { kind: 'capture', cents: 2 },
      { kind: 'reserve', cents: 3 },
      { kind: 'return', cents: 1 },
    ],
  )
})

await test('a disabled or lost sample releases only its unused part and cannot reopen', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { a, editor } = t.fixture
  await crawlable(t, worker)
  await billed(t)
  await t.admin.query(
    'INSERT INTO app.audit_lab_setting(workspace_id,pages,changed_at) VALUES($1,100,1)',
    [a],
  )
  const publish = async (size: number) => {
    const { operationId: id } = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 100 })
    await processAudit(worker, samples(undefined, site(size).fetch), id)
    return { id, effect: await effectOf(t, id) }
  }
  const missing = await publish(5)
  assert.deepEqual(await wallet(t), { balance: 999, reserved: 0 })
  // Six delivered pages cannot reach a second cent with this sample.
  // Use a larger bounded report for the remaining paid handoffs.
  const lost = await publish(50)
  assert.deepEqual(await wallet(t), { balance: 999, reserved: 3 })
  await t.admin.query(
    'UPDATE billing.lab_charge SET created_at=created_at-21600001 WHERE settled_at IS NULL',
  )
  await labStore.expireLabs(worker)
  await labStore.expireLabs(worker)
  assert.deepEqual(await wallet(t), { balance: 998, reserved: 0 })
  const doc = { lab: true, pages: [counts('/')] }
  for (const { id, effect } of [missing, lost]) {
    assert.equal((await labStore.store(worker, id, effect, doc))?.stored, true)
    assert.equal(await labStore.startLab(worker, id, effect, ['/']), null)
    assert.equal((await charge(t, id))?.lighthouse?.chargedCents, 0)
  }
  const disabled = await publish(50)
  assert.equal(
    (await labStore.store(worker, disabled.id, disabled.effect, { ...doc, lab: false }))?.stored,
    true,
  )
  assert.equal(await labStore.startLab(worker, disabled.id, disabled.effect, ['/']), null)
  assert.deepEqual(await wallet(t), { balance: 997, reserved: 0 })
  const running = await publish(50)
  assert.equal((await labStore.store(worker, running.id, running.effect, doc))?.stored, true)
  assert.deepEqual(await labStore.startLab(worker, running.id, running.effect, ['/']), [])
  await labStore.storeLabPage(worker, running.id, running.effect, '/', measured(Date.now()))
  await t.admin.query(
    `UPDATE data.audit_performance SET lab_beat=lab_beat-600001 WHERE lab_state='running'`,
  )
  await labStore.expireLabs(worker)
  assert.equal(
    await labStore.storeLab(worker, running.id, running.effect, {
      state: 'measured',
      browser: null,
      pages: [],
    }),
    false,
  )
  assert.deepEqual((await charge(t, running.id))?.lighthouse, {
    maximumCents: 2,
    chargedCents: 0,
    urls: 1,
    reserved: true,
  })
  assert.deepEqual(await wallet(t), { balance: 996, reserved: 0 })
})
