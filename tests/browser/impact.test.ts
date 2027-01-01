// What a task brought, in every state a customer can see: a finished result,
// an interim value, too many missing days, no page and no Search Console.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImpactView, type ImpactMeasurement } from '@crawlfoundry/contracts/agents'
import { ActionList } from '@crawlfoundry/contracts/evidence'
import { product } from './product.ts'
import { switchLanguage } from './language.ts'

const day = 86_400_000

await test('interim values, results and gaps of implemented tasks stay apart', async () => {
  await using p = await product()
  const { site, page, click, visible, screens } = p
  const now = Date.now()
  const values = (clicks: number) => ({ clicks, impressions: clicks * 20, ctr: 0.05, position: 6.4 })
  const task = (state: Partial<ImpactMeasurement>, path: string, live = 40): ImpactMeasurement => ({
    packageId: crypto.randomUUID() as ImpactMeasurement['packageId'],
    source: 'manual',
    changedAt: now - live * day,
    liveAt: now - live * day,
    dueAt: now - (live - 31) * day,
    pages: [path],
    state: 'done',
    reason: null,
    windows: {
      before: { from: '2026-10-01', to: '2026-10-28' },
      after: { from: '2026-11-01', to: '2026-11-28' },
    },
    days: { before: 28, after: 28 },
    before: values(280),
    after: values(350),
    beforeReadAt: now - live * day,
    readAt: now,
    failure: null,
    context: { site: { before: 1000, after: 1100 }, lastYear: { before: 200, after: 180 }, others: [] },
    terms: null,
    ...state,
  })
  const alone = { site: null, lastYear: null, others: [] }
  const measurements = [
    task({ context: { ...task({}, '').context, others: [crypto.randomUUID() as never] } }, '/rosen/'),
    task({ state: 'measuring', days: { before: 28, after: 7 }, after: values(84) }, '/rasen/', 12),
    task(
      {
        state: 'not_measurable',
        reason: 'missing_days',
        days: { before: 28, after: 20 },
        context: alone,
      },
      '/hecken/',
      70,
    ),
    task(
      {
        state: 'not_measurable',
        reason: 'no_pages',
        pages: [],
        days: { before: 0, after: 0 },
        before: null,
        after: null,
        beforeReadAt: null,
        context: alone,
      },
      '',
    ),
  ]
  const rules = ['title_missing', 'description_missing', 'heading_missing', 'canonical_missing'] as const
  const packages = measurements.map((m, i): ActionList['packages'][number] => {
    const proof = {
      evidenceId: crypto.randomUUID(),
      expiresAt: now + 90 * day,
      state: 'retained' as const,
      auditId: crypto.randomUUID() as never,
    }
    const snapshot = {
      rule: rules[i] ?? 'title_missing',
      severity: 'warning',
      urlId: crypto.randomUUID() as never,
      path: m.pages[0] ?? '/',
      domain: 'garten.example',
      source: 'sample' as const,
      coverage: 'complete' as const,
      ruleVersion: 1,
      normalization: 1,
      pageLimit: 500,
      criterion: 'rule_passes' as const,
      status: 200,
      from: null,
      placement: null,
      count: 1,
      excerpt: null,
    } as never
    return {
      packageId: m.packageId,
      workspaceId: site.fixture.a,
      revision: 1,
      createdAt: m.liveAt - day,
      decision: 'applied',
      decidedAt: m.liveAt,
      before: { ...proof, checkedAt: m.liveAt - day, outcome: 'baseline', snapshot },
      after: { ...proof, checkedAt: m.liveAt + day, outcome: 'fixed', snapshot: null },
      state: 'fixed',
    }
  })
  const byAgent = [
    { agentId: crypto.randomUUID(), live: 2, previousLive: 1, clicksChange: 25, cents: null },
  ]
  const fixes = { live: 4, measuring: 1 }
  const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
  // One change went live this month after two in the month before.
  let live = [0, 0, 0, 1, 2, 1]
  // Three open days at the end of each report period.
  const period = { from: iso(now - 30 * day), to: iso(now - 4 * day) }
  const previousPeriod = { from: iso(now - 60 * day), to: iso(now - 34 * day) }
  const week = [2, 4, 3, 1, 0, -6, -4]
  const kpi = (current: number, previous: number, swing: number) => ({
    current: current * 27,
    previous: previous * 27,
    series: Array.from({ length: 27 }, (_, i) => ({
      day: iso(now - (30 - i) * day),
      current: current + (week[i % 7] ?? 0) * swing,
      previous: previous + (week[(i + 1) % 7] ?? 0) * swing,
    })),
  })
  const flat = (current: number, previous: number) => ({
    ...kpi(current, previous, 0),
    current,
    previous,
  })
  const search: ImpactView['search'] = {
    clicks: kpi(55, 50, 2),
    impressions: kpi(1100, 1000, 40),
    ctr: flat(0.05, 0.05),
    position: flat(8.2, 8.9),
  }
  const shown: Pick<ImpactView, 'connection' | 'search' | 'measurements' | 'costs'> = {
    connection: 'ready',
    costs: true,
    search,
    measurements,
  }
  await page.route('**/workspaces/' + site.fixture.a + '/impact', async (route) => {
    const response = await route.fetch()
    const view = ImpactView.parse(await response.json())
    const months = view.months.map((row, i) => ({ ...row, live: live[i] ?? 0 }))
    const json = ImpactView.parse({
      ...view,
      ...shown,
      months,
      period,
      previousPeriod: shown.search ? previousPeriod : null,
      byAgent,
      fixes,
    })
    await route.fulfill({ response, json })
  })
  await page.route('**/workspaces/' + site.fixture.a + '/work-packages', async (route) => {
    const response = await route.fetch()
    const list = ActionList.parse(await response.json())
    await route.fulfill({ response, json: ActionList.parse({ ...list, packages }) })
  })
  await page.goto(site.origin + '/#/action?site=' + site.fixture.a + '&action=wirkung')
  await click('Vorher / nachher')
  const rows = page.locator('.ac-measures li')
  // The rechecks alone fill four rows before the measurements arrive.
  const tiles = page.locator('.ac-brought .ac-tile')
  await tiles.first().waitFor()
  assert.equal(await rows.count(), 4)
  const texts = async (selector: string) =>
    (await tiles.locator(selector).allTextContents()).map((s) => s.replace(/\s+/g, ' '))
  assert.deepEqual(await texts('strong'), ['1.485', '29.700', '5 %', '8,2'])
  assert.deepEqual(await texts('.ac-kpi-note .sub'), [
    'Vorher: 1.350',
    'Vorher: 27.000',
    'Vorher: 5 %',
    'Vorher: 8,9',
  ])
  const date = (value: string) =>
    new Date(value).toLocaleDateString('de', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  const range = ({ from, to }: typeof period) => date(from) + ' bis ' + date(to)
  await visible('Google-Suche · ' + range(period) + ' gegen ' + range(previousPeriod))
  const slider = page.locator('.ac-compare input[type="range"]').first()
  await slider.press('Home')
  const earlier = new Date(previousPeriod.from).toLocaleDateString('de', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
  assert.ok((await page.locator('.ac-compare .monitor-tooltip .compare').innerText()).includes(earlier))
  await slider.press('Escape')
  const text = async (index: number) => (await rows.nth(index).innerText()).replace(/\s+/g, ' ')
  const [done, interim, gaps, none] = [await text(0), await text(1), await text(2), await text(3)]
  assert.match(done, /280 → 350/)
  assert.match(done, /\+25 %/)
  // Seven days against 28 compare per day and carry the word for it.
  assert.match(interim, /7/)
  assert.match(interim, /10 → 12/)
  assert.match(interim, /[Vv]orläufig|bisher/)
  assert.equal(await rows.nth(1).locator('.ac-measure-change').getAttribute('data-tone'), 'quiet')
  // No number without 28 days on both sides.
  for (const line of [gaps, none]) assert.doesNotMatch(line, /→|%/)
  assert.equal(await page.getByRole('link', { name: /Google/ }).count(), 1)
  // The line keeps the date, the website and what limits the number. The rest is folded.
  await visible('Seitentitel fehlt')
  assert.match(done, /Live seit \d{2}\.\d{2}\.\d{4} · Ganze Website im selben Zeitraum \+10 %/)
  assert.match(done, /Eine weitere Aufgabe an denselben Seiten/)
  assert.doesNotMatch(done, /Impressionen|Position|Vorjahr/)
  assert.equal(await rows.nth(3).locator('.ac-measure-values').innerText(), '')
  await visible('Klicks')
  assert.equal(await page.getByText('Noch keine Wirkung messbar').count(), 0)
  await screens('impact-states')
  await rows.first().getByText('Details', { exact: true }).click()
  await page.evaluate(() => {
    scrollTo(0, 0)
  })
  const open = async () => (await rows.first().innerText()).replace(/\s+/g, ' ')
  assert.match(await open(), /Live seit \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}/)
  assert.match(await open(), /Impressionen 5\.600 → 7\.000/)
  assert.match(await open(), /Klicks derselben Seiten im Vorjahr -10 %/)
  assert.match(await open(), /Nachprüfung durch Crawl Behoben/)
  await screens('impact-details')
  assert.ok(
    await rows.evaluateAll((list) => list.every((row) => row.scrollWidth <= row.clientWidth + 1)),
  )
  // Fewer live changes than last month are no success.
  const fixed = page.locator('.ac-kpi').filter({ hasText: 'Behoben im' })
  const trend = fixed.locator('.ac-kpi-note')
  assert.match(await trend.innerText(), /^-1 gegenüber/)
  assert.equal(await trend.getAttribute('data-tone'), 'quiet')
  // A running measurement waits for Google, not for the next crawl.
  const crawl = page.locator('.ac-kpi').filter({ hasText: 'Wartet auf den nächsten Crawl' })
  assert.equal(await crawl.locator('strong').innerText(), '0')
  // The change by agent is a percentage, never a number of clicks.
  await click('Je Agent')
  await visible('Klicks +25 %')
  const connect = page.getByRole('main').getByRole('button', { name: 'Mit Google verbinden' })
  const reopen = async () => {
    await page.reload()
    await click('Vorher / nachher')
    await rows.first().waitFor()
  }
  // Disconnected later: the finished result stays and the chart does not deny it.
  Object.assign(shown, { connection: 'missing', search: null })
  await reopen()
  await visible('Search Console nicht verbunden')
  assert.match(await text(0), /280 → 350/)
  assert.equal(await page.getByText('Noch keine Wirkung messbar').count(), 0)
  assert.equal(await connect.count(), 1)
  await screens('impact-disconnected')
  await switchLanguage(page, 'EN')
  await visible('Search Console is not connected')
  await screens('impact-english')
  await switchLanguage(page, 'DE')
  // Never connected: the open measurement waits, the way and the later values are named.
  const waiting = { days: { before: 0, after: 0 }, before: null, after: null, context: alone }
  Object.assign(shown, {
    measurements: measurements.slice(1, 2).map((m) => ({ ...m, ...waiting, beforeReadAt: null })),
  })
  await reopen()
  await visible('Noch keine Wirkung messbar')
  await page.getByText(/holt Crawl Foundry auch die Werte vor der Umsetzung nach/).waitFor()
  assert.match(await text(0), /Wartet auf Daten der Search Console/)
  assert.equal(await connect.count(), 1)
  const clicks = page.locator('.ac-kpi').filter({ hasText: 'Klicks, geänderte Seiten' })
  assert.match(await clicks.innerText(), /Braucht Search Console/)
  await screens('impact-connect')
  // Connected, but without a first report: connecting again would not help.
  Object.assign(shown, { connection: 'ready' })
  live = [0, 0, 0, 1, 1, 2]
  await reopen()
  await visible('Der erste Suchbericht fehlt noch')
  assert.match(await clicks.innerText(), /Messung läuft noch/)
  assert.match(await trend.innerText(), /^\+1 gegenüber/)
  assert.equal(await trend.getAttribute('data-tone'), 'good')
  assert.equal(await connect.count(), 0)
  Object.assign(shown, { search, measurements: [] })
  Object.assign(fixes, { live: 0, measuring: 0 })
  const costNote = page
    .locator('.ac-kpi')
    .filter({ hasText: 'Kosten je Behebung' })
    .locator('.ac-kpi-note')
  await page.reload()
  await tiles.first().waitFor()
  assert.match(await clicks.innerText(), /Noch nichts umgesetzt/)
  assert.equal(await costNote.innerText(), 'Noch nichts umgesetzt')
  shown.costs = false
  await page.reload()
  await tiles.first().waitFor()
  assert.equal(await costNote.innerText(), '')
  p.clean()
})
