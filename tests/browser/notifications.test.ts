import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { answeredReport } from '../capabilities/reports.ts'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

await test('the mobile bell opens the answered report and keeps replies out of print', async () => {
  await using p = await product(undefined, undefined, undefined, { open: false })
  const { page, site, screens } = p
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => admin.end())
  const { title, question } = await answeredReport({ admin, app: site.db, fixture: site.fixture })
  await page.goto(site.origin)
  const top = page.locator('header.top')
  await top.getByRole('button', { name: '2 ungelesene Meldungen' }).click()
  const bell = page.getByRole('dialog', { name: 'Meldungen' })
  await bell.getByRole('link', { name: /Zustimmung zum Bericht/ }).waitFor()
  const link = bell.getByRole('link', { name: /Frage zum Bericht/ })
  assert.ok((await link.innerText()).includes(title))
  assert.ok(!(await bell.innerText()).includes(question))
  await screens('report-notices')
  await page.setViewportSize({ width: 375, height: 900 })
  await link.click()
  const report = page.getByRole('article')
  await report.getByRole('heading', { name: title }).waitFor()
  await top.getByRole('button', { name: '1 ungelesene Meldung', exact: true }).waitFor()
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.getByRole('button', { name: /1 Zustimmung.*1 Frage/ }).click()
  await page.getByRole('dialog').getByText(question, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await page.evaluate(() => {
    window.print = () => {
      document.documentElement.dataset.printRequested = 'yes'
    }
  })
  await page.getByRole('button', { name: 'Mit internen Quellen drucken' }).click()
  await page.locator('html[data-print-requested=yes]').waitFor()
  await page.emulateMedia({ media: 'print' })
  assert.match(await report.innerText(), /Search Console/)
  const printed = await page.locator('body').innerText()
  assert.ok(printed.includes(title) && !printed.includes(question))
  assert.doesNotMatch(printed, /1 Zustimmung|1 Frage/)
  p.clean()
})

await test('the bell in the top bar lists notifications of every website, marks them read and opens the schedules', async () => {
  await using p = await product()
  const { page, site, screens } = p
  const { a, b, org } = site.fixture
  const item = (workspaceId: string, domain: string, event: string, read: boolean, minutes: number) => ({
    id: randomUUID(),
    workspaceId,
    organizationId: org,
    domain,
    scheduleId: randomUUID(),
    scheduleName: 'Wöchentliches Audit',
    toolKind: 'audit',
    ruleId: null,
    event,
    title: 'Wöchentliches Audit: Lauf abgeschlossen',
    message: 'Automatisierter Lauf beendet (0 Cent).',
    detail: null,
    deliveredInApp: true,
    deliveredEmail: false,
    readAt: read ? Date.now() : null,
    createdAt: Date.now() - minutes * 60000,
  })
  let items = [
    item(a, 'garten.example', 'failed', false, 5),
    item(b, 'laden.example', 'finished', false, 50),
    item(a, 'garten.example', 'finished', true, 500),
  ]
  const marked: { workspace: string; ids: string[] }[] = []
  // The server answers, the test only supplies the rows: release and build headers stay real.
  await page.route(
    (url) => url.pathname === '/api/v1/automation/notifications',
    async (route) =>
      route.fulfill({
        response: await route.fetch(),
        json: { items, unreadCount: items.filter((entry) => entry.readAt === null).length },
      }),
  )
  await page.route(/\/api\/v1\/workspaces\/[^/]+\/automation\/notifications\/read$/, async (route) => {
    const workspace = new URL(route.request().url()).pathname.split('/')[4] ?? ''
    const { ids } = route.request().postDataJSON() as { ids: string[] }
    marked.push({ workspace, ids })
    items = items.map((entry) => (ids.includes(entry.id) ? { ...entry, readAt: Date.now() } : entry))
    await route.fulfill({ response: await route.fetch(), json: { marked: ids.length } })
  })
  await page.goto(page.url())
  const top = page.locator('header.top')
  const bell = top.getByRole('button', { name: '2 ungelesene Meldungen' })
  await bell.waitFor()
  // The bell sits right before help and feedback.
  const order = await top
    .locator('.utilities > .btn, .utilities > .nt')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-help') ?? (node.matches('.nt') ? 'bell' : '')),
    )
  assert.deepEqual(order.slice(order.indexOf('bell'), order.indexOf('bell') + 3), [
    'bell',
    'guide',
    'report',
  ])
  assert.equal(await bell.locator('.nt-count').innerText(), '2')
  assert.equal(await bell.getAttribute('aria-expanded'), 'false')
  await bell.focus()
  await page.keyboard.press('Enter')
  const list = page.getByRole('dialog', { name: 'Meldungen' })
  await list.waitFor()
  assert.equal(await bell.getAttribute('aria-expanded'), 'true')
  const rows = list.getByRole('link')
  assert.deepEqual(
    await rows.locator('b').evaluateAll((nodes) => nodes.map((node) => node.textContent)),
    [
      'Ungelesen: Wöchentliches Audit · Fehler oder Abbruch',
      'Ungelesen: Wöchentliches Audit · Lauf abgeschlossen',
      'Wöchentliches Audit · Lauf abgeschlossen',
    ],
  )
  assert.match(await rows.nth(1).innerText(), /laden\.example · /)
  await screens('notifications-bell')
  // Escape closes the list and hands the focus back to the bell.
  await page.keyboard.press('Escape')
  await list.waitFor({ state: 'hidden' })
  assert.equal(await bell.evaluate((node) => node === document.activeElement), true)
  await page.keyboard.press('Enter')
  await list.getByRole('button', { name: 'Alle als gelesen markieren' }).click()
  await top.getByRole('button', { name: 'Meldungen', exact: true }).waitFor()
  assert.deepEqual(
    marked.map((entry) => [entry.workspace, entry.ids.length]).sort(),
    [
      [a, 1],
      [b, 1],
    ].sort(),
  )
  assert.equal(await top.locator('.nt-count').count(), 0)
  assert.ok(await list.getByRole('button', { name: 'Alle als gelesen markieren' }).isDisabled())
  // A row leads to the schedules of its website.
  await rows.nth(1).click()
  await page.waitForURL(/\/schedules\?.*site=/)
  await list.waitFor({ state: 'hidden' })
  await switchLanguage(page, 'EN')
  await page.locator('header.top').getByRole('button', { name: 'Notifications', exact: true }).click()
  assert.match(
    await page.getByRole('dialog', { name: 'Notifications' }).innerText(),
    /Mark all read[\s\S]*Failure or abort/,
  )
  // The planned jobs no longer carry their own notification list.
  await page.keyboard.press('Escape')
  await page.goto(site.origin + '/#/dashboard?ansicht=planned')
  await page.getByRole('heading', { name: 'All jobs', exact: true }).waitFor()
  assert.equal(
    await page
      .getByRole('main')
      .getByText(/Notifications/)
      .count(),
    0,
  )
  assert.equal(await page.getByRole('main').locator('[aria-expanded]:visible').count(), 0)
  p.clean()
})
