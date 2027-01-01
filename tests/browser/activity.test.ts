import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { ActivityDaysRequest, type Trigger } from '@crawlfoundry/contracts/activity'
import { AgentId } from '@crawlfoundry/contracts/agents'
import { activityAnswers, hoursOn, type Entry } from './activity-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

const mira: Trigger = { by: 'person', name: 'Mira' }
const jonas: Trigger = { by: 'person', name: 'Jonas' }
const agent: Trigger = {
  by: 'agent',
  agentId: AgentId.parse('10000000-0000-4000-8000-000000000001'),
  type: 'watcher',
  name: null,
}
// A person may give a connection any name.
const client = 'Mitarbeit mit Budget'
const connection: Trigger = { by: 'connection', client, kind: 'mcp', name: 'Mira' }
const schedule: Trigger = { by: 'schedule', name: 'Jonas' }

function entries(a: string, b: string): Entry[] {
  const task = (
    ago: number,
    hour: number,
    event: 'created' | 'applied' | 'declined',
    title: string | null,
    trigger = agent,
    workspaceId = a,
  ): Entry => ({
    is: 'task',
    at: hoursOn(ago, hour, 12),
    event,
    subject: title === null ? null : { from: 'agent', title },
    trigger,
    workspaceId,
  })
  const job = (
    ago: number,
    hour: number,
    kind: Extract<Entry, { is: 'job' }>['kind'],
    status: Extract<Entry, { is: 'job' }>['status'],
    trigger: Trigger = mira,
    workspaceId = a,
  ): Entry => ({
    is: 'job',
    at: hoursOn(ago, hour, 23),
    kind,
    status,
    trigger,
    workspaceId,
    ...(kind === 'visibility' ? { model: 'gpt-5' } : {}),
  })
  const change = (
    ago: number,
    hour: number,
    action: Extract<Entry, { is: 'change' }>['action'],
    target: string | null,
    before: string | null,
    after: string | null,
    workspaceId: string | null = null,
    trigger = mira,
  ): Entry => ({
    is: 'change',
    at: hoursOn(ago, hour, 36),
    action,
    target,
    before,
    after,
    workspaceId,
    trigger,
  })
  return [
    // Yesterday is a full day: three of one kind, two single ones and a change.
    change(1, 8, 'dailyLimit', null, null, '1000'),
    task(1, 9, 'created', 'Antwortzeit des Servers prüfen'),
    task(1, 11, 'applied', 'Zwei Seiten zum selben Suchbegriff trennen', mira),
    job(1, 7, 'tracking', 'completed', schedule),
    job(1, 10, 'tracking', 'completed', schedule, b),
    job(1, 13, 'tracking', 'failed'),
    job(1, 14, 'metrics', 'running', connection),
    job(1, 15, 'visibility', 'completed', jonas, b),
    change(2, 9, 'addCustomer', 'fotostudio.example', null, null, null, jonas),
    {
      ...change(2, 12, 'program', 'content.brief_save', null, null, a, connection),
      title: { de: 'Briefing speichern', en: 'Save a briefing' },
    } as Entry,
    change(2, 10, 'permissions', 'jonas@example.com', 'member/all/read/false', 'member/all/edit/false'),
    job(2, 11, 'audit', 'completed'),
    task(3, 12, 'declined', 'Vergleichsseite für SEO-Werkzeuge schreiben', mira, b),
    change(3, 9, 'pdfStyle', null, '3', '2', null, { by: 'person', name: null }),
    job(3, 16, 'marketLinks', 'completed', mira),
    job(3, 17, 'marketLinks', 'partial', jonas, b),
    // One entry on each of the days before, so whole days have to be loaded.
    ...Array.from({ length: 24 }, (_, i) =>
      i % 3 === 0
        ? change(4 + i, 9, 'addCustomer', 'Kunde ' + i, null, null)
        : i % 3 === 1
          ? task(4 + i, 10, 'created', 'Aufgabe ' + i, i % 2 ? agent : mira, i % 2 ? a : b)
          : job(4 + i, 14, i % 2 ? 'domainSnapshot' : 'serp', 'completed', i % 2 ? connection : jonas),
    ),
    change(40, 9, 'created', 'Studio Nord', null, null),
    change(1, 6, 'renameCustomer', '=Kunde', '=Alt', '=Neu'),
  ]
}

async function answered(page: Page, org: string, list: Entry[], rowsPerDay?: number) {
  const release = await page.locator('meta[name=cf-release]').getAttribute('content')
  assert.ok(release)
  const headers = { 'X-Crawl-Release': release }
  const { overview, days } = activityAnswers(org, list, rowsPerDay)
  const requests: ActivityDaysRequest[] = []
  let refused: 'forbidden' | 'unavailable' | undefined
  await page.route('**/api/v1/organizations/*/activity/*', async (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.fallback()
    const json = ActivityDaysRequest.parse(request.postDataJSON())
    if (request.url().endsWith('/overview')) return route.fulfill({ headers, json: overview(json) })
    // Access can end between two pages of one export.
    if (json.full && json.before && refused)
      return route.fulfill({
        status: refused === 'forbidden' ? 403 : 503,
        headers,
        json: { error: refused, requestId: '20000000-0000-4000-8000-000000000001' },
      })
    requests.push(json)
    return route.fulfill({ headers, json: days(json) })
  })
  return { requests, refuse: (error: typeof refused) => (refused = error) }
}

await test('activity shows whole days, narrows by bar, type, website and person and exports anew', async () => {
  await using t = await product()
  const { site, page } = t
  const { a, b, org } = site.fixture
  const { requests, refuse } = await answered(page, org, entries(a, b))
  await page.goto(site.origin + '/#/org/aktivitaet?org=' + org)
  const area = page.locator('.org-history')
  const days = area.locator('.activity-day')
  await area.getByRole('heading', { name: 'Verlauf' }).waitFor()
  await days.nth(9).waitFor()
  assert.equal(await days.count(), 10)
  assert.match(await area.locator('.activity-sums').innerText(), /in 30 Tagen, dazu \d+ Aufträge/)
  assert.match(await area.locator('.activity-sums').innerText(), /1 fehlgeschlagen, 1 unvollständig/)

  // Jobs of one kind are one row with their result, single ones share another.
  const yesterday = days.first()
  assert.match(await yesterday.getByRole('heading').innerText(), /^Gestern/)
  const tracking = yesterday.getByRole('button', { name: /3 Ranking-Messungen/ })
  assert.match(await tracking.innerText(), /2 fertig, 1 fehlgeschlagen/)
  assert.match(await tracking.innerText(), /2 Websites\s+2 Beteiligte/)
  const others = yesterday.getByRole('button', { name: /2 weitere Aufträge/ })
  assert.match(await others.innerText(), /KI-Abfrage, Keyword-Daten · 1 läuft/)
  assert.equal(await tracking.getAttribute('aria-expanded'), 'false')
  await tracking.focus()
  await page.keyboard.press('Enter')
  assert.equal(await tracking.getAttribute('aria-expanded'), 'true')
  assert.equal(await yesterday.locator('.activity-single .activity-row').count(), 3)
  await tracking.click()
  assert.equal(await yesterday.locator('.activity-single').count(), 0)
  await others.click()
  assert.match(await yesterday.locator('.activity-single').innerText(), /Mitarbeit mit Budget · Mira/)
  await others.click()

  // People, agents and schedules carry only the name the server knows.
  const changed = yesterday.locator('li.changes').filter({ hasText: 'Tageslimit geändert' })
  assert.match(await changed.innerText(), /keine Grenze → 10,00\s€/)
  await yesterday.getByText('Beobachter', { exact: true }).waitFor()
  await days.getByText('Nicht aufgezeichnet', { exact: true }).waitFor()
  // What a connected program did names the connection and the person behind it.
  const program = days.locator('li.changes').filter({ hasText: 'Briefing speichern' })
  assert.match(await program.innerText(), /Mitarbeit mit Budget · Mira/)

  // Older days arrive as whole days, and only while there are any.
  const older = area.getByRole('button', { name: /^Ältere Tage laden \(noch 10?\d\)$/ })
  await older.click()
  await days.nth(19).waitFor()
  await area.getByRole('button', { name: 'Ältere Tage laden (noch 7)' }).click()
  await days.nth(26).waitFor()
  assert.equal(await days.count(), 27)
  assert.equal(await area.getByRole('button', { name: /^Ältere Tage/ }).count(), 0)

  // One bar of the chart shows only its day. The arrow keys walk through the days.
  const bars = area.getByRole('group', { name: /^Einträge je Tag/ }).getByRole('button')
  assert.equal(await bars.count(), 30)
  await bars.last().focus()
  await page.keyboard.press('ArrowLeft')
  assert.match(await area.getByRole('tooltip').innerText(), /^Gestern/)
  await page.keyboard.press('Enter')
  await area.getByRole('button', { name: 'Alle Tage zeigen' }).waitFor()
  await days.nth(1).waitFor({ state: 'detached' })
  assert.equal(await bars.nth(28).getAttribute('aria-pressed'), 'true')
  assert.ok(requests.at(-1)?.day)
  await area.getByRole('button', { name: 'Alle Tage zeigen' }).click()
  await days.nth(9).waitFor()

  // The CSV reads the whole selection again. Formulas stay text.
  const csv = area.getByRole('button', { name: 'Verlauf als CSV herunterladen' })
  const download = page.waitForEvent('download')
  await csv.click()
  const content = await readFile(await (await download).path(), 'utf8')
  assert.deepEqual(
    requests.filter((request) => request.full).map((request) => !!request.before),
    [false, true, true],
  )
  assert.match(content, /"'=Alt → =Neu"|"'=Kunde/)
  assert.match(content, /"Aufträge","Ranking-Messung","fehlgeschlagen"/)
  assert.ok(content.includes('"Aufgabe 22"'))
  // A page that fails leaves no partial file. Without the right the app reads its access anew.
  let files = 0
  page.on('download', () => files++)
  refuse('unavailable')
  await csv.click()
  await area.locator('.notice').waitFor()
  refuse('forbidden')
  const again = page.waitForRequest((request) => request.url().endsWith('/activity/overview'))
  await csv.click()
  await again
  await days.nth(9).waitFor()
  assert.equal(await area.locator('.notice').count(), 0)
  assert.equal(files, 0)

  // Type and website stand in the address, the chart keeps only that type.
  await area.getByRole('combobox', { name: 'Art' }).selectOption('tasks')
  await page.waitForURL(/status=tasks/)
  await area.locator('li.jobs').first().waitFor({ state: 'detached' })
  assert.equal(await area.locator('li.changes').count(), 0)
  assert.doesNotMatch((await bars.nth(28).getAttribute('aria-label')) ?? '', /Aufträge/)
  await area.getByRole('combobox', { name: 'Website' }).selectOption(b)
  await page.waitForURL(/ws=/)
  await area.getByRole('combobox', { name: 'Von' }).selectOption({ label: 'Mira' })
  await area.getByRole('searchbox').fill('Vergleichsseite')
  await days.nth(1).waitFor({ state: 'detached' })
  assert.deepEqual(
    { group: requests.at(-1)?.group, by: requests.at(-1)?.by, site: requests.at(-1)?.workspaceId },
    { group: 'tasks', by: 'person:mira', site: b },
  )
  await area.getByRole('searchbox').fill('gibt es nicht')
  await area.getByText('Keine Treffer', { exact: true }).waitFor()
  assert.ok(await csv.isDisabled())
  await area.getByRole('button', { name: 'Filter löschen' }).click()
  await days.nth(9).waitFor()

  // A longer period starts over and asks for its own days.
  await area.getByRole('button', { name: '60 Tage' }).click()
  await area.getByText(/^seit \d+\. \S+, dazu/).waitFor()
  assert.equal(await bars.count(), 41)
  await area.getByRole('button', { name: '30 Tage' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.day-chart-bars button').length === 30)

  for (const width of [1920, 1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 940 })
    await verifyLayout(page, 'activity ' + width)
    await page.screenshot({
      path: '.agent-work/staging/browser/activity-' + width + '.png',
      fullPage: true,
    })
    if (width === 1440 || width === 375) await accessibility(page)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  // A task opens on its website and leads back to this list.
  await yesterday.getByRole('link', { name: 'Antwortzeit des Servers prüfen' }).click()
  await page.waitForURL(/\/actions?/)
  t.clean()
})

await test('activity of a young, a busy and an unused organization', async () => {
  await using t = await product()
  const { site, page } = t
  const { a, b, org } = site.fixture
  const address = site.origin + '/#/org/aktivitaet?org=' + org
  const area = page.locator('.org-history')
  const some = entries(a, b).filter(({ at }) => at > hoursOn(3, 23))
  await answered(page, org, some)
  await page.goto(address)
  // Two days old: a week stays in the chart and the shortest period is chosen.
  await area.getByText(/^seit \d+\. \S+, dazu/).waitFor()
  assert.equal(await area.locator('.day-chart-bars button').count(), 7)
  assert.equal(await area.getByRole('button', { name: '14 Tage' }).getAttribute('aria-pressed'), 'true')
  await page.screenshot({ path: '.agent-work/staging/browser/activity-young.png', fullPage: true })

  // More jobs than rows: the list says how many are missing and where they are.
  await page.unrouteAll()
  const many = Array.from({ length: 9 }, (_, i): Entry => ({
    is: 'job',
    at: hoursOn(1, 9, i),
    kind: 'serp',
    status: 'completed',
    trigger: schedule,
    workspaceId: a,
  }))
  await answered(page, org, many, 4)
  await page.goto(page.url())
  const bundle = area.getByRole('button', { name: /9 Abrufe von Suchergebnissen/ })
  assert.match(await bundle.innerText(), /alle fertig/)
  await bundle.click()
  await area.getByText('Noch 5 Aufträge an diesem Tag.').waitFor()
  await area.locator('.activity-missing').getByRole('link', { name: 'Alle Aufträge' }).click()
  await page.waitForURL(/\/jobs\?.*service=serp/)

  // A single job opens on its page of the website, what is missing in the list of all jobs.
  await page.unrouteAll()
  const research = (kind: 'discovery' | 'area', minute: number): Entry => ({
    is: 'job',
    at: hoursOn(1, 9, minute),
    kind,
    status: kind === 'area' ? 'completed' : 'running',
    trigger: kind === 'area' ? schedule : mira,
    workspaceId: a,
  })
  const three = [research('area', 1), research('area', 2), research('discovery', 3)]
  await answered(page, org, three, 1)
  await page.goto(address)
  await area.getByRole('button', { name: /2 lokale Messungen/ }).click()
  await area.getByText('Noch 1 Auftrag an diesem Tag.').waitFor()
  const missing = area.locator('.activity-missing').getByRole('link', { name: 'Alle Aufträge' })
  assert.match((await missing.getAttribute('href')) ?? '', /\/jobs\?.*service=area/)
  const single = area.locator('.activity-row', { hasText: 'Keyword-Ideen' })
  assert.match(await single.innerText(), /läuft/)
  const target = async (name: string) =>
    (await area.getByRole('link', { name, exact: true }).getAttribute('href')) ?? ''
  assert.match(await target('Keyword-Ideen'), /\/w\/[^/]+\/keywords$/)
  assert.match(await target('Lokale Rankings'), /\/w\/[^/]+\/local$/)
  await page.screenshot({
    path: '.agent-work/staging/browser/activity-research.png',
    fullPage: true,
  })
  await area.getByRole('link', { name: 'Keyword-Ideen', exact: true }).click()
  await page.waitForURL(/\/keywords/)

  await page.unrouteAll()
  await answered(page, org, [])
  await page.goto(address)
  await page.getByRole('heading', { name: 'Noch nichts passiert' }).waitFor()
  assert.equal(await area.count(), 0)
  await verifyLayout(page, 'activity empty')
  await accessibility(page)
  t.clean()
})
