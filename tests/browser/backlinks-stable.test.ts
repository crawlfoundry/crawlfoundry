// The backlink situation keeps its frame while the parts of a fetch arrive: the
// notice line, the scale, the gained and lost bars and the competitor chart hold
// their place, so nothing above or beside them moves (docs/backlinks.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { product } from './product.ts'
import { seedBacklinks } from './backlinks-seed.ts'

const late = (title: string) =>
  title === 'Tagesverlauf' || title === 'Neu und verloren' || title.startsWith('Linkverlauf ')
const parts = [
  '.bl3-pair',
  '.bl3-pair > :first-child',
  '.bl3-pair > :last-child',
  '.bl2-chart',
  '.bl2-cells',
  '.bl2-course',
  '.bl2-score',
  '.bl2-fill-slot',
  '.bl2-scale',
  '.bl2-rivals',
]

await test('backlink situation: parts arriving during a fetch never shift the layout', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, visible } = p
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
  await page.setViewportSize({ width: 1440, height: 940 })

  // Parts other areas brought in stay a hint until this page fetched on its own.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t === 'Linkprofil',
    opened: false,
  })
  const address = site.origin + '/#/backlinks?site=' + ws + '&blDomain=' + own.domain
  await page.goto(address)
  await page
    .getByText(/aus anderen Bereichen vor/)
    .first()
    .waitFor()
  assert.equal(await page.locator('.bl2-course').count(), 0)

  // The page's own fetch: monthly values first, a running wait polls for the rest.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, { only: () => false })
  await page.evaluate(
    (domain) =>
      sessionStorage.setItem(
        'cf-backlinks-wait:' + domain,
        JSON.stringify({ since: Date.now(), modules: ['linkDays', 'linkChanges'] }),
      ),
    own.domain,
  )
  await page.reload()
  await visible('Linkkarte')
  await page.locator('.bl2-course').waitFor()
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
          [...document.querySelectorAll('main h1, main h2')].flatMap((h) => {
            const box = h.getBoundingClientRect()
            return box.height ? [h.textContent?.trim() + '@' + Math.round(box.top + window.scrollY)] : []
          }),
        ),
      )
      await page.waitForTimeout(100)
    }
  })()
  const first = await page.evaluate(() =>
    [...document.querySelectorAll('main h1, main h2')].flatMap((h) => {
      const box = h.getBoundingClientRect()
      return box.height ? [h.textContent?.trim() + '@' + Math.round(box.top + window.scrollY)] : []
    }),
  )
  // Referring domains, anchors, pages and monthly history first, then the daily
  // trend with gained and lost, then the competitor histories.
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => !late(t) && t !== 'Linkprofil',
  })
  await page.getByRole('heading', { name: 'Ankertexte' }).waitFor({ timeout: 30000 })
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t === 'Tagesverlauf' || t === 'Neu und verloren',
  })
  await page.locator('.bl2-bars-slot:not(.off)').waitFor({ timeout: 30000 })
  await seedBacklinks(site.urls.migrate, ws, own.domain, rivals, {
    only: (t) => t.startsWith('Linkverlauf '),
  })
  await page.waitForTimeout(9000)
  sampling = false
  await sampler
  // Everything above the competitor row stays as it was: no heading
  // moves there and none appears. Cards further down may join as their parts arrive.
  const line = Number(first.find((h) => h.startsWith('Linkwachstum'))?.split('@')[1])
  assert.ok(line > 0, JSON.stringify(first))
  const top = (frame: string[]) => frame.filter((h) => Number(h.split('@')[1]) < line).join('|')
  const changed = frames.filter((frame) => top(frame) !== top(first))
  // Sub-pixel rounding may differ by one pixel, nothing more.
  const after = await boxes()
  for (const [i, [name, top, height]] of before.entries()) {
    const [, nowTop, nowHeight] = after[i] ?? []
    assert.ok(
      Math.abs(Number(nowTop) - Number(top)) <= 1 && Math.abs(Number(nowHeight) - Number(height)) <= 1,
      name + ' moved: ' + JSON.stringify({ before, after }),
    )
  }
  assert.deepEqual(changed.slice(0, 3), [], 'headings moved or appeared: ' + JSON.stringify(first))
  // Saved daily parts are never offered for sale again.
  assert.equal(await page.getByRole('button', { name: /Tagesverlauf abrufen/ }).count(), 0)
  assert.equal(await page.getByText(/Nur Monatswerte/).count(), 0)
  // No rating bubbles: a score speaks through the colour of its number.
  assert.equal(await page.locator('.bl2-status').count(), 0)
})
