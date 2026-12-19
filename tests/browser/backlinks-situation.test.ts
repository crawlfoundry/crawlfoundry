import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { seedBacklinks } from './backlinks-seed.ts'

const shots = '.agent-work/staging/backlinks-default-build/shots/situation/'

await test('backlink situation: empty start with prices, own sections, lists, details and a grouped purchase', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  await mkdir(shots, { recursive: true })
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  const headers = {
    origin: site.origin,
    'X-Crawl-Session': data.identity.session,
    'X-Crawl-Access': own.accessRevision,
  }
  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  for (const domain of rivals) {
    const result = await page.request.put(
      site.origin + '/api/v1/workspaces/' + ws + '/competitors/pool',
      {
        headers,
        data: { domain, state: 'confirmed' },
      },
    )
    assert.equal(result.status(), 200)
  }
  // Another workspace never sees this situation.
  const foreign = await page.request.post(
    site.origin + '/api/v1/workspaces/' + site.fixture.b + '/backlinks/view',
    {
      headers,
      data: { domain: own.domain, span: 30 },
    },
  )
  assert.notEqual(foreign.status(), 200)

  // Another domain opens its own situation, the own website always the entry.
  const other = 'blumenhaus.example'
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + other)
  await visible('Backlinks von ' + other + ' abrufen')
  const fetch = page.getByRole('button', { name: /^Abrufen · / }).first()
  await fetch.waitFor()
  assert.match((await fetch.textContent()) ?? '', /\d,\d\d\s€/)
  await verifyLayout(page, 'backlinks empty')
  await page.screenshot({ path: shots + 'leer-hell.png', fullPage: true })

  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals)
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain)
  await visible('Frühere Prüfungen')
  await visible('Linkkarte')
  assert.equal(await page.getByText('Quellen für den Abruf').count(), 0)
  await visible('Linkwachstum im Wettbewerb')
  await visible('Ankertexte')
  await page.screenshot({ path: shots + 'start-hell.png', fullPage: true })
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'backlinks home ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: shots + 'start-dunkel.png', fullPage: true })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  await page.emulateMedia({ colorScheme: 'light' })

  // A figure cell switches the chart.
  await page
    .getByRole('button', { name: /^Backlinks\s/ })
    .first()
    .click()
  await page
    .getByRole('button', { name: /^Backlinks\s/ })
    .first()
    .and(page.locator('[aria-pressed="true"]'))
    .waitFor()

  // Lists: server sort, filters in the address, real pages, selection.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=links')
  await visible('Verlinkende Seite')
  await page.getByRole('button', { name: /^Neu/ }).first().click()
  await page.waitForURL(/filter=new/)
  await page.getByRole('button', { name: /^Alle/ }).first().click()
  await page
    .getByRole('navigation', { name: 'Seiten der Tabelle' })
    .getByRole('button', { name: 'Seite 2' })
    .click()
  await page.waitForURL(/page=2/)
  await page.getByRole('checkbox', { name: 'Alle Zeilen dieser Seite auswählen' }).check()
  await page
    .getByText(/ausgewählt$/)
    .first()
    .waitFor()
  await page.screenshot({ path: shots + 'tabelle-links-hell.png', fullPage: true })
  await page.keyboard.press('Escape')
  await page.locator('.bl2-two').first().click()
  await dialog.getByText('Verlinkte Seite').waitFor()
  await dialog.getByText('Zuerst gesehen').waitFor()
  await page.screenshot({ path: shots + 'modal-link-hell.png' })
  await page.keyboard.press('Escape')

  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains&filter=lost')
  await page.locator('.bl2-cell-link').first().click()
  await dialog.getByText('Verweisende Domain').waitFor()
  await page.screenshot({ path: shots + 'modal-domain-hell.png' })
  await page.keyboard.press('Escape')

  // Purchase: from 0,10 € a person confirms the fetch, one line per part.
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + other)
  await visible('Quellen für den Abruf')
  await page
    .getByRole('button', { name: /^Abrufen · / })
    .first()
    .click()
  await dialog.getByRole('columnheader', { name: 'Baustein' }).waitFor()
  await dialog.getByText('Linkprofil').waitFor()
  assert.equal(await dialog.getByText('Wettbewerber').count(), 0)
  assert.equal(await dialog.locator('tbody tr').count(), 4)
  await page.screenshot({ path: shots + 'kauf-modal-hell.png' })
  await dialog.getByRole('button', { name: /^Für .* abrufen$/ }).click()
  await page.getByRole('button', { name: 'Wird abgerufen …' }).first().waitFor()

  // A refused purchase names what blocks it: here no running order, so the spent budget.
  // The answer keeps the release headers of a real one, only its result is the refusal.
  await page.route('**/buy-market', async (route) => {
    const real = await page.request.get(site.origin + '/api/v1/dashboard')
    await route.fulfill({
      status: 429,
      headers: { ...real.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'limit_reached', requestId: crypto.randomUUID() }),
    })
  })
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blDomain=zweite.example')
  await page
    .getByRole('button', { name: /^Abrufen · / })
    .first()
    .click()
  await dialog.getByRole('button', { name: /^Für .* abrufen$/ }).click()
  await dialog.getByText(/Das Tages- oder Monatsbudget reicht/).waitFor()
  await dialog.getByRole('button', { name: 'Grenzen unter Guthaben' }).waitFor()
  await page.screenshot({ path: shots + 'limit-hell.png' })
  await page.unroute('**/buy-market')
  p.clean()
})
