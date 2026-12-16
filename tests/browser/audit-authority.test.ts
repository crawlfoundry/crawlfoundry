import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { Client } from 'pg'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { accessibility } from './checks.ts'

// /d/ carries noindex, so it keeps its click depth and sources but has no authority.
const pages: Record<string, string> = {
  '/': '<html lang="de"><title>Start</title><nav><a href="/a/">A</a><a href="/b/">B</a></nav><main><p>Mehr unter <a href="/a/">A</a></p></main>',
  '/a/': '<html lang="de"><title>A</title><main><p>Weiter zu <a href="/c/">C</a></p></main>',
  '/b/': '<html lang="de"><title>B</title><main><p>Zurück zu <a href="/a/">A</a></p></main>',
  '/c/': '<html lang="de"><title>C</title><main><p>Siehe <a href="/d/">D</a></p></main>',
  '/d/':
    '<html lang="de"><title>D</title><meta name="robots" content="noindex"><main><p>Ende</p></main>',
}

await test('internal authority ranks rated pages and explains unrated and partial crawls', async () => {
  await using t = await local({ worker: false, web: true })
  const { a, owner } = t.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(t, admin, worker)
  // `unreachable` names a path whose fetch fails after the start page, which ends the crawl as partial.
  const crawl = async (site: Record<string, string>, unreachable?: string) => {
    const sample = samples(undefined, ({ path }) =>
      Promise.resolve(
        path === unreachable
          ? { ok: false as const, reason: 'unreachable' as const }
          : {
              ok: true as const,
              path,
              html: site[path] ?? '',
              status: site[path] ? 200 : 404,
              redirects: 0,
            },
      ),
    )
    const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
      mode: 'http',
      pageLimit: 25,
    })
    await processAudit(worker, sample, operationId)
    const { auditId } = await getOperation(t.db, owner, a, operationId)
    assert.ok(auditId)
    return auditId
  }
  const auditId = await crawl(pages)
  // Only the start page is indexable. /fehlt/ answers 404 and /weg/ stays unresolved,
  // so the stored run is partial and yields no authority distribution.
  const partialId = await crawl(
    {
      '/': '<html lang="de"><title>Start</title><main><p><a href="/fehlt/">Fehlt</a> <a href="/weg/">Weg</a></p></main>',
    },
    '/weg/',
  )

  const browser = await chromium.launch()
  cleanup.defer(() => browser.close())
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 940 } })).newPage()
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  // Requests are only observed. The rendered values come from the stored runs.
  const parts: string[] = []
  const filters: (string | null)[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!url.pathname.endsWith('/insights')) return
    const part = url.searchParams.get('part') ?? ''
    parts.push(part)
    if (part === 'depth') filters.push(url.searchParams.get('filter'))
  })
  const sampleNote = /^Teilbericht: Die Einordnung beruht nur auf einer Stichprobe/
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const show = (text: string | RegExp) =>
    page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor()
  const table = async () => {
    const rows = await page.locator('.audit-depth-panel tbody tr').all()
    return Promise.all(
      rows.map(async (row) => ({
        path: await row.locator('bdi').first().innerText(),
        authority: (await row.locator('td').last().innerText()).trim(),
      })),
    )
  }
  const settle = async (done: (rows: Awaited<ReturnType<typeof table>>) => boolean) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const rows = await table()
      if (rows.length && done(rows)) return rows
      await delay(200)
    }
    assert.fail('The depth table did not reach the expected state: ' + JSON.stringify(await table()))
  }
  const scores = (rows: Awaited<ReturnType<typeof table>>) =>
    rows.map((row) => Number(row.authority.replace(',', '.')))
  const ascending = (values: number[]) => values.toSorted((x, y) => x - y)
  const fact = (label: string) =>
    page
      .locator('.audit-facts > div')
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator('dd')

  await page.goto(
    t.origin + '/#/audit?site=' + a + '&report=' + auditId + '&ansicht=links&auditMap=depth',
  )
  await button('Demo öffnen').click()
  await show('Interne Autorität')
  await show(/^Relative Rangstufe \(Perzentil\) von 0 bis 100/)
  await show(/^4 indexierbare Seiten von 5 bewertet\./)
  // The complete crawl is not presented as a sample.
  assert.equal(await page.getByText(sampleNote).count(), 0)
  assert.equal(await button('Schwächste zuerst').getAttribute('aria-pressed'), 'false')
  assert.equal(await button('Stärkste zuerst').getAttribute('aria-pressed'), 'false')
  const all = await settle((rows) => rows.length === 5)
  // Missing data stays a dash and never reads as a real zero.
  assert.equal(all.find((row) => row.path === '/d/')?.authority, '–')
  for (const row of all.filter((row) => row.path !== '/d/'))
    assert.match(row.authority, /^\d{1,3},\d$/, row.path)

  await button('Stärkste zuerst').click()
  await page.waitForURL(/filter=authorityHigh/)
  await show(/^Diese Seiten erhalten im geprüften Bestand die meiste interne Linkstärke\./)
  const strong = await settle((rows) => rows.length === 4)
  assert.deepEqual(strong.map((row) => row.path).sort(), ['/', '/a/', '/b/', '/c/'])
  assert.deepEqual(scores(strong), ascending(scores(strong)).reverse())
  assert.equal(await button('Stärkste zuerst').getAttribute('aria-pressed'), 'true')
  await accessibility(page)

  await button('Schwächste zuerst').click()
  await page.waitForURL(/filter=authorityLow/)
  await show(/^Prüfe zuerst, ob schwache Seiten wichtig sind\./)
  // Ties keep the crawl order in both directions, so only the values are compared here.
  const weak = await settle(
    (rows) => rows.length === 4 && scores(rows).join() === ascending(scores(rows)).join(),
  )
  assert.deepEqual(weak.map((row) => row.path).sort(), ['/', '/a/', '/b/', '/c/'])
  assert.ok(filters.includes('authorityHigh') && filters.includes('authorityLow'))

  await button('Beleg ansehen · /a/').click()
  await page.waitForURL(/auditDetail=links/)
  await show(/^Interne Autorität ist eine relative Rangstufe \(Perzentil\)/)
  assert.match(await fact('Interne Autorität').innerText(), /^\d{1,3},\d von 100$/)
  assert.equal(await fact('Andere Quellseiten').innerText(), '2')
  await button('Zurück zur Klicktiefe').click()
  await page.waitForURL((url) => url.hash.includes('filter=authorityLow') && !url.hash.includes('url='))
  assert.equal(await button('Schwächste zuerst').getAttribute('aria-pressed'), 'true')

  await button('Schwächste zuerst').click()
  await page.waitForURL((url) => !url.hash.includes('filter='))
  await settle((rows) => rows.length === 5)
  // A later run exists. Never suggest sources from this historical inventory.
  await button('Beleg ansehen · /b/').click()
  await show(/^Vorschläge gibt es nur für den neuesten Lauf/)
  assert.equal(await button('Quellseiten vorschlagen').count(), 0)
  await button('Zurück zur Klicktiefe').click()
  await settle((rows) => rows.length === 5)
  await button('Beleg ansehen · /d/').click()
  await page.waitForURL(/auditDetail=links/)
  await show(/^Für diese Seite gibt es keine Einordnung der internen Autorität\./)
  assert.equal(await fact('Interne Autorität').innerText(), 'Nicht bewertet')
  assert.equal(await fact('Klicktiefe').innerText(), '3')
  await page.goBack()
  await page.waitForURL((url) => url.hash.includes('auditMap=depth') && !url.hash.includes('url='))

  await page.goto(
    t.origin + '/#/audit?site=' + a + '&report=' + partialId + '&ansicht=links&auditMap=depth',
  )
  await show(/^Für diesen Crawl lässt sich keine relative Einordnung berechnen\./)
  await show(sampleNote)
  assert.equal(await button('Stärkste zuerst').isDisabled(), true)
  assert.equal(await button('Schwächste zuerst').isDisabled(), true)
  // Click depth and referring pages stay available for every checked page.
  const unrated = await settle((rows) => rows.length === 2 && rows.every((row) => row.authority === '–'))
  assert.deepEqual(unrated.map((row) => row.path).sort(), ['/', '/fehlt/'])
  await accessibility(page)
  await button('Sprache wechseln · EN').click()
  await show('Internal authority')
  await show(/^No relative ranking can be calculated for this crawl\./)
  await show(/^Partial report: the ranking is based on a sample of the website only\./)
  assert.equal(await button('Strongest first').isDisabled(), true)
  assert.equal(await button('Weakest first').isDisabled(), true)
  // The sample flag comes from the report summary, not from a separate run lookup.
  assert.ok(parts.includes('depth'))
  assert.equal(parts.includes('runs'), false)
  assert.deepEqual(errors, [])
})
