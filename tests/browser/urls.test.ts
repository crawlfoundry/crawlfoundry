import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { Client } from 'pg'
import { UrlWindow, UrlEvidence } from '@crawlfoundry/contracts/reader'
import { openDatabase } from '@crawlfoundry/database'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { verifyLayout, accessibility } from './checks.ts'

await test('10,000 stored URLs are filtered and sorted before paging, with one authorized evidence request and no new crawl', async (suite) => {
  await using t = await local({ worker: false, web: true })
  const { a, b, c, owner } = t.fixture
  await using close = new AsyncDisposableStack()
  const admin = new Client({ connectionString: t.urls.migrate })
  await admin.connect()
  close.defer(() => admin.end())
  const worker = await openDatabase({ url: t.urls.worker, role: 'worker', epoch: t.epoch, policy })
  close.defer(() => worker.close())
  const { operationId } = await startAudit(t.db, owner, a, randomUUID(), {
    mode: 'sample',
    pageLimit: 25,
  })
  await processAudit(worker, sampleSource, operationId)
  const { auditId } = await getOperation(t.db, owner, a, operationId)
  assert.ok(auditId)
  // Extend an authorized result, not the admission limit. No external network or HTML.
  await admin.query(
    `WITH inserted AS (
    INSERT INTO data.url_ref(workspace_id,normalization,path)
    SELECT $1,1,'/articles/'||lpad(i::text,5,'0')||'/' FROM generate_series(1,9997)i
    RETURNING workspace_id,id,path
  ), numbered AS (SELECT workspace_id,id,split_part(path,'/',3)::int AS i FROM inserted)
  INSERT INTO data.audit_page(workspace_id,audit_id,url_id,ordinal,status,facts,issues,incoming,outgoing)
  SELECT workspace_id,$2,id,i+2,CASE WHEN i%1000=0 THEN 404 ELSE 200 END,
    CASE WHEN i%1000<>0 THEN (SELECT facts FROM data.audit_page WHERE audit_id=$2 AND ordinal=0) END,
    CASE WHEN i%1000=0 THEN ARRAY['http_error'] ELSE '{}'::text[] END, i, 0
  FROM numbered`,
    [a, auditId],
  )
  await admin.query(
    'UPDATE data.audit SET pages_checked=10000,finding_count=finding_count+9 WHERE id=$1',
    [auditId],
  )
  const browser = await chromium.launch()
  close.defer(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
  const page = await context.newPage()
  const root = t.origin + '/api/v1/workspaces/' + a + '/audits/' + auditId
  await page.goto(t.origin + '/#/audit?site=' + a)
  await page.getByRole('button', { name: 'Demo öffnen' }).click()
  // The audit head names every stored page of the run in its pages tab.
  const pagesTab = page.getByRole('main').getByRole('button', { name: 'Seiten', exact: true }).first()
  await pagesTab.filter({ hasText: '10.000' }).waitFor()
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || req.url().endsWith('/details'))
      calls.push(req.method() + ' ' + req.url())
  })
  const start = performance.now()
  const first = await context.request.get(root + '/urls')
  assert.equal(first.status(), 200)
  const result = UrlWindow.parse(await first.json())
  const size = (await first.body()).byteLength
  suite.diagnostic('first window ' + Math.round(performance.now() - start) + ' ms, ' + size + ' bytes')
  assert.equal(result.rows.length, 20)
  assert.equal(result.total, 10000)
  assert.ok(size < 10000)
  const one = result.rows[0]
  assert.ok(one)
  assert.equal(
    UrlEvidence.parse(await (await context.request.get(root + '/urls/' + one.urlId)).json()).page.path,
    one.path,
  )
  for (const suffix of [
    '?unexpected=x',
    '?order=internalTrace',
    '?page=0',
    '?kind=clean&kind=issues',
    '?direction=sideways',
  ]) {
    assert.equal((await context.request.get(root + '/urls' + suffix)).status(), 400, suffix)
  }
  for (const site of [b, c]) {
    assert.equal((await context.request.get(root.replace(a, site) + '/urls')).status(), 404)
    assert.equal((await context.request.get(root.replace(a, site) + '/urls/' + one.urlId)).status(), 404)
  }
  assert.equal((await context.request.get(root + '/urls?page=501')).status(), 404)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
  await pagesTab.click()
  const rows = page.locator('tbody tr')
  await rows.nth(19).waitFor()
  assert.equal(await rows.count(), 20)
  await click('Weiter')
  await page.waitForURL(/page=2/)
  await click('Eingehend')
  await page.waitForURL(/order=incoming/)
  await rows.first().waitFor()
  if (!page.url().includes('dir=desc')) await click('Eingehend')
  await page.waitForURL(/dir=desc/)
  await page.getByRole('button', { name: 'Beleg ansehen · /articles/09997/' }).waitFor()
  // The figure for failed requests narrows the table to those pages.
  await page.locator('.ax-figure').filter({ hasText: 'HTTP-Fehler' }).click()
  await page.getByRole('button', { name: 'Beleg ansehen · /articles/09000/' }).waitFor()
  assert.equal(await rows.count(), 9)
  const back = page.url()
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'URL rows ' + width)
  }
  await accessibility(page)
  await click('Beleg ansehen · /articles/09000/')
  await page.getByRole('heading', { name: '/articles/09000/' }).waitFor()
  await page
    .getByRole('navigation', { name: 'Bereiche der URL' })
    .getByRole('button', { name: 'Befunde' })
    .click()
  await page.getByRole('button', { name: /Arbeitspaket anlegen/ }).waitFor()
  // The breadcrumb leads back to the list the URL was opened from.
  await page.getByRole('navigation', { name: 'Pfad im Site Audit' }).getByRole('button').nth(1).click()
  await page.waitForURL(back)
  await rows.first().waitFor()
  await click('Befunde')
  await page.getByLabel('Prüfregel auswählen').selectOption('title_missing')
  await page.getByRole('button', { name: /Arbeitspaket anlegen · Seitentitel fehlt/ }).waitFor()
  await page.getByRole('button', { name: /Sprache.*EN/ }).click()
  await page.getByRole('heading', { level: 1, name: /title/i }).waitFor()
  await page
    .getByRole('navigation', { name: 'Site audit navigation' })
    .getByRole('button', { name: /Back to findings/ })
    .click()
  await page.getByLabel('Choose a rule').waitFor()
  await verifyLayout(page, 'Findings EN')
  assert.deepEqual(calls, [])
  await admin.query('UPDATE data.audit SET checked_at=1 WHERE id=$1', [auditId])
  assert.equal((await context.request.get(root + '/urls')).status(), 410)
  assert.equal((await context.request.get(root + '/urls/' + one.urlId)).status(), 410)
})
