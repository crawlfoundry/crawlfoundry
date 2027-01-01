// The defaults for new keywords in the settings of a website: every value is changed in its own
// line, the extra price stands beside it and somebody else's change never costs the input.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { MeasurePrice } from '@crawlfoundry/contracts/rankings'
import { Settings } from '@crawlfoundry/contracts/settings'
import { featureClient, ok } from '../features.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'

const shots = process.env.CF_SHOTS
async function looks(page: Page, name: string) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((mode) => (document.documentElement.dataset.theme = mode), theme)
      await verifyLayout(page, `${name} ${width} ${theme}`)
      if (!shots) continue
      await mkdir(shots, { recursive: true })
      await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` })
    }
  }
  await accessibility(page)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.setViewportSize({ width: 1440, height: 900 })
}

await test('defaults for new keywords are edited in their line and survive a change elsewhere', async () => {
  await using p = await product(undefined, undefined, undefined, {
    simulateKeywords: true,
    open: false,
  })
  const { page, context, site, click } = p
  const owner = await featureClient(site, 'owner')
  const read = async () => Settings.parse(await ok(await owner.call('settings')))
  const elsewhere = async (change: Partial<Settings['tracking']>) => {
    const { revision, tracking } = await read()
    await ok(await owner.call('settings', { revision, tracking: { ...tracking, ...change } }))
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${site.origin}/#/einstellungen?site=${site.fixture.a}&s=tracking`)
  await page.waitForURL((url) => url.pathname.endsWith('/w/garten-example/settings/tracking'))
  const root = page.locator('.site-settings')
  const line = (name: string) => root.getByRole('group', { name, exact: true })
  const form = (name: string) => root.getByRole('form', { name, exact: true })
  const save = (name: string) => form(name).getByRole('button', { name: 'Speichern' })
  await root.getByRole('heading', { name: 'Standard für neue Keywords' }).waitFor()
  await line('Gerät').getByText('Desktop').waitFor()
  await line('Ort').waitFor()
  await line('Suchtiefe').waitFor()
  await line('Ausschlusswörter').getByText('Keine').waitFor()
  await page.waitForLoadState('networkidle')
  await looks(page, 'vorgaben')

  // Editing happens in the line. The navigation, the head and the lines above stay.
  const still = steady(page, '.page-bar, .settings-nav, .site-settings .detail-row:first-child')
  await still('Suchtiefe', async () => {
    await click('Suchtiefe ändern')
    await form('Suchtiefe').waitFor()
  })
  const depth = form('Suchtiefe')
  assert.equal(await save('Suchtiefe').isDisabled(), true)
  const wide = await depth.evaluate((row) => row.getBoundingClientRect().height)
  // The sample tariff asks for one hundred results what ten cost, and by the page in between.
  await depth.getByRole('button', { name: 'Top 100' }).click()
  await depth.getByText('Kostet so viel wie Top 10.').waitFor()
  assert.equal(await depth.evaluate((row) => row.getBoundingClientRect().height), wide)
  await depth.getByRole('button', { name: 'Top 50' }).click()
  const priced = MeasurePrice.parse(
    await ok(await owner.call('rankings/measure/price', { count: 100, depth: 10 })),
  )
  const cents = (at: number) => priced.steps!.find((step) => step.depth === at)!.maximumCents
  const more = ((cents(50) - cents(10)) / 100).toFixed(2).replace('.', ',')
  assert.ok(cents(50) > cents(10))
  await depth.getByText(new RegExp(`^${more}\\s€ mehr je 100 Keywords als Top 10$`)).waitFor()
  assert.equal(await depth.evaluate((row) => row.getBoundingClientRect().height), wide)
  await looks(page, 'vorgaben-bearbeiten')
  // A second line opens beside the first, whose choice waits.
  await click('Gerät ändern')
  await form('Gerät').getByRole('button', { name: 'Beide' }).click()
  await form('Gerät')
    .getByText(/€ mehr je 100 Keywords als mit einem Gerät/)
    .waitFor()
  await save('Gerät').click()
  // The choices of the open line carry the same words as its value.
  await form('Gerät').waitFor({ state: 'hidden' })
  await line('Gerät').getByText('Beide').waitFor()
  await line('Gerät')
    .getByText(/€ mehr je 100 Keywords/)
    .waitFor()
  await save('Suchtiefe').click()
  await form('Suchtiefe').waitFor({ state: 'hidden' })
  await line('Suchtiefe').getByText('Top 50').waitFor()
  assert.deepEqual([(await read()).tracking.device, (await read()).tracking.depth], ['both', 50])

  // A place needs its region and country, else a measurement would fail later.
  await click('Ort ändern')
  await form('Ort').getByLabel('Ort').fill('Köln')
  assert.equal(await save('Ort').isDisabled(), true)
  await form('Ort').getByLabel('Ort').fill('Köln, Nordrhein-Westfalen, Deutschland')

  // Meanwhile somebody else changes the same place. The input stays, the new value is named.
  await elsewhere({ place: 'Bonn,Nordrhein-Westfalen,Deutschland' })
  await save('Ort').click()
  await form('Ort')
    .getByText('Jemand hat diese Vorgaben inzwischen geändert.', { exact: false })
    .waitFor()
  await form('Ort').getByText('Bonn, Nordrhein-Westfalen, Deutschland').waitFor()
  assert.equal(
    await form('Ort').getByLabel('Ort').inputValue(),
    'Köln, Nordrhein-Westfalen, Deutschland',
  )
  await looks(page, 'vorgaben-konflikt')
  await save('Ort').click()
  await line('Ort').getByText('Köln, Nordrhein-Westfalen, Deutschland').waitFor()
  // Only the device and the depth cost more. Their prices stay while the change is stored.
  assert.equal(await root.getByText(/€ mehr je 100 Keywords/).count(), 2)
  assert.equal((await read()).tracking.place, 'Köln,Nordrhein-Westfalen,Deutschland')

  await click('Ausschlusswörter ändern')
  const words = form('Ausschlusswörter')
  const typed = words.getByLabel('Wort eingeben')
  for (const word of ['gratis', 'kostenlos']) {
    await typed.fill(word)
    await typed.press('Enter')
  }
  await typed.fill('!!!')
  await words.getByText(/„!!!“ kann nie passen/).waitFor()
  assert.equal(await save('Ausschlusswörter').isDisabled(), true)
  await typed.fill('job')
  await words.getByText('3 von 100 Wörtern').waitFor()
  await words.getByRole('button', { name: 'kostenlos entfernen' }).click()
  await looks(page, 'vorgaben-woerter')
  await save('Ausschlusswörter').click()
  await line('Ausschlusswörter').getByText('gratis, job').waitFor()
  assert.deepEqual((await read()).tracking.excludeTerms, ['gratis', 'job'])
  await page.reload()
  await line('Ausschlusswörter').getByText('gratis, job').waitFor()

  // Whoever only reads sees the values without a pencil or a price request.
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.reload()
  await line('Suchtiefe').getByText('Top 50').waitFor()
  assert.equal(await root.getByRole('button', { name: /ändern$/ }).count(), 0)
  await page.waitForLoadState('networkidle')
  await looks(page, 'vorgaben-lesen')
  p.clean()
})
