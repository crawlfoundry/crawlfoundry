import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Locator } from 'playwright'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { accessibility } from './checks.ts'

const html = (title: string, body: string) =>
  `<html lang="de"><head><title>${title}</title><meta name="description" content="${title} im Gartenratgeber"></head>` +
  `<body><main><h1>${title}</h1>${body}</main></body></html>`

// /rosen-pflege/ is reached only through /rosen-duenger/. /rosen-schnitt/ shares the topic
// and is reachable, while /kontakt/ and the start page share no term with the target.
const pages: Record<string, string> = {
  '/': html(
    'Startseite',
    '<nav><a href="/rosen-duenger/">Düngen</a> <a href="/rosen-schnitt/">Schneiden</a> <a href="/kontakt/">Kontakt</a></nav>',
  ),
  '/rosen-duenger/': html(
    'Rosen düngen',
    '<p>Danach gilt: <a href="/rosen-pflege/">Rosen pflegen</a></p>',
  ),
  '/rosen-pflege/': html('Rosen pflegen', '<p>Zurück zur <a href="/">Startseite</a></p>'),
  '/rosen-schnitt/': html('Rosen schneiden', '<p>Zurück zur <a href="/">Startseite</a></p>'),
  '/kontakt/': html('Kontakt', '<p>Zurück zur <a href="/">Startseite</a></p>'),
}
const target = '/rosen-pflege/'

await test('a weakly linked page suggests matching source pages from the same audit', async () => {
  await using t = await local({ worker: false, web: true })
  const { a, owner } = t.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  const sample = samples(undefined, ({ path }) =>
    Promise.resolve({
      ok: true as const,
      path,
      html: pages[path] ?? '',
      status: pages[path] ? 200 : 404,
      redirects: 0,
    }),
  )
  const { operationId } = await startAudit(t.db, owner, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  await processAudit(worker, sample, operationId)
  const { auditId } = await getOperation(t.db, owner, a, operationId)
  assert.ok(auditId)

  const browser = await chromium.launch()
  cleanup.defer(() => browser.close())
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 940 } })).newPage()
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Requests are only observed. Inventory pages must wait until the suggestions are opened.
  let inventory = 0
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/insights') && url.searchParams.get('part') === 'inventory') inventory++
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const show = (text: string | RegExp) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor()
  // Readable address of the current view: run number and page in the path (ADR 0010).
  const address = () => {
    const { pathname } = new URL(page.url())
    return {
      run: /\/audit\/runs\/(\d+)\//.exec(pathname)?.[1],
      page: /\/page\/~([0-9a-f-]{36})$/.exec(pathname)?.[1],
    }
  }
  const fact = (name: string) =>
    page
      .locator('.audit-facts > div')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('dd')
  const paths = async (rows: Locator) =>
    Promise.all((await rows.all()).map(async (row) => row.locator('bdi').first().innerText()))
  const settle = async (rows: Locator, count: number) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const found = await paths(rows)
      if (found.length === count) return found
      await delay(200)
    }
    assert.fail(`Expected ${count} rows: ` + JSON.stringify(await paths(rows)))
  }

  await page.goto(
    t.origin + '/#/audit?site=' + a + '&report=' + auditId + '&ansicht=links&auditMap=depth',
  )
  await button('Demo öffnen').click()
  await show('Interne Autorität')
  // The crawl is complete: every path is listed with a measured click depth and no sample note.
  const depth = page.locator('.audit-depth-panel tbody tr')
  assert.deepEqual((await settle(depth, 5)).sort(), Object.keys(pages).sort())
  assert.equal(await page.getByText(/^Teilbericht:/).count(), 0)

  // Only requests caused by the URL evidence count from here on.
  inventory = 0
  await button('Beleg ansehen · ' + target).click()
  await page.waitForURL(/[?&]detail=links/)
  await page.getByRole('heading', { level: 1, name: target }).waitFor()
  const run = address().run
  assert.ok(run, 'the run number of ' + auditId + ' is in the path')
  const targetId = address().page
  assert.ok(targetId)
  assert.equal(await fact('Andere Quellseiten').innerText(), '1')
  assert.equal(await fact('Klicktiefe').innerText(), '2')
  await show('Passende Quellseiten')
  assert.equal(inventory, 0, 'Do not load the inventory until the user asks for suggestions')
  await button('Quellseiten vorschlagen').click()
  const table = page.getByRole('table', { name: 'Mögliche verlinkende Seiten' })
  const suggested = await settle(table.locator('tbody tr'), 1)
  // The existing source, the target itself and unrelated pages are never suggested.
  assert.deepEqual(suggested, ['/rosen-schnitt/'])
  assert.ok(inventory > 0)
  await accessibility(page)

  await table.getByRole('button', { name: '/rosen-schnitt/' }).click()
  await page.waitForURL((url) => !url.pathname.includes('~' + targetId))
  // The URL detail is headed by the page title of /rosen-schnitt/.
  await page.getByRole('heading', { level: 1, name: 'Rosen schneiden' }).waitFor()
  assert.equal(address().run, run)
  assert.ok(address().page)
  assert.match(new URL(page.url()).pathname, /^\/o\/studio-nord\/w\/garten-example\/audit\//)
  assert.deepEqual(errors, [])
})
