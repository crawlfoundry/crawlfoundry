import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { Client } from 'pg'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { verifyLayout, windowFits, windowSizes } from './checks.ts'
import { product } from './product.ts'

const folder = '.agent-work/staging/browser'
const pictures = !!process.env.CF_SHOTS

// Core path of docs/reports.md: data board, create dialog with the page period, a
// frozen report behind a public link. Mail delivery is covered by the contract test.
await test('a report is created from stored data and opens through its public link', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page, click, visible, context } = p
  const root = site.origin + '/#/berichte?site=' + site.fixture.a
  const owner = await featureClient(site, 'owner')
  ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )

  await page.setViewportSize({ width: 1568, height: 782 })
  await page.goto(root)
  const board = page.getByRole('list', { name: 'Datenstand der Quellen' })
  await board.waitFor()
  assert.equal(await board.getByRole('listitem').count(), 8)

  await page.getByRole('button', { name: 'Bericht erstellen', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  // Three steps, every field is filled in already. Nothing scrolls at any size.
  const next = dialog.getByRole('button', { name: 'Weiter', exact: true })
  const preview = dialog.locator('.rs-preview')
  await preview.getByRole('article').waitFor()
  const seen = async (name: string) => {
    for (const [width, height] of windowSizes) {
      await page.setViewportSize({ width, height })
      if (pictures)
        for (const dark of ['', '-dark'] as const) {
          await page.evaluate((dark) => (document.documentElement.dataset.theme = dark), dark && 'dark')
          await page.screenshot({ path: `${folder}/${name}-${width}${dark}.png` })
        }
      await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
      await windowFits(page, name + ' ' + width)
      await verifyLayout(page, name + ' ' + width)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    // The draft counts its pages anew at every size.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  }
  await seen('bericht-1-inhalt')
  // The whole draft can be read before it is created, page by page.
  const [first, last] = await preview
    .getByText(/^1 von \d+$/)
    .innerText()
    .then((text) => text.split(' von ').map(Number))
  assert.ok(first === 1 && last && last > 1)
  for (let page = 2; page <= last; page++) {
    await preview.getByRole('button', { name: 'Nächste Seite' }).click()
    await preview.getByText(`${page} von ${last}`, { exact: true }).waitFor()
  }
  assert.ok(await preview.getByRole('button', { name: 'Nächste Seite' }).isDisabled())
  await next.click()
  await dialog.getByRole('list', { name: 'Schritt 2 von 3' }).waitFor()
  await seen('bericht-2-abschnitte')
  await next.click()
  await dialog.getByLabel('E-Mail-Adresse').waitFor()
  await seen('bericht-3-versand')
  // Once saved, a failed mail must not reopen editable choices for the frozen report.
  await page.route('**/report-delivery/send/*', (route) => route.abort(), { times: 1 })
  await dialog.getByLabel('E-Mail-Adresse').fill('report@kunde.example')
  await dialog.getByLabel('E-Mail-Adresse').press('Enter')
  await dialog.getByRole('button', { name: 'Erstellen und an 1 senden' }).click()
  await dialog.getByRole('button', { name: 'Erneut versuchen' }).waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Zurück', exact: true }).count(), 0)
  await dialog.getByRole('button', { name: 'Nur Link', exact: true }).click()
  await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).click()
  await visible('Bericht erstellt')
  await seen('bericht-erstellt')
  const link = await page.getByLabel('Berichtslink', { exact: true }).inputValue()
  assert.match(link, /\/r\/[\w-]+#[\w-]+$/)

  await click('Bericht öffnen')
  await page.getByRole('main').getByRole('article').waitFor()

  const customer = await context.newPage()
  await customer.route('**/api/v1/public/reports', (route) => route.abort(), { times: 1 })
  await customer.goto(link)
  const retry = customer.getByRole('button', { name: /Erneut versuchen|Try again/ })
  await retry.waitFor()
  assert.equal(new URL(customer.url()).hash, '')
  await retry.click()
  await customer.getByRole('article').waitFor()
  assert.doesNotMatch(await customer.getByRole('article').innerText(), /alpenrad/i)
  await customer.close()
})

// Without visits and clicks nothing has to wait for yesterday to end.
await test('a site audit alone is enough for a report, and the window names what is missing', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { site, page, screens } = p
  const { a } = site.fixture
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const create = main.getByRole('button', { name: 'Bericht erstellen', exact: true })
  await using resources = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  const [operation, audit] = [randomUUID(), randomUUID()]
  // Publication expects a leased worker, so the audit is stored directly.
  const store = async (table: string, query: string, values: unknown[]) => {
    await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await admin.query(query, values)
    await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  }
  await store(
    'jobs.operation',
    `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,
       result_id,price_version,access_revision,number)
     SELECT $1,organization_id,id,customer_id,'test','{"mode":"http","pageLimit":50}',1,'completed',$2,1,'stamp',900
     FROM app.workspace WHERE id=$3`,
    [operation, audit, a],
  )
  await store(
    'data.audit',
    `INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
       finding_count,warning_count,coverage,interrupted,source,next_action,rule_version,number)
     VALUES ($1,$2,$3,'garten.example',900,1,50,10,9,7,'complete',false,'http','review_findings',13,900)`,
    [audit, a, operation],
  )
  const measured = async (at: number) => {
    await store('data.audit', 'UPDATE data.audit SET checked_at=$2 WHERE id=$1', [audit, at])
    await page.goto('about:blank')
    await page.goto(site.origin + '/#/berichte?site=' + a)
  }
  const day = 86_400_000

  // Longer ago than any period. The first step is still a report, connecting only a suggestion.
  await measured(Date.now() - 900 * day)
  await main.getByRole('heading', { name: 'Noch keine Messungen' }).waitFor()
  const board = main.getByRole('list', { name: 'Datenstand der Quellen' })
  const connect = board
    .getByRole('listitem')
    .filter({ hasText: 'Search Console' })
    .getByRole('button', { name: 'Verbinden' })
  await connect.waitFor()
  assert.equal(await main.locator('.btn.primary').innerText(), 'Bericht erstellen')
  assert.ok((await connect.boundingBox())!.y > (await create.last().boundingBox())!.y)
  await screens('reports-nothing')
  await create.last().click()
  const why = dialog.getByText('Ein Site Audit reicht für einen Bericht. Er ist kostenlos.')
  const next = dialog.getByRole('button', { name: 'Weiter', exact: true })
  const back = dialog.getByRole('button', { name: 'Zurück', exact: true })
  await why.first().waitFor()
  await screens('reports-window-nothing')
  await next.click()
  await dialog.getByText('Fehlt: Google-Suche, Top-Seiten nach Klicks').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await windowFits(page, 'everything is missing on a phone')
  await screens('reports-window-missing')
  // The last step says why there is nothing to create.
  await next.click()
  await why.last().waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).isDisabled())
  await back.click()
  await back.click()
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Seven weeks ago: the period reaches back to it by itself.
  await measured(Date.now() - 50 * day)
  const preview = main.getByRole('article')
  await preview.getByRole('heading', { name: 'Site Audit' }).waitFor()

  await measured(Date.now())
  await preview.getByRole('heading', { name: 'Site Audit' }).waitFor()
  await screens('reports-audit-only')
  // Nothing to compare yet. The choice stays, so there is a way back.
  await main.getByRole('button', { name: 'Veränderungen', exact: true }).click()
  await main.getByText('Keine Veränderungen im Zeitraum').waitFor()
  await main.getByRole('button', { name: 'Vollständig', exact: true }).click()
  await create.last().click()
  await next.click()
  const row = (name: string) => dialog.getByRole('listitem').filter({ hasText: name })
  await row('Site Audit')
    .getByText(/^1 Kapitel · Messung vom /)
    .waitFor()
  // What there is stands first.
  const sources = dialog.getByRole('list', { name: 'Abschnitte' }).getByRole('listitem')
  assert.match(await sources.first().innerText(), /^Site Audit/)
  await row('Search Console').getByText('Fehlt: Google-Suche, Top-Seiten nach Klicks').waitFor()
  await screens('reports-window-audit')
  await next.click()
  await dialog.getByRole('button', { name: 'Bericht erstellen', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await preview.getByRole('heading', { name: 'Site Audit' }).waitFor()
  p.clean()
})
