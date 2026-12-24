import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CheckAdopted,
  CheckEntry,
  CheckPage,
  CheckPageQuery,
} from '@crawlfoundry/contracts/domain-checks'
import { product } from './product.ts'

const day = '2026-12-20'
const domain = 'garten.example'
const number = 7
const info = {
  kind: 'linkReport',
  domain,
  date: day,
  market: { market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
  partial: false,
  source: 'Links',
  delivery: 'purchase',
}
const bodies = {
  linkTotals: { ...info, report: { type: 'linkTotals', rows: [{ links: 5, domains: 1 }] } },
  referrers: {
    ...info,
    report: { type: 'referrers', rows: [{ domain: 'wiese.example', links: 5 }] },
  },
}
const held = { day, rows: 1, total: 1, pages: 1, next: false }
const entry = CheckEntry.parse({
  number,
  kind: 'links',
  domain,
  market: 'global',
  state: 'complete',
  reason: null,
  asked: {},
  wanted: [
    { module: 'linkTotals', rows: 1 },
    { module: 'referrers', rows: 1 },
  ],
  simulated: true,
  createdAt: Date.parse(day),
  own: true,
  manages: true,
  figures: [{ rank: null, links: 5, domains: 1 }],
  modules: { linkTotals: held, referrers: held },
  cost: null,
})

await test('taking over a domain promises stored lists only and names what is missing', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, dialog, click, accept, visible, screens } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  // Only the check and the answer to taking it over are played.
  let stored = true
  await page.route(/\/checks\/entry$/, (route) => route.fulfill({ headers, json: entry }))
  await page.route(/\/checks\/page$/, (route) => {
    const { module } = CheckPageQuery.parse(route.request().postDataJSON())
    const body = module === 'linkTotals' || module === 'referrers' ? bodies[module] : undefined
    assert.ok(body)
    const json = CheckPage.parse({
      module,
      page: 1,
      day,
      rows: 1,
      total: 1,
      free: false,
      body: stored ? body : null,
      figures: null,
    })
    return route.fulfill({ headers, json })
  })
  await page.route(/\/adopt-check$/, (route) =>
    route.fulfill({
      headers,
      json: CheckAdopted.parse({
        workspaceId: site.fixture.a,
        copied: 1,
        present: 0,
        missing: [
          { module: 'referrers', reason: 'erased', rows: 2000 },
          { module: 'links', reason: 'expired', rows: 1000 },
          { module: 'anchors', reason: 'unproven', rows: 1000 },
        ],
      }),
    }),
  )
  const promise = dialog.getByText(/^Die geladenen Listen kommen kostenlos mit/)
  const save = dialog.getByRole('button', { name: 'Daten übernehmen', exact: true })
  const path = site.origin + '/o/studio-nord/checks/' + number

  await page.goto(path)
  await page.locator('.dc-stand').waitFor()
  await click('Domain übernehmen')
  await promise.waitFor()
  await save.click()
  await visible('Nicht alles wurde übernommen')
  for (const [reason, rows] of [
    ['Auf der Website gelöscht', '2.000'],
    ['Einzelne Zeilen nicht mehr gespeichert', '1.000'],
    ['Kein Kaufbeleg gefunden', '1.000'],
  ] as const) {
    const row = dialog.getByRole('row').filter({ hasText: reason })
    await row.getByRole('cell', { name: rows, exact: true }).waitFor()
  }
  // On a phone every word stays in one piece and nothing has to be scrolled sideways.
  await page.setViewportSize({ width: 375, height: 812 })
  const table = await dialog.locator('tbody').evaluate((element) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const torn: string[] = []
    while (texts.nextNode()) {
      const node = texts.currentNode
      for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(node, word.index)
        range.setEnd(node, word.index + word[0].length)
        if (range.getClientRects().length > 1) torn.push(word[0])
      }
    }
    const frame = element.closest('dialog')!.getBoundingClientRect()
    const own = element.closest('table')!.getBoundingClientRect()
    return { torn, inside: own.left >= frame.left && own.right <= frame.right }
  })
  assert.deepEqual(table, { torn: [], inside: true })
  await screens('domain-check-adopt-missing')
  await accept('Zur Website')
  await page.waitForURL(/\/backlinks/)

  // The figures outlive the lists. Then nothing comes along, but the domain can still be used.
  stored = false
  await page.goto(path)
  await visible('Die Einzeldaten sind gelöscht')
  await click('Domain übernehmen')
  await save.waitFor()
  assert.equal(await promise.count(), 0)
  p.clean()
})
