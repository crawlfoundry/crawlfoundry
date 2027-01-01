import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { accessibility, windowEverywhere } from './checks.ts'
import { product } from './product.ts'
import { seedProfiles } from './domain-view-seed.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

const all = {
  ranked: 1,
  totals: 1,
  history: 1,
  pages: 1,
  rivals: 1,
  gap: 1,
  linkTotals: 1,
  anchors: 1,
  referrers: 1,
  linkPages: 1,
  linkHistory: 1,
}
const seen = ['rosenhof.example', 'beetfreunde.example', 'pflanzenmarkt.example', 'saatgut-shop.example']
const ordinary = (text: string) => text.replaceAll('\u00a0', ' ')
const address = (origin: string, workspace: string, term = '') =>
  `${origin}/#/domain?site=${workspace}&kwMarket=DE&kwLanguage=de&kwDevice=desktop${term && '&term=' + term}`

// The button in the head of the page. The title names the domain itself.
const globe = (page: Page) => page.getByRole('button', { name: 'Domain und Markt wählen', exact: true })

// The same frame in every state, so nothing jumps while a person types.
async function frame(page: Page) {
  const box = await page.locator('dialog[open]').boundingBox()
  assert.ok(box)
  return [box.width, box.height].map(Math.round)
}

async function setup() {
  const p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { site, page } = p
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  await seedProfiles(site.urls.migrate, ws, [
    { domain: own.domain, scale: 1, seed: 7, ages: all, opened: ['domainOverview'], rivals: seen },
    ...seen.map((domain, i) => ({
      domain,
      scale: 1.4 - i * 0.2,
      seed: 20 + i,
      ages: i === 0 ? all : { totals: 3, history: 3, ranked: 4 },
      opened: ['domainOverview' as const],
      rivals: [own.domain],
    })),
  ])
  const open = async (term?: string) => {
    await page.goto(address(site.origin, ws, term))
    await globe(page).click()
    await page.getByRole('dialog', { name: 'Domain ansehen' }).waitFor()
  }
  return { p, ws, own, open }
}

await test('a domain is found in the list, previewed and opened for free', async () => {
  const { p, own, open } = await setup()
  await using held = p
  const { page, dialog } = held
  const field = dialog.getByRole('searchbox', { name: 'Domain, Ordner oder Seite' })
  // Looking at a domain with saved data puts it on the list of the person, without a second click.
  await open()
  for (const domain of seen) {
    await field.fill(domain)
    await dialog.locator('.dw-parts li[data-there]').first().waitFor()
    await dialog.getByRole('button', { name: 'Ansehen', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.dv-body .dv-card').first().waitFor()
    await globe(page).click()
  }
  await page.keyboard.press('Escape')
  await open()
  assert.equal(await field.inputValue(), own.domain)
  assert.ok(await field.evaluate((input) => input === document.activeElement))
  await dialog.getByRole('heading', { name: 'Deine Websites' }).waitFor()
  await dialog.getByRole('heading', { name: 'Zuletzt angesehen' }).waitFor()
  await dialog.getByText('Alles da, kostet nichts.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Rest holen' }).count(), 0)
  await accessibility(page)
  await windowEverywhere(page, 'domain-start')
  const size = await frame(page)

  // The arrows lead from the field into the list and back.
  await field.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  assert.ok(await field.evaluate((input) => input === document.activeElement))

  // A partly saved domain names what is missing and what that costs at most.
  await dialog.getByRole('button', { name: seen[1]! }).click()
  await dialog.getByRole('button', { name: 'Rest holen' }).waitFor()
  assert.match(
    ordinary(await dialog.locator('.win-foot').innerText()),
    /\d von 5 fehlen, höchstens \d+,\d\d €/,
  )
  assert.deepEqual(await frame(page), size)
  await windowEverywhere(page, 'domain-teilweise')
  await dialog.getByRole('button', { name: 'Ansehen', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForURL(new RegExp(seen[1]!.replace('.', '\\.')))
  await page.getByRole('heading', { level: 1, name: seen[1]! }).waitFor()

  // Typing narrows the list. A word that fits nothing keeps the suggestions and explains itself.
  await open()
  await field.fill('saat')
  await dialog.getByText('Wähle eine Domain aus der Liste oder tippe sie ganz ein.').waitFor()
  assert.equal(await dialog.locator('.dw-pick').count(), 1)
  assert.equal(await dialog.getByRole('button', { name: 'Ansehen', exact: true }).isDisabled(), true)
  assert.deepEqual(await frame(page), size)
  await windowEverywhere(page, 'domain-suche')
  await field.fill('xn--a.de')
  await dialog.getByText('Das ist keine Website').waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Ansehen', exact: true }).isDisabled())
  await field.fill('gibt es nicht')
  await dialog.getByText('Das ist keine Website').waitFor()
  assert.ok((await dialog.locator('.dw-pick').count()) > 1)
  await windowEverywhere(page, 'domain-stumm')
  await field.fill('')
  await dialog.getByText('Welche Domain?').waitFor()
  // A folder keeps the domain and offers its scope.
  await field.fill(`https://${seen[0]}/shop/?ref=1`)
  await dialog.getByText('Parameter und Anker zählen nicht mit.').waitFor()
  await dialog.getByRole('combobox', { name: 'Umfang' }).selectOption('folder')
  await windowEverywhere(page, 'domain-ordner')
  await field.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.match(page.url(), /shop/)
  // Enter right after typing waits for the check and goes on by itself.
  await open()
  await field.fill(seen[2]!)
  await field.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { level: 1, name: seen[2]! }).waitFor()
  // Escape empties what was typed, then it gives the focus back to the button in the head.
  await open()
  await field.fill('saat')
  await page.keyboard.press('Escape')
  assert.equal(await field.inputValue(), '')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await globe(page).evaluate((button) => button === document.activeElement))
  p.clean()
})

await test('fetching the rest is a page of the same window with every price', async () => {
  const { p, open, ws } = await setup()
  await using held = p
  const { page, dialog, site } = held
  const api = site.origin + '/api/v1/workspaces/' + ws
  const orders: string[] = []
  page.on('request', (request) => {
    if (request.url() === api + '/documents/buy-market') orders.push(request.postData() ?? '')
  })
  await open()
  const field = dialog.getByRole('searchbox')
  await field.fill('ganz-neu.example')
  const fetch = dialog.getByRole('button', { name: 'Daten holen', exact: true })
  await fetch.waitFor()
  assert.match(ordinary(await dialog.locator('.win-foot').innerText()), /Neu, höchstens \d+,\d\d €/)
  await windowEverywhere(page, 'domain-neu')
  const size = await frame(page)
  await page.route('**/documents/quote-market', (route) => route.abort(), { times: 1 })
  await field.press('Enter')
  const page2 = page.getByRole('dialog', { name: 'Daten holen' })
  const retry = page2.getByRole('button', { name: 'Preis kostenlos erneut prüfen' })
  await retry.waitFor()
  assert.ok(await page2.locator('.dv-order-window .win-foot .btn.primary').isDisabled())
  assert.equal(orders.length, 0)
  await retry.click()
  const sum = page2.locator('.dv-order-sum strong').last()
  await sum.filter({ hasText: /€/ }).waitFor()
  assert.deepEqual(await frame(page), size)
  assert.equal(await page.locator('dialog[open]').count(), 1)
  await page2.getByText('ganz-neu.example', { exact: true }).last().waitFor()
  for (const name of ['Rankende Keywords', 'Kennzahlen', 'Monatsverlauf', 'Linkprofil', 'Ankertexte'])
    assert.ok(await page2.getByRole('checkbox', { name, exact: true }).isChecked(), name)
  await windowEverywhere(page, 'domain-kosten')
  for (const fact of ['Zahler', 'Aktuell verfügbar', 'Preis gültig bis'])
    await page2.getByText(fact, { exact: true }).waitFor()
  await accessibility(page)
  // Less chosen costs less, and the button names the new sum.
  const before = await sum.innerText()
  await page2.getByRole('checkbox', { name: 'Ankertexte', exact: true }).uncheck()
  await sum.filter({ hasNotText: before }).filter({ hasText: /€/ }).waitFor()
  assert.equal(
    ordinary(await page2.locator('.dv-order-window .win-foot .btn.primary').innerText()),
    ordinary('Holen · höchstens ' + (await sum.innerText())),
  )
  // Escape goes one page back, to the button it came from, with the typed domain still there.
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Domain ansehen' }).waitFor()
  assert.equal(await field.inputValue(), 'ganz-neu.example')
  assert.equal(orders.length, 0)
  await fetch.click()
  await sum.filter({ hasText: /€/ }).waitFor()
  await page2.getByRole('button', { name: /^Holen · höchstens / }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(orders.length > 1)
  await page.waitForURL(/ganz-neu\.example/)
  p.clean()
})

await test('without the server the window says so in place and still opens the domain', async () => {
  const { p, ws } = await setup()
  await using held = p
  const { page, dialog, site } = held
  const api = site.origin + '/api/v1/workspaces/' + ws
  await page.goto(address(site.origin, ws))
  await page.locator('.dv-body .dv-card').first().waitFor()
  let broken = true
  await page.route(api + '/domain-profile/status', (route) =>
    broken ? route.abort() : route.continue(),
  )
  await page.route(api + '/domain-profile/recent', (route) => route.abort())
  await globe(page).click()
  const field = dialog.getByRole('searchbox')
  await dialog.getByText(/^Zuletzt angesehene Domains sind gerade nicht da/).waitFor()
  await field.fill('ganz-neu.example')
  await dialog.getByText('Der Stand lässt sich nicht laden').waitFor()
  await dialog.getByText('Ansehen geht trotzdem und kostet nichts.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Ansehen', exact: true }).isEnabled(), true)
  await windowEverywhere(page, 'domain-fehler')
  broken = false
  await dialog.getByRole('button', { name: 'Erneut versuchen' }).click()
  await dialog.getByRole('button', { name: 'Daten holen', exact: true }).waitFor()
})

await test('link profiles show their strength, one can be removed and nothing is sold', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await seedBacklinks(site.urls.migrate, ws, seen[0]!, [])
  const open = async () => {
    await page.goto(site.origin + '/#/backlinks?site=' + ws)
    await page.getByRole('button', { name: 'Andere Domain ansehen', exact: true }).click()
    await dialog.waitFor()
  }
  await open()
  const pick = dialog.locator('.dw-pick').filter({ hasText: seen[0]! })
  await pick.click()
  await dialog.locator('.dw-who').getByText(seen[0]!, { exact: true }).waitFor()
  await dialog.locator('.dw-parts li[data-there]').first().waitFor()
  assert.equal(await dialog.getByRole('button', { name: /holen$/ }).count(), 0)
  await windowEverywhere(page, 'domain-links')
  await accessibility(page)
  // The bin stands beside the row and takes this one state away.
  const bin = dialog.getByRole('button', { name: /^Prüfung von rosenhof\.example am .+ löschen$/ })
  const name = (await bin.first().getAttribute('aria-label')) ?? ''
  await bin.first().click()
  await dialog.getByRole('button', { name, exact: true }).waitFor({ state: 'detached' })
  p.clean()
})

await test('who may only read looks at saved domains and is not offered a purchase', async () => {
  const { p, open } = await setup()
  await using held = p
  const { page, dialog, site } = held
  const signed = await page.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(signed.status(), 200)
  await open()
  const field = dialog.getByRole('searchbox')
  await field.fill(seen[1]!)
  await dialog.locator('.dw-parts li[data-there]').first().waitFor()
  await dialog.getByText('Ansehen kostet nichts.').waitFor()
  assert.equal(await dialog.getByRole('button', { name: /holen$/ }).count(), 0)
  await windowEverywhere(page, 'domain-lesen')
  await field.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { level: 1, name: seen[1]! }).waitFor()
})
