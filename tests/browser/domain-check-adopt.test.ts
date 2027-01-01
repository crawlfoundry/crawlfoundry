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

await test('AI checks show no matches and reserve wallet hints for confirmed releases', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { site, page, visible } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const base = { ...entry, market: 'DE|de', figures: [] }
  let check = CheckEntry.parse({
    ...base,
    kind: 'mentions',
    asked: { topic: 'Moose', rows: 100 },
    wanted: [{ module: 'storedAnswers' }],
    modules: { storedAnswers: { ...held, rows: 0, total: 0 } },
  })
  await page.route(/\/checks\/entry$/, (route) => route.fulfill({ headers, json: check }))
  await page.route(/\/checks\/page$/, (route) => {
    const { module } = CheckPageQuery.parse(route.request().postDataJSON())
    const stored = { type: 'storedAnswers', total: 0, rows: [] }
    const answer = { engine: 'gemini', answer: 'Garten.', sources: [], names: [], searches: [] }
    const body = module === 'storedAnswers' ? { kind: module, stored } : { kind: 'liveAnswer', answer }
    const rows = module === 'storedAnswers' ? 0 : 1
    const json = CheckPage.parse({
      module,
      page: 1,
      day,
      rows,
      total: rows,
      free: false,
      figures: null,
      body: { ...body, date: day, domain },
    })
    return route.fulfill({ headers, json })
  })
  const path = site.origin + '/o/studio-nord/checks/' + number
  await page.goto(path)
  await visible('Zu diesem Thema gibt es noch keine KI-Antworten')

  const questions = { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Wo?' }
  const hint = page.getByText('Nicht vom Guthaben abgebucht', { exact: true })
  for (const wallet of [false, true]) {
    check = CheckEntry.parse({
      ...base,
      kind: 'brand',
      state: 'partial',
      asked: { brand: 'Garten', engines: ['gemini'], facts: [], questions },
      wanted: [{ module: 'brandKnown' }, { module: 'brandTone' }],
      modules: { brandKnown: held },
      cost: { spentCents: 2, maximumCents: 8, ...(wallet && { missingUncharged: true }) },
    })
    await page.goto(path)
    await page.getByText('Keine Antwort erhalten', { exact: true }).first().waitFor()
    assert.equal((await hint.count()) > 0, wallet)
  }
  p.clean()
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
  assert.equal(await dialog.count(), 1)
  await dialog.getByRole('status').waitFor()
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

await test('export waits for every page and stays disabled after a load error', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: { manual: true } })
  const { page, site } = p
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const modules = { linkTotals: held, referrers: { ...held, rows: 2, total: 2, pages: 2 } }
  await page.route(/\/checks\/entry$/, (route) =>
    route.fulfill({ headers, json: { ...entry, modules } }),
  )
  const wait = Promise.withResolvers<void>()
  let fail = true
  await page.route(/\/checks\/page$/, async (route) => {
    const { module, page: at } = CheckPageQuery.parse(route.request().postDataJSON())
    if (at === 2 && fail) {
      await wait.promise
      fail = false
      return route.abort()
    }
    const body = module === 'linkTotals' ? bodies.linkTotals : bodies.referrers
    const json = CheckPage.parse({
      module,
      page: at,
      day,
      rows: 1,
      total: modules[module === 'linkTotals' ? 'linkTotals' : 'referrers'].total,
      free: false,
      body,
      figures: null,
    })
    return route.fulfill({ headers, json })
  })
  await page.goto(site.origin + '/o/studio-nord/checks/' + number)
  const save = page.getByRole('button', { name: 'Exportieren', exact: true })
  await save.waitFor()
  try {
    assert.ok(await save.isDisabled())
  } finally {
    wait.resolve()
  }
  const retry = page.getByRole('button', { name: /Erneut versuchen|Neu laden/u }).first()
  await retry.waitFor()
  assert.ok(await save.isDisabled())
  await retry.click()
  await page.locator('.dc-stand').filter({ hasText: 'Stand ' }).waitFor()
  await page.getByRole('button', { name: 'Exportieren', exact: true, disabled: false }).waitFor()
})
