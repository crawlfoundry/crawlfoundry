import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'
import { theme } from './ranking-fixture.ts'

const shots = '.agent-work/staging/browser/'

await test('opening the backlinks reads what is saved, orders nothing and never seems to fetch', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  await confirmRivals(rivals)
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { gaps: true })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    const orders = async () =>
      (await db.query<{ id: string }>('SELECT id FROM jobs.market_order')).rows.length
    const before = await orders()
    const asked: string[] = []
    page.on('request', (request) => {
      const [, action] = /\/backlinks\/([a-z/-]+)$/.exec(new URL(request.url()).pathname) ?? []
      if (action) asked.push(action)
    })
    // Prices come late, the page may not look like fetching meanwhile.
    await page.route('**/backlinks/prices', async (route) => {
      await new Promise((done) => setTimeout(done, 400))
      await route.fallback()
    })
    const start = site.origin + '/#/backlinks?site=' + ws
    const row = page.locator('.page-actions')
    const fetch = row.getByRole('button', { name: 'Daten holen' })
    const course = page.locator('.bl2-course')
    const places = () =>
      row.evaluate((element) =>
        [...element.querySelectorAll('.btn')].map((part) => {
          const { x, width } = part.getBoundingClientRect()
          return [Math.round(x), Math.round(width)]
        }),
      )
    for (let visit = 0; visit < 3; visit++) {
      const answered = page.waitForResponse('**/backlinks/prices')
      await page.goto(visit % 2 ? site.origin + '/#/settings' : start)
      if (visit % 2) await page.goto(start)
      else if (visit) await page.reload()
      await course.waitFor()
      await fetch.waitFor()
      const early = await places()
      assert.equal(await row.locator('.spin').count(), 0)
      await answered
      await row.locator('.btn[title*="Linkdaten vom"]').waitFor()
      assert.equal(await row.locator('.spin').count(), 0)
      assert.deepEqual(await places(), early)
    }
    // Not even a price was asked for in a binding way.
    assert.deepEqual(
      asked.filter((action) => /preview|buy/.test(action)),
      [],
    )
    assert.ok(asked.includes('view') && asked.includes('prices'))
    assert.equal(await orders(), before)
    assert.equal(await row.locator('.btn.primary').count(), 0)
    await page.screenshot({ path: shots + 'backlinks-ruhig.png' })

    // A part that failed is named at the button, once and without an order.
    let state: 'failed' | 'running' = 'failed'
    await page.route('**/backlinks/prices', async (route) => {
      const response = await route.fetch()
      const data = BacklinkPrices.parse(await response.json())
      const [first] = data.packages ?? []
      assert.ok(first)
      const [part] = first.parts
      assert.ok(part)
      if (state === 'running') {
        part.running = true
        first.running = true
      } else {
        part.failure = { reason: 'unreadable', at: Date.now() }
        part.state = 'stale'
        first.state = 'stale'
        first.selected = true
      }
      await route.fulfill({ response, json: data })
    })
    await page.goto(start)
    await page.reload()
    await row.locator('.btn[title*="Zuletzt nicht angekommen: Überblick"]').waitFor()
    await row.locator('.rk-runs-dot.amber').waitFor()
    assert.equal(await row.locator('.btn.primary').count(), 0)
    assert.equal(await course.getByRole('button', { name: 'Nochmal holen' }).count(), 0)
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, 'backlinks failed ' + width)
      await page.screenshot({ path: shots + 'backlinks-gescheitert-' + width + '.png' })
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await accessibility(page)
    await theme(page, true)
    await page.screenshot({ path: shots + 'backlinks-gescheitert-dunkel.png' })
    await theme(page, false)
    const quiet = await places()
    await fetch.click()
    await dialog.locator('.ln-pack').first().waitFor()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })

    // Only an order under way turns the wheel, in the same place.
    state = 'running'
    await page.reload()
    const running = row.getByRole('button', { name: 'Links werden geholt' })
    await running.waitFor()
    assert.equal(await running.isDisabled(), true)
    assert.deepEqual(await places(), quiet)
    await page.screenshot({ path: shots + 'backlinks-laeuft.png' })
    assert.equal(await orders(), before)
  } finally {
    await db.end()
  }
  p.clean()
})
