import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Permission } from '@crawlfoundry/contracts/organization'
import { Client } from 'pg'
import { serveBundle } from './bundle.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { answerSpending, dayAgo, sampleSpending, spendingAnswers, type Spend } from './funds-fixture.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

async function open(money = { wallet: false, supplier: true }) {
  const t = await product()
  const { page, site, context } = t
  const { org, a, b } = site.fixture
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const sites = [a, b].map((id) => {
    const found = data.sites.find((row) => row.workspaceId === id)
    assert.ok(found)
    return { workspaceId: id, domain: found.domain }
  })
  let answers = spendingAnswers(org, money, sampleSpending(sites, money))
  const requests = await answerSpending(context, page, () => answers)
  const jobs = page.locator('.fd-jobs')
  return {
    ...t,
    org,
    sites,
    requests,
    jobs,
    sum: jobs.getByRole('status'),
    main: page.locator('main'),
    current: () => answers,
    use: (next: typeof money, list: Spend[]) => {
      answers = spendingAnswers(org, next, list)
    },
    goto: async (query = '') => {
      await page.goto(site.origin + '/#/org/guthaben?org=' + org + query)
    },
  }
}
const nothing: Spend[] = []

await test('a day, a tool, a website and the undelivered costs each filter the jobs below', async () => {
  await using t = await open()
  const { page, main, jobs, sum, visible, requests, sites, current } = t
  await t.goto()
  await page.getByRole('heading', { name: 'Team und Guthaben', exact: true }).waitFor()
  await visible('Kosten bei Anbietern')
  const { totals, tools } = current().report
  const count = (n: number) => sum.filter({ hasText: new RegExp('^' + n + ' ·') }).waitFor()
  const last = () => requests.at(-1)!
  await count(totals.jobs)
  const total = await main.locator('.fd-figures strong').first().innerText()
  assert.ok((await sum.innerText()).endsWith(total))
  // Nothing is estimated: without exact totals there is no course of the month.
  assert.equal(await main.getByText('Aufgelaufen im').count(), 0)
  assert.doesNotMatch(await main.locator('.fd-above').innerText(), /€|Rechnung/)

  // The bars are one stop for the keyboard. Arrow keys change the day.
  const bars = main.locator('.fd-bars').getByRole('button')
  assert.equal(await bars.count(), 30)
  await bars.last().focus()
  await page.keyboard.press('ArrowLeft')
  await main.getByRole('tooltip').waitFor()
  await page.keyboard.press('Enter')
  await jobs.getByRole('heading', { name: /^Aufträge am / }).waitFor()
  assert.equal(last().day, dayAgo(1))
  const day = current().select({ ...last(), page: 1 }).total
  await count(day.jobs)
  await bars.nth(28).click()
  await count(totals.jobs)

  // Tools and websites. Choosing in one list colours the bars by it.
  await main.locator('.fd-split').first().getByRole('button').first().click()
  await count(tools[0]!.jobs)
  assert.equal(last().tool, tools[0]!.tool)
  await main.locator('.fd-split').last().getByRole('button', { name: sites[1]!.domain }).click()
  const website = current().report.sites.find((part) => part.site === sites[1]!.workspaceId)!
  await count(website.jobs)
  assert.deepEqual([last().tool, last().site], [undefined, website.site])
  const split = main.getByRole('group', { name: 'Balken aufteilen nach' })
  await split.locator('[aria-pressed=true]').getByText('Website').waitFor()
  await jobs.getByRole('button', { name: 'Filter löschen' }).click()
  await count(totals.jobs)

  // The amount without a full result leads to exactly these jobs.
  const undelivered = main.getByRole('button', { name: /davon ohne vollständiges Ergebnis/ })
  await undelivered.click()
  await count(totals.undelivered)
  assert.equal(last().undelivered, true)
  assert.equal(await undelivered.getAttribute('aria-pressed'), 'true')
  const amount = await undelivered.locator('strong').innerText()
  assert.ok((await sum.innerText()).endsWith(amount))
  // The filter is part of the address.
  await page.reload()
  await count(totals.undelivered)
  await jobs.getByRole('combobox', { name: 'Werkzeug' }).selectOption('audit')
  await visible('Keine passenden Aufträge')
  assert.ok(await jobs.getByRole('button', { name: 'CSV exportieren' }).isDisabled())
  await jobs.getByRole('button', { name: 'Filter löschen' }).last().click()
  await count(totals.jobs)
  t.clean()
})

await test('the job list sorts and pages on the server, opens details and exports the whole selection', async () => {
  await using t = await open()
  const { page, jobs, dialog, requests, current } = t
  await t.goto()
  const last = () => requests.at(-1)!
  const rows = jobs.locator('tbody tr')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 10)
  await jobs.getByRole('button', { name: 'Kosten', exact: true }).click()
  await page.waitForURL(/usd/)
  await rows.first().waitFor()
  assert.equal(last().sort, 'usd')
  await jobs.getByRole('button', { name: 'Nächste Seite' }).click()
  await jobs.getByText(/^11–20 von/).waitFor()
  assert.equal(last().page, 2)
  await jobs.locator('tbody').getByRole('button').first().click()
  await dialog.getByText('Auftragsnummer').waitFor()
  await dialog.getByText('Ausgelöst von').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await jobs.getByRole('combobox', { name: 'Ergebnis' }).selectOption('delivered')
  const { delivered } = current().report.totals.results
  await jobs
    .getByRole('status')
    .filter({ hasText: new RegExp('^' + delivered + ' ·') })
    .waitFor()
  const download = page.waitForEvent('download')
  await jobs.getByRole('button', { name: 'CSV exportieren' }).click()
  const file = await download
  assert.match(file.suggestedFilename(), /^crawl-foundry-spending-\d{4}-\d{2}-\d{2}\.csv$/)
  assert.deepEqual([last().size, last().result], [500, 'delivered'])
  let content = ''
  const stream = await file.createReadStream()
  stream.setEncoding('utf8')
  for await (const chunk of stream) content += String(chunk)
  assert.equal(content.trim().split('\n').length, delivered + 1)
  assert.match(content, /Kosten bei Anbietern \(USD\)/)
  t.clean()
})

await test('balance and provider costs stay apart, with every width readable', async () => {
  const both = { wallet: true, supplier: true }
  await using t = await open(both)
  const { page, main, jobs, site, org, visible } = t
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => db.end())
  await db.query('UPDATE billing.wallet SET balance=2000,price=100 WHERE organization_id=$1', [org])
  await t.goto()
  await page.getByRole('heading', { name: 'Team und Guthaben', exact: true }).waitFor()
  await visible('vom Guthaben abgebucht')
  await main
    .locator('.pay-available')
    .filter({ hasText: /Verfügbares Guthaben\s*20,00\s*€/ })
    .waitFor()
  const figures = main.locator('.fd-figures')
  await figures.getByText(/^20,00\s*€$/).waitFor()
  assert.doesNotMatch(await figures.innerText(), /USD/)
  await main.getByText('Anbieter', { exact: true }).first().click()
  await visible('Kosten bei Anbietern')
  assert.doesNotMatch(await figures.innerText(), /€/)
  // Two columns, never one sum.
  await jobs.getByRole('columnheader', { name: 'Vom Guthaben' }).waitFor()
  await jobs.getByRole('columnheader', { name: 'Anbieter' }).waitFor()
  assert.match(await jobs.getByRole('status').innerText(), /€ · .*USD$/)
  for (const width of [1920, 1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'organization funds ' + width)
    if (width === 1440 || width === 375) await accessibility(page)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await switchLanguage(page, 'EN')
  await visible('Where the money goes')
  await main
    .locator('.pay-available')
    .filter({ hasText: /Available balance/ })
    .waitFor()
  await verifyLayout(page, 'organization funds EN')
  t.clean()
})

await test('without money the page counts jobs, and an unused organization starts empty', async () => {
  await using t = await open({ wallet: false, supplier: false })
  const { main, jobs, visible, requests, page } = t
  await t.goto()
  await page.getByRole('heading', { name: 'Team und Guthaben', exact: true }).waitFor()
  await visible('Aufträge der letzten 30 Tage')
  assert.doesNotMatch(await main.locator('.fd-above').innerText(), /€|USD|Kosten/)
  assert.equal(await jobs.getByRole('columnheader', { name: /Kosten|Guthaben/ }).count(), 0)
  await main.locator('.fd-split').first().getByRole('button').first().click()
  await jobs.getByRole('button', { name: 'Filter löschen' }).waitFor()
  t.use({ wallet: false, supplier: false }, nothing)
  const before = requests.length
  await t.goto()
  await visible('Noch kein Verbrauch')
  assert.equal(await jobs.count(), 0)
  assert.equal(requests.length, before)
  assert.equal(await main.getByRole('button', { name: 'Keyword-Recherche öffnen' }).count(), 1)
  await verifyLayout(page, 'organization funds empty')
  t.use({ wallet: false, supplier: true }, nothing)
  await t.goto()
  await visible('Noch keine Ausgaben')
  t.clean()
})

await test('owners change both limits, admins only the monthly one, members none', async () => {
  await using t = await open()
  const { page, main, site, org, dialog, accept, sites } = t
  const limits = main.locator('.fd-limits')
  const button = (name: string) => limits.getByRole('button', { name, exact: true })
  await t.goto()
  await button('Tageslimit festlegen').waitFor()
  // The demo has a monthly limit from the start.
  await button('Monatsgrenze ändern').click()
  const amount = dialog.getByLabel('Monatsgrenze in EUR')
  await amount.fill('5,001')
  assert.ok(await dialog.getByRole('button', { name: 'Speichern' }).isDisabled())
  await amount.fill('60')
  await accept('Speichern')
  await button('Monatsgrenze ändern').waitFor()
  await limits.getByText(/Monatsgrenze 60,00\s*€/).waitFor()
  await button('Tageslimit festlegen').click()
  await dialog.getByLabel('Tageslimit in EUR').fill('8')
  await accept('Speichern')
  await limits.getByText(/Tageslimit 8,00\s*€/).waitFor()

  // Another person in a browser of their own, while the owner changes the rights here.
  const guest = await page.context().browser()!.newContext({ serviceWorkers: 'block' })
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => guest.close())
  await serveBundle(guest, site.origin)
  await answerSpending(guest, page, t.current)
  const login = await guest.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'editor' },
  })
  assert.ok(login.ok())
  const other = await guest.newPage()
  let asked = 0
  other.on('request', (request) => {
    if (request.url().includes('/spending')) asked++
  })
  const visit = async (permission: Permission) => {
    await t.grant(site.fixture.editor.subject, permission)
    asked = 0
    await other.goto(site.origin + '/#/org/guthaben?org=' + org)
  }
  const theirs = other.locator('.fd-limits')
  await visit({ role: 'admin', scope: 'all', level: 'manage', billing: true, targets: [] })
  await theirs.getByRole('button', { name: 'Monatsgrenze ändern' }).waitFor()
  assert.equal(await theirs.getByRole('button').count(), 1)

  const member = { role: 'member', scope: 'site', level: 'read' } as const
  const targets = [sites[0]!.workspaceId]
  await visit({ ...member, billing: true, targets })
  await theirs.getByText(/Monatsgrenze 60,00\s*€/).waitFor()
  assert.equal(await theirs.getByRole('button').count(), 0)
  assert.equal(await other.locator('.fd-clients').count(), 0)

  // Without the right to see money nothing is asked for.
  await visit({ ...member, billing: false, targets })
  await other.locator('main').getByText('Dieses Ziel ist nicht verfügbar').first().waitFor()
  assert.equal(await other.locator('.funds-page').count(), 0)
  assert.equal(asked, 0)
  t.clean()
})
