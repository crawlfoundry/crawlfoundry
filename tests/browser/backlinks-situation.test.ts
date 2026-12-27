import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkOffer, BacklinkPurchased } from '@crawlfoundry/contracts/agent/market-data'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

await test('backlink situation: overview, lists that open beside the row, and a purchase with one confirmation', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const { ws, own, headers, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  await confirmRivals(rivals)
  // Another workspace never sees this situation.
  const foreign = await page.request.post(
    site.origin + '/api/v1/workspaces/' + site.fixture.b + '/backlinks/view',
    { headers, data: { domain: own.domain, span: 30 } },
  )
  assert.notEqual(foreign.status(), 200)

  // Another domain starts empty like the own one.
  const other = 'blumenhaus.example'
  const start = site.origin + '/#/backlinks?site=' + ws
  const fetch = page.getByRole('button', { name: 'Daten holen' })
  await page.goto(start + '&blDomain=' + other)
  await visible('Wer verlinkt ' + other + '?')
  await fetch.waitFor()
  await verifyLayout(page, 'backlinks empty')

  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  await page.goto(start)
  const course = page.locator('.bl2-course')
  await course.waitFor()
  await visible('Linkstärke')
  await visible('Nächste Schritte')
  await visible('Aus deinen Quellen')
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'backlinks overview ' + width)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await accessibility(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await verifyLayout(page, 'backlinks overview dark')
  await accessibility(page)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  await page.emulateMedia({ colorScheme: 'light' })

  // A figure cell switches the chart.
  const cell = course.getByRole('button', { name: /^Backlinks\s/ })
  await cell.click()
  await cell.and(page.locator('[aria-pressed="true"]')).waitFor()

  // Lists: the tiles filter, the head sorts on the server, everything stands in the address.
  const tab = (name: string) =>
    page.getByRole('navigation', { name: 'Backlinks' }).getByText(name, { exact: true }).click()
  await tab('Links')
  await page.waitForURL(/\/backlinks\/links/)
  const list = (name: string) =>
    page.getByRole('group', { name: 'Listen' }).getByRole('button', { name }).click()
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  const strip = page.getByRole('region', { name: 'Was die Liste ausmacht' })
  await list('Einzelne Links')
  await page.waitForURL(/table=links/)
  await strip.getByRole('button', { name: /^Neu/ }).click()
  await page.waitForURL(/filter=new/)
  await page.getByRole('button', { name: /^1 Filter/ }).click()
  await page.waitForURL((url) => !url.search.includes('filter='))
  await strip.getByRole('button', { name: /^Nofollow/ }).click()
  await page.waitForURL(/linktype=nofollow/)
  await strip.getByRole('button', { name: /^Nofollow/ }).click()
  await page.waitForURL((url) => !url.search.includes('linktype='))
  const pages = page.getByRole('navigation', { name: 'Seiten der Tabelle' })
  await pages.getByRole('button', { name: 'Seite 2' }).click()
  await page.waitForURL(/page=2/)
  await page.getByRole('checkbox', { name: 'Alle Zeilen dieser Seite auswählen' }).check()
  const picked = page.getByRole('region', { name: 'Auswahl' })
  await picked.getByText('10 ausgewählt').first().waitFor()
  await picked.getByRole('button', { name: 'Prüfen', exact: true }).waitFor()
  await accessibility(page)
  await picked.getByRole('button', { name: 'Schließen' }).click()
  await picked.waitFor({ state: 'detached' })

  // One hundred rows of a page and their order stay as quick to use as ten.
  await list('Domains')
  await page.locator('.ln-table').getByRole('button', { name: 'Nach Links sortieren' }).click()
  await page.waitForURL(/column=links/)
  await page.locator('.pager select').selectOption('100')
  await page.waitForURL(/limit=100/)
  await rows.nth(99).waitFor()
  const counts = (await rows.locator('.col-links').allInnerTexts()).map((text) =>
    Number(/\d[\d.]*/.exec(text)?.[0].replace('.', '')),
  )
  assert.deepEqual(
    counts,
    counts.toSorted((a, b) => b - a),
  )

  // A row opens beside the list. Closing brings back the whole table, its place and its order.
  const side = page.locator('.ln-side')
  const wide = await page.locator('.ln-table thead th').count()
  const row = rows.nth(60)
  // The trial scrolls the row to where the click will find it.
  await row.click({ trial: true })
  const name = await row.locator('[data-row]').getAttribute('data-row')
  assert.ok(name)
  const place = await page.evaluate(() => window.scrollY)
  assert.ok(place > 0)
  const top = async () => (await row.boundingBox())?.y ?? 0
  const before = await top()
  await row.click()
  await side.waitFor()
  await page.waitForURL((url) => url.searchParams.get('open') === name)
  assert.equal(await side.getAttribute('aria-label'), name)
  assert.equal(await page.getByRole('dialog').count(), 0, 'no window')
  assert.ok((await page.locator('.ln-table thead th').count()) < wide, 'the list keeps its main columns')
  // The opened row stays in view beside its list.
  assert.ok(Math.abs((await top()) - before) <= 12, 'the clicked row stays under the pointer')
  const seen = await side.boundingBox()
  assert.ok(seen && seen.y >= 0 && seen.y < 900 && seen.x > 500, JSON.stringify(seen))
  await verifyLayout(page, 'opened row')
  await accessibility(page)
  // Another row replaces it without a step of its own in the history.
  await rows.nth(61).click()
  await page.waitForURL((url) => url.searchParams.get('open') !== name)
  await page.keyboard.press('Escape')
  await side.waitFor({ state: 'detached' })
  await page.waitForURL(/column=links/)
  assert.match(page.url(), /limit=100/)
  assert.doesNotMatch(page.url(), /[?&]open=/)
  assert.equal(await page.locator('.ln-table thead th').count(), wide)
  assert.ok(
    Math.abs((await page.evaluate(() => window.scrollY)) - place) <= 2,
    'the page stays in place',
  )
  await row.click()
  await side.getByRole('button', { name: 'Schließen' }).click()
  await side.waitFor({ state: 'detached' })
  // "Back" of the browser closes it too.
  await row.click()
  await side.waitFor()
  await page.goBack()
  await side.waitFor({ state: 'detached' })
  assert.match(page.url(), /limit=100/)

  // A link names both sides. Its address opens the same row again.
  await list('Einzelne Links')
  await rows.first().click()
  await side.getByText('Zuerst gesehen').waitFor()
  await side.getByText('Weitere Links von').waitFor()
  await page.reload()
  await side.getByText('Zuerst gesehen').waitFor()
  // The same way for anchor texts and target pages.
  for (const table of ['Linktexte', 'Zielseiten']) {
    await list(table)
    await side.waitFor({ state: 'detached' })
    await rows.first().click()
    await side.locator('.ln-cards li').first().waitFor()
    await verifyLayout(page, 'opened ' + table)
  }
  await page.keyboard.press('Escape')

  // Lost domains can become a task, a domain can be remembered.
  await list('Domains')
  await strip.getByRole('button', { name: /^Verloren/ }).click()
  await page.waitForURL(/filter=lost/)
  await rows.first().click()
  await side.getByRole('button', { name: 'Merken' }).click()
  await side.getByRole('button', { name: 'Nicht mehr merken' }).waitFor()

  // Purchase: the server names the packages and their prices, one confirmation buys them.
  await page.goto(start + '&blDomain=' + other)
  await visible('Wer verlinkt ' + other + '?')
  await fetch.click()
  const packs = dialog.locator('.ln-pack')
  await packs.first().waitFor()
  const offered = page.waitForResponse((r) => r.url().endsWith('/backlinks/preview') && r.ok())
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  const offer = BacklinkOffer.parse(await (await offered).json())
  assert.equal(offer.state, 'ready')
  const buy = dialog.getByRole('button', { name: /^Holen · / })
  await buy.waitFor()
  const euro = (offer.maximumCents / 100).toFixed(2).replace('.', ',')
  assert.ok((await buy.innerText()).includes(euro))
  await verifyLayout(page, 'costs')
  await accessibility(page, 'dialog[open]')
  // The simulated supplier can deliver before the page paints the running state.
  // Hold the page's next read until that state was seen.
  const shown = Promise.withResolvers<void>()
  const view = '**/backlinks/view'
  await page.route(view, async (route) => {
    await shown.promise
    await route.continue().catch(() => undefined)
  })
  const receipt = page.waitForResponse((r) => r.url().endsWith('/backlinks/buy'))
  await buy.click()
  const sent = await receipt
  assert.equal(sent.status(), 200)
  // Exactly the shown orders under the shown limit.
  assert.partialDeepStrictEqual(sent.request().postDataJSON(), {
    confirmed: true,
    maximumCents: offer.maximumCents,
    orders: offer.orders,
  })
  assert.ok(BacklinkPurchased.parse(await sent.json()))
  try {
    await page.getByText('Links werden geholt').first().waitFor()
  } finally {
    shown.resolve()
  }
  await page.unroute(view)
  await dialog.waitFor({ state: 'detached' })

  // A refused purchase names what blocks it: here no running order, so the spent budget.
  // The answer keeps the release headers of a real one, only its result is the refusal.
  await page.route('**/backlinks/buy', async (route) => {
    const real = await page.request.get(site.origin + '/api/v1/dashboard')
    await route.fulfill({
      status: 409,
      headers: { ...real.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'limit_reached', requestId: crypto.randomUUID() }),
    })
  })
  await page.goto(start + '&blDomain=zweite.example')
  await visible('Wer verlinkt zweite.example?')
  await fetch.click()
  await packs.first().waitFor()
  await dialog.getByRole('button', { name: 'Weiter', exact: true }).click()
  await buy.click()
  await dialog.getByText(/Das Tages- oder Monatsbudget reicht/).waitFor()
  await dialog.getByRole('button', { name: 'Grenzen unter Guthaben' }).waitFor()
  await page.unroute('**/backlinks/buy')
  p.clean()
})
