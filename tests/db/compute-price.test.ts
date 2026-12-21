// Crawls priced by our own computing (compute_price.sql): the start reserves the
// binding maximum, the end charges the checked pages rounded up once, a stopped
// run its delivered part, a run without a page nothing, and an installation
// without an active price (self hosting) nothing at all.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { cancelAudit, dashboard, getOperation, startAudit, startSiteCrawl } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { auditPerformance as labStore, work, type Database } from '@crawlfoundry/database'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import { samples } from '@crawlfoundry/worker/sample'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { setup, type TestSystem } from '../setup.ts'

// Synthetic pages only. The fetch adapter never opens a connection.
const domain = 'garten.auditfixture'
function site(size: number) {
  let count = 0
  let hook: (count: number) => void = () => {}
  const fetch: FetchPage = ({ path }) => {
    hook(++count)
    const n = path === '/' ? 0 : Number(path.split('/')[2])
    if (path !== '/' && !(n >= 1 && n <= size))
      return Promise.resolve({ ok: true, path, status: 404, html: '', redirects: 0 })
    const links = [1, 2, 3, 7]
      .map((step) => n + step)
      .filter((next) => next <= size)
      .map((next) => '<a href="/artikel/' + next + '">Artikel ' + next + ' lesen</a>')
      .join('')
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        '<html lang="de"><title>Gartenpflege Teil ' +
        n +
        '</title><h1>Gartenpflege ' +
        n +
        '</h1><main><p>' +
        'Rasen, Beete und Hecken brauchen im Jahr unterschiedliche Pflege. '.repeat(20) +
        '</p>' +
        links +
        '</main></html>',
    })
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
// A billed installation: version 1 active and 10 € on the organization's wallet.
async function billed(t: TestSystem) {
  await t.admin.query('UPDATE billing.compute_price SET active=(version=1)')
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [t.fixture.org])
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
    const { operationId } = await startSiteCrawl(t.app, t.fixture.editor, t.fixture.a, randomUUID(), {
      pageLimit: 30,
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
    // Without rendering the maximum is the page limit at the page price.
    assert.deepEqual(await charge(t, operationId), {
      priceVersion: 1,
      maximumCents: 5,
      chargedCents: null,
      pages: null,
      renderedPages: null,
      // Ten Lighthouse URLs at 2 cents per 100, reserved once measured.
      lighthouse: { maximumCents: 1, chargedCents: null, urls: null, reserved: false, skipped: false },
    })
    assert.deepEqual(await wallet(t), { balance: 1000, reserved: 5 })
    await processAudit(worker, samples(undefined, site(499).fetch), operationId)
    const job = await getOperation(t.app, editor, a, operationId)
    assert.equal(job.status, 'completed')
    // 500 pages (the homepage and 499 articles) cost 1 cent, the rest is released.
    assert.deepEqual(job.crawlCharge, {
      priceVersion: 1,
      maximumCents: 5,
      chargedCents: 1,
      pages: 500,
      renderedPages: 0,
      lighthouse: { maximumCents: 1, chargedCents: null, urls: null, reserved: false, skipped: false },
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
        { entry: 'release', amount: 4 },
        { entry: 'reserve', amount: 5 },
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
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), {
    mode: 'http',
    pageLimit: 25,
    priceVersion: 1,
  })
  assert.equal((await charge(t, operationId))?.priceVersion, 1)
})

await test('a crawl stopped after 1,200 pages charges 2 cents and a failed one nothing', async () => {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    // A list crawl checks exactly the pasted paths, one request each.
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), {
      pageLimit: 5000,
      crawl: 'list',
      urls: ['/', ...Array.from({ length: 2999 }, (_, i) => '/artikel/' + (i + 1))],
    })
    const pages = site(4000)
    let stopping: Promise<unknown> | undefined
    pages.on((count) => {
      if (count === 1200) stopping = cancelAudit(t.app, editor, a, operationId, { confirmed: true })
    })
    await processAudit(worker, samples(undefined, pages.fetch), operationId)
    await stopping
    const stopped = await getOperation(t.app, editor, a, operationId)
    assert.equal(stopped.status, 'cancelled')
    assert.equal(stopped.crawlCharge?.chargedCents, 2)
    const counted = stopped.crawlCharge?.pages ?? 0
    assert.ok(counted > 1000 && counted <= 1250, String(counted))
    assert.deepEqual(await wallet(t), { balance: 998, reserved: 0 })

    // A website that never answers delivers no page and costs nothing.
    const failed = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 })
    const down: FetchPage = ({ path }) => Promise.resolve({ ok: false, path, reason: 'unreachable' })
    await processAudit(worker, samples(undefined, down), failed.operationId)
    const job = await getOperation(t.app, editor, a, failed.operationId)
    assert.notEqual(job.status, 'completed')
    assert.equal(job.chargedCents, 0)
    assert.equal(job.retryCents, 1)
    assert.deepEqual(job.crawlCharge, {
      priceVersion: 1,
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

await test('the Lighthouse share is reserved when measured and charges the measured URLs', async () => {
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
      await processAudit(worker, samples(undefined, site(120).fetch), operationId)
      const effect = (
        await t.admin.query<{ effect: string }>(
          'SELECT effect_id::text AS effect FROM jobs.intent WHERE operation_id=$1',
          [operationId],
        )
      ).rows[0]?.effect
      assert.ok(effect)
      const counts = (path: string): [string, ...number[]] => [path, ...Array<number>(11).fill(0)]
      const stored = await labStore.store(worker, operationId, effect, {
        lab: true,
        pages: [counts('/'), counts('/artikel/1'), counts('/artikel/2'), counts('/artikel/3')],
      })
      assert.equal(stored?.stored, true)
      return { id: operationId, effect }
    }
    const first = await crawl()
    // The crawl of 121 pages charged 1 cent. The Lighthouse share of 2 cents is held.
    assert.deepEqual((await charge(t, first.id))?.lighthouse, {
      maximumCents: 2,
      chargedCents: null,
      urls: null,
      reserved: true,
    })
    assert.deepEqual(await wallet(t), { balance: 999, reserved: 2 })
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
    // Two measured URLs cost 1 cent (2 x 2 / 100, rounded up once). The failed one is free.
    assert.deepEqual((await charge(t, first.id))?.lighthouse, {
      maximumCents: 2,
      chargedCents: 1,
      urls: 2,
      reserved: true,
    })
    assert.deepEqual(await wallet(t), { balance: 998, reserved: 0 })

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
    // Three crawls of 1 cent and one measurement of 1 cent, nothing held.
    assert.deepEqual(await wallet(t), { balance: 996, reserved: 0 })
  } finally {
    await worker.close()
  }
})

// One priced crawl whose Lighthouse share is stored with an empty wallet.
async function unfunded(lab: boolean) {
  await using t = await setup()
  const { a, editor } = t.fixture
  const worker = await t.worker()
  try {
    await crawlable(t, worker)
    await billed(t)
    const { operationId } = await startSiteCrawl(t.app, editor, a, randomUUID(), { pageLimit: 500 })
    await processAudit(worker, samples(undefined, site(120).fetch), operationId)
    const effect = (
      await t.admin.query<{ effect: string }>(
        'SELECT effect_id::text AS effect FROM jobs.intent WHERE operation_id=$1',
        [operationId],
      )
    ).rows[0]?.effect
    assert.ok(effect)
    // Finished, the measurement not yet queued: nothing is reserved and nothing skipped.
    const pending = { maximumCents: 1, chargedCents: null, urls: null, reserved: false }
    assert.deepEqual((await charge(t, operationId))?.lighthouse, { ...pending, skipped: false })
    await t.admin.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [t.fixture.org])
    const counts = (path: string): [string, ...number[]] => [path, ...Array<number>(11).fill(0)]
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
