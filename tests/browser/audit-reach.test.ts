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

await test('link strength filters keep the selection in history and lead to the incoming links', async () => {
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
  // The candidate count depends on a complete crawl with sitemap evaluation. Both states are set here.
  let candidates: number | null = null
  const filters: (string | null)[] = []
  await page.route('**/audits/*/insights?*', async (intercept) => {
    const response = await intercept.fetch()
    const value = AuditInsights.parse(await response.json())
    if (value.part !== 'depth' || !value.distribution) return intercept.fulfill({ response })
    filters.push(new URL(intercept.request().url()).searchParams.get('filter'))
    const json = { ...value, distribution: { ...value.distribution, orphanCandidates: candidates } }
    return intercept.fulfill({ response, json })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const show = (text: string | RegExp) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor()
  const paths = async () =>
    (await page.locator('.audit-depth-panel tbody tr bdi').allInnerTexts()).sort()

  await page.goto(
    t.origin + '/#/audit?site=' + a + '&report=' + auditId + '&ansicht=links&auditMap=depth',
  )
  await button('Demo öffnen').click()
  await show('Interne Linkstärke')
  await show(
    'Dieser Crawl war begrenzt oder ohne Sitemap-Auswertung. URLs ohne erfasste Quellseite sind deshalb nur beobachtet. Nicht geprüfte Seiten können trotzdem auf sie verlinken.',
  )
  assert.equal(await page.getByRole('button', { name: /Sitemap-URL/ }).count(), 0)
  assert.equal(await page.locator('.audit-depth-panel tbody tr').count(), 4)

  await button('Ohne Link aus dem Inhalt').click()
  await page.waitForURL(/filter=noContent/)
  await show(
    'Ergänze Links im Haupttext thematisch verwandter Seiten. Links aus Navigation oder Fußzeile allein zeigen den Zusammenhang kaum.',
  )
  assert.deepEqual(await paths(), ['/b/'])
  assert.equal(await button('Ohne Link aus dem Inhalt').getAttribute('aria-pressed'), 'true')
  await accessibility(page)

  await button('Nur eine Quellseite').click()
  await page.waitForURL(/filter=oneSource/)
  await page.locator('.audit-depth-panel tbody tr').nth(1).waitFor()
  assert.deepEqual(await paths(), ['/b/', '/c/'])
  await page.goBack()
  await page.waitForURL(/filter=noContent/)
  await page.locator('.audit-depth-panel tbody tr').first().waitFor()
  assert.deepEqual(await paths(), ['/b/'])

  await button('Eingehende Links zu /b/ · 1').click()
  await page.waitForURL(/ansicht=links.*auditSide=in|auditSide=in.*ansicht=links/)
  const links = page.getByRole('table', { name: 'Interne Links', exact: true }).locator('tbody')
  await links.locator('tr').first().waitFor()
  assert.match(await links.innerText(), /\//)
  await page.goBack()
  await page.waitForURL(/filter=noContent/)
  await button('Beleg ansehen · /b/').click()
  await show(
    'Eine andere Seite verlinkt hierher, keine davon aus dem Inhalt. Ergänze Links im Haupttext thematisch verwandter Seiten. Links aus Navigation oder Fußzeile allein zeigen den Zusammenhang kaum.',
  )
  await button('Zurück zur Klicktiefe').click()
  await page.waitForURL((url) => url.hash.includes('filter=noContent') && !url.hash.includes('url='))
  await button('Ohne Link aus dem Inhalt').waitFor()

  candidates = 1
  await page.reload()
  await button('1 Sitemap-URL ohne eingehende Links').click()
  await page.waitForURL(/filter=orphans/)
  await show(/^Diese URLs stehen in der Sitemap/)
  assert.ok(filters.includes('orphans'))
  await button('Sprache wechseln · EN').click()
  await show('Internal link strength')
  assert.equal(await button('1 sitemap URL without incoming links').getAttribute('aria-pressed'), 'true')
  await button('All depths').click()
  await page.waitForURL((url) => !url.hash.includes('filter='))
  await page.locator('.audit-depth-panel tbody tr').nth(3).waitFor()
  await page.unrouteAll({ behavior: 'wait' })
  assert.deepEqual(errors, [])
})
