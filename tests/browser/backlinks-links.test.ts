import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { z } from 'zod'
import { Client } from 'pg'
import { BacklinkConsent, BacklinkPackageQuery } from '@crawlfoundry/contracts/agent/market-data'
import { CheckAdopted, CheckOffer, CheckRequest } from '@crawlfoundry/contracts/domain-checks'
import { BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { connectSearch } from '../db/index-fixture.ts'
import { result, searchOn, storeReport } from '../db/measured-fixture.ts'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { backlinkWorkspace, seedBacklinks } from './backlinks-seed.ts'

await test('a longer list uses the site budget, can be dismissed and is adopted only on request', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [], {
    long: true,
    only: (name) => name.startsWith('Lange Liste'),
  })
  let buys = 0
  let copies = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/checks/buy')) buys++
    if (request.url().endsWith('/adopt-check')) copies++
  })
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=links')
  const ask = page.getByRole('button', { name: 'Ganze Liste holen' })
  const confirm = dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/u })
  await ask.click()
  await confirm.waitFor()
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(buys, 0)
  const price = page.waitForResponse((response) => response.url().endsWith('/checks/quote'))
  await ask.click()
  const response = await price
  assert.deepEqual(CheckRequest.parse(response.request().postDataJSON()), {
    site: ws,
    check: { kind: 'links', domain: own.domain, modules: [{ module: 'links', rows: 3000 }] },
  })
  const offer = CheckOffer.parse(await response.json())
  assert.equal(offer.state, 'offer')
  assert.ok(offer.cents > 0)
  const buy = page.waitForRequest((request) => request.url().endsWith('/checks/buy'))
  await confirm.click()
  const { id, priceVersion, maximumCents } = offer.quote
  assert.deepEqual((await buy).postDataJSON(), { id, priceVersion, maximumCents })
  const take = dialog.getByRole('button', { name: 'Daten übernehmen' })
  await take.waitFor({ timeout: 90_000 })
  assert.equal(copies, 0)
  const adoption = page.waitForResponse((r) => r.url().endsWith('/' + ws + '/adopt-check'))
  await take.click()
  const saved = CheckAdopted.parse(await (await adoption).json())
  assert.ok(saved.copied > 0)
  assert.equal(saved.workspaceId, ws)
  assert.deepEqual([buys, copies], [1, 1])
  p.clean()
})

await test('the disavow download needs a fresh export decision after the warning', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains')
  const row = page.locator('.ln-panel .ln-table tbody tr').first()
  await row.getByRole('checkbox').check()
  const domain = await row.locator('[data-row]').first().getAttribute('data-row')
  assert.ok(domain)
  const picked = page.getByRole('region', { name: 'Auswahl' })
  let checks = 0
  let downloads = 0
  page.on('download', () => downloads++)
  await page.route('**/domain-profile/export', async (route) => {
    checks++
    assert.partialDeepStrictEqual(route.request().postDataJSON(), {
      kind: 'backlinks',
      table: 'domains',
      domain: own.domain,
    })
    await route.fulfill({ response: await route.fetch(), json: { allowed: checks === 2 } })
  })
  const save = async () => {
    const name = 'Disavow-Datei'
    const action = picked.getByRole('button', { name })
    if (await action.isVisible()) await action.click()
    else {
      await picked.getByRole('button', { name: 'Mehr' }).click()
      await picked.getByRole('menuitem', { name }).click()
    }
    await dialog.getByText(/manuellen Maßnahme.*ersetzt/).waitFor()
    await dialog.getByRole('button', { name }).click()
  }
  await save()
  await page.getByRole('alert').first().waitFor()
  assert.equal(downloads, 0)
  const file = page.waitForEvent('download')
  await save()
  const download = await file
  assert.equal(download.suggestedFilename(), 'disavow.txt')
  assert.equal(await readFile(await download.path(), 'utf8'), 'domain:' + domain + '\n')
  assert.deepEqual([checks, downloads], [2, 1])
  p.clean()
})

await test('5,000 long search addresses stay out of the backlink request', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true, open: false })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  const admin = new Client({ connectionString: site.urls.migrate })
  const system = { admin, epoch: site.epoch }
  const keys = Array.from({ length: 5000 }, (_, i) => own.domain + '/' + 'a'.repeat(500) + i)
  const report = searchOn(own.domain)
  report.groups.page = keys.map((key) => result('https://' + key, [1, 2, 3]))
  await admin.connect()
  try {
    const source = await connectSearch(system, own.workspaceId, site.fixture.owner.subject)
    await storeReport(system, source, report)
  } finally {
    await admin.end()
  }
  const reply = page.waitForResponse((r) => r.url().endsWith('/backlinks/view'))
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains')
  const response = await reply
  assert.equal(response.status(), 200)
  assert.deepEqual(response.request().postDataJSON(), {
    domain: own.domain,
    span: 30,
    clicked: 'stored',
  })
  assert.deepEqual(BacklinkView.parse(await response.json()).unlinked, keys)
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  await rows.nth(9).waitFor()
  const first = await rows.first().locator('[data-row]').first().getAttribute('data-row')
  assert.ok(first)
  const height = await rows.first().evaluate((row) => row.closest('table')!.offsetHeight)
  const pending = page.waitForRequest(
    (request) =>
      request.url().endsWith('/backlinks/table') &&
      (request.postDataJSON() as { page?: number }).page === 2,
  )
  const release = Promise.withResolvers<void>()
  await page.route('**/backlinks/table', async (route) => {
    if ((route.request().postDataJSON() as { page?: number }).page === 2) await release.promise
    await route.continue()
  })
  await page.locator('.ln-list-foot').getByRole('button', { name: 'Nächste Seite' }).click()
  await pending
  try {
    assert.equal(await rows.count(), 10)
    assert.equal(await rows.first().locator('[data-row]').first().getAttribute('data-row'), first)
    assert.equal(await rows.first().evaluate((row) => row.closest('table')!.offsetHeight), height)
  } finally {
    release.resolve()
  }
  await rows.locator('[data-row="' + first + '"]').waitFor({ state: 'detached' })
  await rows.nth(9).waitFor()
  p.clean()
})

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

await test('the selection retains lost domains beyond twenty and names a partial check', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [], { large: true })
  const start = site.origin + '/#/backlinks?site=' + ws + '&blTable=domains'
  await page.goto(start + '&filter=lost&blSize=%2225%22')
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  await rows.nth(24).waitFor()
  await page.getByRole('checkbox', { name: 'Alle Zeilen dieser Seite auswählen' }).check()
  const picked = page.getByRole('region', { name: 'Auswahl' })
  const domains = await rows
    .locator('[data-row]')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-row')))
  assert.equal(domains.length, 25)
  const tasks = page.waitForResponse((r) => r.url().endsWith('/backlinks/tasks/lost'))
  await picked.getByRole('button', { name: '20 Aufgaben anlegen' }).click()
  const opened = await tasks
  assert.equal(opened.status(), 200)
  assert.deepEqual(opened.request().postDataJSON(), { domains: domains.slice(0, 20) })
  await picked.getByText('5 ausgewählt', { exact: true }).first().waitFor()
  // The list is read again after the tasks were created. The five remaining boxes stay checked.
  for (let i = 20; i < 25; i++) await rows.nth(i).getByRole('checkbox', { checked: true }).waitFor()
  assert.equal(await rows.getByRole('checkbox', { checked: true }).count(), 5)
  assert.equal(await rows.nth(19).getByRole('checkbox').isChecked(), false)
  await page.goto(start)
  const many = rows.filter({ hasText: 'many.example' }).first()
  await many.getByRole('checkbox').check()
  await page.route('**/backlinks/verify', async (route) => {
    const response = await route.fetch({
      url: route
        .request()
        .url()
        .replace(/verify$/, 'verifications'),
      postData: '{}',
    })
    await route.fulfill({
      response,
      json: {
        workspaceId: ws,
        check: {
          id: randomUUID(),
          domain: own.domain,
          day: '2026-01-01',
          state: 'running',
          createdAt: Date.now(),
          finishedAt: null,
          counts: { total: 100, open: 100, present: 0, changed: 0, gone: 0, unreachable: 0 },
        },
      },
    })
  })
  await picked
    .getByRole('button', { name: /prüfen/i })
    .first()
    .click()
  await page.getByText('100 von 105 Links werden geprüft').first().waitFor()
  p.clean()
})

await test('links to pages that are gone stand in their domain, with the way to a redirect', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, visible } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=domains')
  const rows = page.locator('.ln-panel .ln-table tbody tr')
  const dead = rows.filter({ hasText: /\d+ ohne Ziel/ })
  // The strip leads to the domains with such links and to no other.
  await page
    .locator('.ln-strip')
    .getByRole('button', { name: /^Ziel fehlt/ })
    .click()
  await page.waitForURL(/filter=broken/)
  await dead.first().waitFor()
  assert.equal(await rows.count(), await dead.count())
  await dead.first().locator('[data-row]').click()
  const end = page.locator('.ln-side .ln-dead')
  await end.getByRole('heading', { name: /führt ins Leere|führen ins Leere/ }).waitFor()
  await end.getByText('/alt/aktion-2023/').waitFor()
  await end.getByText('Seite nicht gefunden').waitFor()
  await p.screens('backlinks-dead')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await p.screens('backlinks-dead-dark')
  const made = page.waitForResponse((r) => r.url().endsWith('/tasks') && r.request().method() === 'POST')
  await end.getByRole('button', { name: 'Weiterleiten: /alt/aktion-2023/' }).click()
  assert.equal((await made).status(), 200)
  await visible('Aufgabe angelegt')
  p.clean()
})

await test('the fourth latest check keeps its verdict, failure reason and retry', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page } = p
  const { ws, own } = await backlinkWorkspace(p)
  await seedBacklinks(site.urls.migrate, ws, own.domain, [])
  await page.goto(site.origin + '/#/backlinks?site=' + ws + '&blTable=links')
  const rows = page.locator('.ln-table tbody tr')
  await rows.nth(3).waitFor()
  const links = await rows
    .locator('[data-row]')
    .evaluateAll((buttons) =>
      buttons.slice(0, 4).map((button) => button.getAttribute('data-row')!.split(' ')),
    )
  const checks = links.map((_, i) => ({
    id: randomUUID(),
    domain: own.domain,
    day: '2026-01-01',
    state: 'complete',
    createdAt: Date.now() - 1000 * (i + 1),
    finishedAt: Date.now(),
    counts: { total: 1, open: 0, present: 0, changed: 0, gone: 0, unreachable: 1 },
  }))
  const reads: string[] = []
  await page.route('**/backlinks/verifications', async (route) => {
    await route.fulfill({ response: await route.fetch(), json: { workspaceId: ws, checks } })
  })
  await page.route('**/backlinks/verification', async (route) => {
    const { id } = route.request().postDataJSON() as { id: string }
    const i = checks.findIndex((check) => check.id === id)
    reads.push(id)
    const [from, to] = links[i]!
    const response = await route.fetch({ url: route.request().url() + 's', postData: '{}' })
    await route.fulfill({
      response,
      json: {
        workspaceId: ws,
        check: checks[i],
        total: 1,
        nextCursor: null,
        rows: [
          {
            from,
            to,
            state: 'unreachable',
            reason: 'denied',
            status: null,
            changes: [],
            anchor: null,
            follow: null,
            now: null,
            checkedAt: Date.now(),
          },
        ],
      },
    })
  })
  await page.reload()
  await rows.nth(3).locator('.ln-verdict').waitFor()
  assert.ok(reads.includes(checks[3]!.id))
  await rows.nth(3).getByText('Gesperrt').first().waitFor()
  await rows.nth(3).getByRole('button', { name: 'Erneut prüfen' }).waitFor()
  p.clean()
})
