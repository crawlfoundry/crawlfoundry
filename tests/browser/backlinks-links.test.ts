import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import { Client } from 'pg'
import { BacklinkConsent, BacklinkPackageQuery } from '@crawlfoundry/contracts/agent/market-data'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

await test('a domain without its links offers them in its row, for one click', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  const asked: BacklinkPackageQuery[] = []
  const bought: { consent: z.infer<typeof BacklinkConsent>; quiet: string | undefined }[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/backlinks/preview'))
      asked.push(BacklinkPackageQuery.parse(request.postDataJSON()))
    if (request.url().endsWith('/backlinks/buy'))
      bought.push({
        consent: BacklinkConsent.parse(request.postDataJSON()),
        quiet: request.headers()['x-crawl-quiet-cents'],
      })
  })
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  const orders = async () =>
    (
      await db.query<{ state: string }>('SELECT state FROM jobs.market_order WHERE workspace_id=$1', [
        ws,
      ])
    ).rows.length
  try {
    await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains&blSize=%22100%22')
    const rows = page.locator('.ln-panel .ln-table tbody tr')
    const open = rows.filter({ has: page.getByRole('button', { name: /^Links holen · / }) })
    await open.first().waitFor()
    // The whole page asks for its prices once, not every row on its own.
    assert.equal(await rows.count(), 100)
    await verifyLayout(page, 'domains without their links')
    const before = await orders()
    const row = open.first()
    const domain = await row.locator('[data-row]').getAttribute('data-row')
    assert.ok(domain)
    const button = row.getByRole('button', { name: /^Links holen · / })
    const price = /(\d+),(\d\d)\s€/.exec(await button.innerText())
    assert.ok(price)
    const cents = Number(price[1]) * 100 + Number(price[2])
    assert.ok(cents > 0 && cents < 10)
    const reply = page.waitForResponse((r) => r.url().endsWith('/backlinks/buy'))
    await button.click()
    assert.equal((await reply).status(), 200)
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(asked, [{ domain: own.domain, packages: ['links'], referrer: domain }])
    assert.equal(bought.length, 1)
    assert.equal(bought[0]?.quiet, String(cents))
    assert.ok(bought[0].consent.maximumCents <= cents)
    // The click belongs to the button, so the row stays closed.
    assert.equal(await page.locator('.ln-side').count(), 0)
    assert.equal(await orders(), before + 1)
    const mine = rows.filter({ has: page.locator('[data-row="' + domain + '"]') })
    await mine.getByRole('button', { name: /^Links holen · / }).waitFor({ state: 'detached' })

    // The pane offers the same for the next domain.
    const next = open.first()
    const name = await next.locator('[data-row]').getAttribute('data-row')
    assert.ok(name && name !== domain)
    await next.locator('[data-row]').click()
    const side = page.locator('.ln-side')
    const second = page.waitForResponse((r) => r.url().endsWith('/backlinks/buy') && r.ok())
    const offered = side.getByRole('button', { name: /^Links holen · / })
    await offered.click()
    await second
    // The same order is never offered again while the prices still know the time before.
    assert.equal(await offered.count(), 0)
    // The simulated supplier knows no link of this domain and can deliver before the page
    // paints the running state. So the answer is certain, the state on the way is not.
    await side.getByText('Keine einzelnen Links gefunden').waitFor()
    assert.equal(await offered.count(), 0)
    assert.equal(asked.at(-1)?.referrer, name)
    assert.equal(await orders(), before + 2)
  } finally {
    await db.end()
  }
  p.clean()
})
