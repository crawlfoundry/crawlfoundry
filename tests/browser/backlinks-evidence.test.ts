import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import { getOperation, policy, startAudit } from '@crawlfoundry/core'
import { processAudit } from '@crawlfoundry/core/worker'
import { openDatabase } from '@crawlfoundry/database'
import { authorizedHttps } from '@crawlfoundry/database/testing'
import { samples } from '@crawlfoundry/worker/sample'
import type { Link } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'
import { periodPicker } from './period.ts'
import { switchLanguage } from './language.ts'

await test('saved backlinks reveal only comparable URL changes and exact HTTP audit targets', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, visible, click, dialog, screens } = p
  const { a, owner } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  await authorizedHttps(site, admin, worker)
  const { operationId } = await startAudit(site.db, owner, a, randomUUID(), {
    mode: 'http',
    pageLimit: 25,
  })
  await processAudit(
    worker,
    samples(undefined, ({ path }) =>
      Promise.resolve({
        ok: true,
        path,
        redirects: 0,
        html: path === '/' ? '<title>Garten</title><a href="/winter/">Winter</a>' : '',
        status: path === '/' ? 200 : 404,
      }),
    ),
    operationId,
  )
  const { auditId } = await getOperation(site.db, owner, a, operationId)
  assert.ok(auditId)
  const client = await featureClient(site, 'owner')
  const root = 'https://garten.example/'
  const old = 'https://blumen.example/alt'
  const source = 'https://rosen.wordpress.com/blumen'
  const broken = root + 'winter/'
  const link: Link = {
    from: 'https://gartenblog.example/fruehling',
    to: root,
    anchor: 'Garten',
    follow: true,
    first: null,
    lost: null,
  }
  async function save(title: string, date: string, links: Link[], partial = false) {
    const id = randomUUID()
    const body = { kind: 'links', domain: 'garten.example', date, partial, links }
    await ok(await client.call('documents/save', { id, title, body, maximumCents: 0, version: null }))
    return id
  }
  await save('Teilstichprobe', '2025-03-12', [link], true)
  await save('Frühere Liste', '2025-03-14', [link, { ...link, from: old }])
  const id = await save('Spätere Liste', '2025-03-31', [
    { ...link, anchor: 'Anderer Text' },
    { ...link, from: source, to: broken },
    { ...link, from: 'https://blumen.example/neu', to: broken, follow: false },
    { ...link, from: 'https://blumen.example/weg', to: root + 'winter', follow: null },
  ])
  const imported = await save('Nachträglicher Import', '2024-01-01', [
    { ...link, from: 'https://archiv.example/rosen' },
  ])
  const writes: string[] = []
  page.on('request', (req) => {
    if (
      req.method() !== 'GET' &&
      /\/(save|start|refresh|run|admit|checkout|audits)$/.test(new URL(req.url()).pathname)
    )
      writes.push(req.url())
  })
  const route = site.origin + '/#/backlinks?site=' + a + '&entry=' + id
  await page.goto(site.origin + '/#/uebersicht?site=' + a)
  const tile = page.locator('.ov-board').getByRole('region', { name: 'Backlinks', exact: true })
  await tile.getByText('rosen.wordpress.com').waitFor()
  assert.doesNotMatch(await tile.innerText(), /archiv\.example/)
  await click('Zu den Backlinks')
  await visible('Spätere Liste')
  await visible('2 von 3 aktiven Linkzielen geprüft')
  await click('Stände vergleichen')
  await dialog.getByRole('button', { name: 'Teilstichprobe' }).click()
  await page.getByText(/Mindestens ein Stand ist ein Teilauszug/).waitFor()
  assert.equal(await page.locator('.bl-changes').count(), 0)
  await click('Stände vergleichen')
  await dialog.getByRole('button', { name: 'Frühere Liste' }).click()
  await click('Nur im früheren Stand · 1')
  const differences = page.locator('.bl-changes')
  await differences.getByRole('button', { name: old, exact: true }).waitFor()
  await click('Nur im neueren Stand · 3')
  await differences.getByRole('button', { name: source, exact: true }).waitFor()
  await differences.getByRole('searchbox').fill('wordpress')
  assert.equal(await differences.locator('tbody tr').count(), 1)
  assert.ok(!page.url().includes('wordpress'))
  await screens('backlinks-comparison')
  await click('Nur im neueren Stand · 3')
  await click('Domainendungen')
  await visible('.com')
  const tld = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: '.com', exact: true }) })
  await tld.getByText('25 %', { exact: true }).filter({ visible: true }).waitFor()
  await page.setViewportSize({ width: 375, height: 900 })
  await tld.getByText('25 %', { exact: true }).filter({ visible: true }).waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await click('.com')
  await dialog.getByRole('button', { name: source, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await click('Plattformen')
  await visible('Nicht zugeordnet')
  await click('wordpress.com')
  await dialog.getByRole('button', { name: source, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await periodPicker(page).choose(90)
  await page.waitForURL(/[?&]period=90(?:&|$)/)
  await page.getByRole('button', { name: /Defekte Ziele.*1$/ }).click()
  await visible('2 von 4 Links')
  const filter = page.getByRole('combobox', { name: 'Zielstatus' })
  assert.equal(await filter.inputValue(), 'broken')
  await click(broken)
  await dialog.getByRole('button', { name: /HTTP 404 · Audit vom/ }).waitFor()
  await page.keyboard.press('Escape')
  await filter.selectOption('unmeasured')
  await visible('1 von 4 Links')
  await visible(root + 'winter')
  await filter.selectOption('broken')
  await click('Einzelne Links')
  await page.getByRole('combobox', { name: 'Linkattribut' }).selectOption('follow')
  await visible('1 von 4 Links')
  const download = page.waitForEvent('download')
  await click('CSV exportieren')
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(csv.trim().split('\n').length, 2)
  assert.match(csv, /HTTP · /)
  assert.ok(csv.includes(source) && csv.includes(broken) && csv.trim().endsWith('"404"'))
  await click(source)
  const article = dialog.getByRole('link', { name: source })
  assert.equal(await article.getAttribute('href'), source)
  assert.equal(await article.getAttribute('rel'), 'noopener noreferrer')
  assert.equal(await dialog.getByRole('link', { name: broken }).getAttribute('href'), broken)
  await screens('backlinks-audit-proof')
  await dialog.getByRole('button', { name: /HTTP 404 · Audit vom/ }).click()
  await page.getByRole('navigation', { name: 'Bereiche der URL' }).waitFor()
  // Run number and page sit in the path, the period in the English query (ADR 0010).
  assert.match(new URL(page.url()).pathname, /\/audit\/runs\/\d+\/page\/~[a-f0-9-]{36}$/, auditId)
  assert.match(page.url(), /[?&]period=90(?:&|$)/)
  await visible('/winter/')
  await page.route('**/audits/*/insights?*', (route) => route.abort(), { times: 1 })
  await page.goto(route + '&filter=broken')
  await visible('Erneut versuchen')
  assert.equal(await page.locator('.bl-table tbody').count(), 0)
  await page.getByText(/Der Zielstatus lässt sich erst/).waitFor()
  await click('Erneut versuchen')
  await visible('2 von 4 Links')
  await page.goto(site.origin + '/#/backlinks?site=' + a + '&entry=' + imported)
  await visible('Nachträglicher Import')
  await visible('https://archiv.example/rosen')
  await page.goto(route)
  await visible('Spätere Liste')
  await switchLanguage(page, 'EN')
  await visible('2 of 3 active link targets checked')
  await click('Top-level domains')
  await visible('.example')
  assert.deepEqual(writes, [])
  p.clean()
})
