import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import { local } from '../../tools/local.ts'
import { accessibility } from './checks.ts'

const pages: Record<string, string> = {
  '/': '<html lang="de"><title>Start</title><nav><a href="/a/">A</a><a href="/b/">B</a></nav><main><p>Mehr unter <a href="/a/">A</a></p></main>',
  '/a/': '<html lang="de"><title>A</title><main><p>Weiter zu <a href="/c/">C</a></p></main>',
  '/b/': '<html lang="de"><title>B</title><main><p>Zurück zu <a href="/a/">A</a></p></main>',
  '/c/': '<html lang="de"><title>C</title><main><p>Ende</p></main>',
}

await test('the link explorer summarizes the most common internal anchor texts of the filtered selection', async () => {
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
      ok: true,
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
  // Older reports lack the summary or the empty-text measurement. Both states are simulated here.
  let mode: 'stored' | 'legacy' | 'old' = 'stored'
  await page.route('**/audits/*/insights?*', async (intercept) => {
    const response = await intercept.fetch()
    const value = AuditInsights.parse(await response.json())
    if (value.part !== 'links' || mode === 'stored') return intercept.fulfill({ response })
    const json: Record<string, unknown> = { ...value }
    if (mode === 'old') delete json.anchors
    else json.anchors = { top: [], distinct: 0, empty: null, unlabelled: 2 }
    return intercept.fulfill({ response, json })
  })
  // The link overview shows the anchor summary of the run as an always open card.
  const card = page.locator('.audit-anchors')
  const heading = card.getByRole('heading', { level: 2 })
  const cells = async () =>
    (await card.locator('tbody tr').allInnerTexts()).map((row) => row.split(/\s+/).join(' '))

  await page.goto(t.origin + '/#/audit?site=' + a + '&report=' + auditId + '&ansicht=links')
  await page.getByRole('button', { name: 'Demo öffnen', exact: true }).first().click()
  await heading.waitFor()
  assert.match(await heading.innerText(), /Häufigste interne Linktexte\s+3 unterschiedliche Linktexte/)
  assert.match((await heading.getAttribute('title')) ?? '', /^Gilt für die gesamte gefilterte Auswahl/)
  assert.deepEqual(await cells(), ['A 3 2 1', 'B 1 1 1', 'C 1 1 1'])
  const stats = card.locator('dl')
  assert.match(await stats.innerText(), /Weitere unterschiedliche Linktexte\s+0/)
  assert.match(await stats.innerText(), /Vorkommen ohne Linktext\s+0/)
  // Anchor texts never enter the address.
  assert.doesNotMatch(page.url(), /term=|Linktext/)
  await accessibility(page)

  await page.setViewportSize({ width: 390, height: 844 })
  await card.locator('tbody tr').nth(1).waitFor()
  assert.ok(await card.evaluate((element) => element.scrollWidth <= element.clientWidth))

  mode = 'legacy'
  await page.reload()
  await card.getByText('Nicht gemessen', { exact: true }).waitFor()
  assert.equal(await card.locator('table').count(), 0)
  assert.match(
    await card.locator('dl').innerText(),
    /Vorkommen mit unbekanntem oder ausgeblendetem Text\s+2/,
  )
  await page.getByRole('button', { name: 'Sprache wechseln · EN' }).click()
  const attached = { state: 'attached' } as const
  await card.locator('dt', { hasText: 'Occurrences with unknown or redacted text' }).waitFor(attached)
  await card.locator('dd', { hasText: 'Not measured' }).waitFor(attached)

  mode = 'old'
  const read = page.waitForResponse((r) => /insights\?part=links/.test(r.url()))
  await page.reload()
  await read
  // The overview renders after its reads settle. A report without a summary shows no card.
  await page.locator('.ax-links-wait').waitFor({ state: 'detached' })
  await page.getByText('Most linked pages', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.audit-anchors').count(), 0)
  await page.unrouteAll({ behavior: 'wait' })
  assert.deepEqual(errors, [])
})
