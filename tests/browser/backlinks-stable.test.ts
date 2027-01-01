// The backlink overview keeps its frame while the parts of a fetch arrive: the figures, the
// chart, the gained and lost bars, the line below them and the strength hold their place, so
// nothing above or beside them moves (docs/backlinks.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

const late = (title: string) =>
  title === 'Tagesverlauf' || title === 'Neu und verloren' || title.startsWith('Linkverlauf ')
const parts = [
  '.ln-cols.lead',
  '.ln-cols.lead > :first-child',
  '.ln-cols.lead > :last-child',
  '.bl2-chart',
  '.bl2-cells',
  '.bl2-course',
  '.bl2-score',
  '.ln-course-foot',
  '.ln-cols.three',
]

await test('backlink situation: parts arriving during a fetch never shift the layout', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, visible } = p
  const { ws, own, confirmRivals } = await backlinkWorkspace(p)
  const rivals = ['gartenwelt.example', 'rosenhof.example', 'beetfreunde.example']
  await confirmRivals(rivals)
  await page.setViewportSize({ width: 1440, height: 940 })

  // Parts other areas brought in stay a hint until this page fetched on its own.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t === 'Linkprofil',
    opened: false,
  })
  const address = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain
  await page.goto(address)
  await visible('Wer verlinkt ' + own.domain + '?')
  assert.equal(await page.locator('.bl2-course').count(), 0)

  // The page's own fetch: monthly values first. The server names what is still on its way, so
  // the page asks again until nothing runs any more.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { only: () => false })
  const running = new Set(['overview', 'links', 'competition'])
  await page.route('**/backlinks/prices', async (route) => {
    const response = await route.fetch()
    const prices = BacklinkPrices.parse(await response.json())
    const packages = prices.packages?.map((pack) => {
      if (!running.has(pack.id)) return pack
      const parts = pack.parts.map((part) => ({ ...part, running: true }))
      return { ...pack, running: true, selected: false, parts }
    })
    await route.fulfill({ response, json: { ...prices, packages } }).catch(() => undefined)
  })
  await page.reload()
  await page.locator('.bl2-course').waitFor()
  await page.locator('.ln-cols.three').waitFor()
  const boxes = () =>
    page.evaluate(
      (list) =>
        list.map((selector) => {
          const box = document.querySelector(selector)?.getBoundingClientRect()
          return [
            selector,
            box ? Math.round(box.top + window.scrollY) : null,
            box ? Math.round(box.height) : null,
          ]
        }),
      parts,
    )
  // Exact, not rounded: a fraction of a pixel moves everything below it.
  const chart = () =>
    page.locator('.bl2-chart').evaluate((element) => element.getBoundingClientRect().height)
  const empty = await chart()
  const before = await boxes()
  assert.ok(
    before.every(([, top]) => top !== null),
    JSON.stringify(before),
  )

  // Every 100 ms: which headings stand where. Nothing new may show up above the
  // situation and no heading may move while the parts arrive one after another.
  const frames: string[][] = []
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      frames.push(
        await page.evaluate(() =>
          [...document.querySelectorAll('.trail h1, main h2')].flatMap((h) => {
            const box = h.getBoundingClientRect()
            return box.height ? [h.textContent?.trim() + '@' + Math.round(box.top + window.scrollY)] : []
          }),
        ),
      )
      await page.waitForTimeout(100)
    }
  })()
  const first = await page.evaluate(() =>
    [...document.querySelectorAll('.trail h1, main h2')].flatMap((h) => {
      const box = h.getBoundingClientRect()
      return box.height ? [h.textContent?.trim() + '@' + Math.round(box.top + window.scrollY)] : []
    }),
  )
  // Referring domains, anchors, pages and monthly history first, then the daily
  // trend with gained and lost, then the competitor histories.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => !late(t) && t !== 'Linkprofil',
  })
  running.delete('links')
  const fresh = page.getByRole('region', { name: 'Neu und verloren' })
  await fresh.getByRole('listitem').first().waitFor({ timeout: 30000 })
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t === 'Tagesverlauf' || t === 'Neu und verloren',
  })
  running.delete('overview')
  await page.locator('.bl2-bars-slot:not(.off)').waitFor({ timeout: 30000 })
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t.startsWith('Linkverlauf '),
  })
  running.delete('competition')
  await page.waitForTimeout(9000)
  sampling = false
  await sampler
  // No heading moves and none appears, from the top of the page to its last card.
  assert.ok(first.length > 4, JSON.stringify(first))
  const changed = frames.filter((frame) => frame.join('|') !== first.join('|'))
  // Sub-pixel rounding may differ by one pixel, nothing more.
  const after = await boxes()
  for (const [i, [name, top, height]] of before.entries()) {
    const [, nowTop, nowHeight] = after[i] ?? []
    assert.ok(
      Math.abs(Number(nowTop) - Number(top)) <= 1 && Math.abs(Number(nowHeight) - Number(height)) <= 1,
      name + ' moved: ' + JSON.stringify({ before, after }),
    )
  }
  assert.equal(await chart(), empty, 'chart height')
  assert.deepEqual(changed.slice(0, 3), [], 'headings moved or appeared: ' + JSON.stringify(first))
  // Saved daily parts are never offered for sale again.
  assert.equal(await page.getByText('Der Verlauf fehlt noch').count(), 0)
  assert.equal(await page.getByText('Links werden geholt').count(), 0)
  // No rating bubbles: a score speaks through the colour of its number.
  assert.equal(await page.locator('.bl2-status').count(), 0)
})
