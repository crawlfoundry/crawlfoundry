// A finished measurement shows on the open page without a reload, and nothing is called complete
// before its result or its reason can be seen.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { AreaRunReport, AreaScheduleResult } from '@crawlfoundry/contracts/documents'
import { areaFixture } from '../area-fixture.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { open, shot } from './ranking-fixture.ts'

// What the worker does with every stored result.
async function announce(admin: Client, site: string) {
  await admin.query('UPDATE app.workspace SET revision=revision+1 WHERE id=$1', [site])
  await admin.query("SELECT pg_notify('cf_changes','')")
}
async function database(connectionString: string, resources: AsyncDisposableStack) {
  const admin = new Client({ connectionString })
  await admin.connect()
  resources.defer(() => admin.end())
  return admin
}

await test('rankings show new positions as soon as they are stored', async () => {
  const session = await open()
  const { p: opened, ranks, base, main } = session
  await using p = opened
  await using resources = new AsyncDisposableStack()
  const { page, site } = p
  const admin = await database(site.urls.migrate, resources)
  await page.goto(base)
  const areas = main.getByRole('navigation', { name: 'Bereiche der Rankings' })
  await areas.getByRole('button', { name: 'Keywords' }).click()
  await main.getByText(/ von 1\.240$/).waitFor()
  await page.evaluate(() => (document.documentElement.dataset.kept = 'yes'))
  const count = (path: string) => ranks.fake.requests.filter((r) => r.path === path).length
  const before = count('keywords')
  ranks.fake.total = 1357
  await announce(admin, site.fixture.a)
  await main.getByText(/ von 1\.357$/).waitFor()
  assert.ok(count('keywords') > before)
  // The chosen keyword stays open even when its new position puts it on another page.
  const first = session.table.locator('button.rk-phrase').first()
  const phrase = await first.locator('bdi').innerText()
  const row = ranks.rows('desktop').find((item) => item.phrase === phrase)
  assert.ok(row)
  await first.click()
  const position = p.dialog.locator('.rk-big > b')
  await position.filter({ hasText: /^1$/ }).waitFor()
  row.position = 98
  await announce(admin, site.fixture.a)
  await position.filter({ hasText: /^98$/ }).waitFor()
  await p.dialog.getByRole('heading', { name: phrase, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await p.dialog.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.documentElement.dataset.kept), 'yes')
  p.clean()
})

await test('a local measurement is complete only with its result on the map', async () => {
  await using p = await product({}, undefined, undefined, { open: false })
  await using resources = new AsyncDisposableStack()
  const { page, site } = p
  const admin = await database(site.urls.migrate, resources)
  const owner = await featureClient(site, 'owner')
  const measured = areaFixture(Date.now() - 60_000)
  const body = {
    ...{ ...measured, phrase: 'harley umbau' },
    market: { ...measured.market, location: 'Mettmann' },
  }
  const { item } = AreaScheduleResult.parse(
    await ok(
      await owner.call('documents/change-area-schedule', {
        centerConfirmed: true,
        ...{ action: 'save', cadence: 'weekly', maximumRuns: 1, firstAt: null },
        ...{ capPerRunCents: null, capTotalCents: null },
        config: {
          ...{ location: 'Mettmann', market: 'DE', language: 'de', engine: 'google' },
          ...{ center: body.center, radiusM: 1000, grid: '3x3', depth: 10 },
          ...{ keywords: ['harley umbau'], devices: ['mobile'] },
        },
      }),
    ),
  )
  assert.ok(item)
  // The only date is used up as soon as its run starts.
  await admin.query("UPDATE jobs.area_schedule SET state='complete',admitted=1 WHERE id=$1", [item.id])
  await admin.query(
    `INSERT INTO jobs.area_run(schedule_id,workspace_id,organization_id,customer_id,epoch,approval_hash,
       slot_at,accepted_at,maximum_cents,state,next_check,surface)
     SELECT id,workspace_id,organization_id,customer_id,epoch,$2,$3::bigint,$3::bigint,50,'running',$3::bigint,'organic'
     FROM jobs.area_schedule WHERE id=$1`,
    [item.id, 'a'.repeat(64), Date.now() - 60_000],
  )
  await page.goto(site.origin + '/#/gebiet?site=' + site.fixture.a)
  const run = page.locator('.lr-run')
  await run.getByText('Messung läuft').waitFor()
  await run.getByText('0 von 9 Punkten').waitFor()
  const row = page.locator('.lr-keywords tbody tr').filter({ hasText: 'harley umbau' })
  // Nine points without an answer are no result.
  assert.equal(await row.locator('.lr-mini .wait').count(), 9)
  assert.equal(await page.getByText('Messung fertig.').count(), 0)
  await shot(page, 'local-running')

  const finish = (state: string, documents: string[] = []) =>
    admin.query(
      `UPDATE jobs.area_run SET state=$2,documents=$3::uuid[],cost_cents=0,settled_at=$4::bigint WHERE schedule_id=$1`,
      [item.id, state, documents, Date.now()],
    )
  await finish('failed')
  await announce(admin, site.fixture.a)
  await page.getByRole('alert').getByText('Kein Ergebnis').waitFor()
  assert.equal(await run.count(), 0)
  assert.equal(await page.getByText('Messung fertig.').count(), 0)

  // The next one runs through and says so, although nobody started it here.
  await admin.query(
    `UPDATE jobs.area_run SET state='running',accepted_at=$2::bigint,cost_cents=NULL,settled_at=NULL WHERE schedule_id=$1`,
    [item.id, Date.now()],
  )
  await announce(admin, site.fixture.a)
  await run.getByText('Messung läuft').waitFor()
  await page.getByRole('alert').waitFor({ state: 'detached' })
  const id = randomUUID()
  const title = 'Mettmann'
  // The final report arrives while the grid still shows the run in progress.
  const release = Promise.withResolvers<void>()
  const grid = '**/documents/area-now'
  await page.route(grid, async (route) => {
    await release.promise
    await route.fallback()
  })
  try {
    await ok(await owner.call('documents/save', { id, version: null, maximumCents: 0, title, body }))
    const report = page.waitForResponse(
      async (response) =>
        response.url().endsWith('/businesses/runs/' + item.id) &&
        response.ok() &&
        AreaRunReport.parse(await response.json()).state === 'ready',
    )
    await finish('ready', [id])
    await announce(admin, site.fixture.a)
    await report
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    await run.getByText('Messung läuft').waitFor()
    assert.equal(await page.getByText(/^Messung fertig\./).count(), 0)
  } finally {
    release.resolve()
    await page.unroute(grid)
  }
  await row.getByText('6/8').waitFor()
  await page.getByText(/^Messung fertig\./).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  p.clean()
})
