// The deep analysis of a competitor against the real server and database. The finished runs are
// stored, a run in progress and the ways it can end are answered by the test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import {
  StudyDetail,
  StudyPlan,
  type StudyHead,
  type StudyStart,
} from '@crawlfoundry/contracts/competitor-study'
import { compareOpened } from './content-comparison-fixture.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { rival, savedStudies } from './competitor-study-fixture.ts'
import { switchLanguage, switchTheme } from './language.ts'
import { product } from './product.ts'

const shots = process.env.CF_SHOTS && '.agent-work/staging/browser'
const others = ['pflanzwelt.example', 'gruenzeug.example', 'beetprofi.example']
const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const viewports = [
  [1440, 940],
  [1024, 800],
  [768, 900],
  [375, 812],
] as const

async function setUp() {
  const p = await product(undefined, undefined, undefined, {
    open: false,
    marketPurchases: { manual: true },
  })
  const { site } = p
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  const now = Date.now() - 4000
  for (const [i, host] of [rival, ...others].entries())
    await admin.query(
      `INSERT INTO data.competitor(workspace_id,host,state,sources,label,created_at,updated_at,confirmed_at)
       VALUES($1,$2,'confirmed',ARRAY['manual'],NULL,$3,$3,$3)
       ON CONFLICT (workspace_id,host) DO UPDATE SET state='confirmed',confirmed_at=$3`,
      [site.fixture.a, host, now - (10 - i) * 1000],
    )
  const seed = () =>
    savedStudies({
      ...{ admin, site: site.fixture.a, org: site.fixture.org, owner: site.fixture.owner, now },
      ...{ db: site.db, epoch: site.epoch, urls: site.urls },
      period: { from: iso(now - 29 * dayMs), to: iso(now) },
    })
  const base = site.origin + '/#/domains?site=' + site.fixture.a + '&zeit=30'
  return {
    ...{ ...p, admin, seed, base, now },
    async [Symbol.asyncDispose]() {
      await admin.end()
      await p[Symbol.asyncDispose]()
    },
  }
}

// The page takes an answer only from the release it came with.
const answered = async (page: Page) => ({
  'X-Crawl-Release': (await page.locator('meta[name=cf-release]').getAttribute('content')) ?? '',
})
const quiet = (page: Page) => page.waitForLoadState('networkidle')
async function picture(page: Page, name: string, full = true) {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.mouse.move(0, 0)
  await page.screenshot({ path: `${shots}/study-${name}.png`, fullPage: full })
}
// Both colours in all widths. Nothing may overflow and every control stays reachable.
async function pictures(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 940 })
    await switchTheme(page, theme)
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height })
      await quiet(page)
      await verifyLayout(page, `${name}-${width}-${theme}`)
      // The choice of the competitor never leaves the page, however narrow it is.
      const choice = await page
        .getByRole('combobox', { name: 'Wettbewerber', exact: true })
        .boundingBox()
      assert.ok(choice && choice.x >= 0 && choice.x + choice.width <= width, name + ' ' + width)
      await picture(page, `${name}-${width}-${theme}`)
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }
}

await test('a finished analysis names what works, finds every article and turns an idea into a task', async () => {
  await using p = await setUp()
  const { page, admin, seed, base } = p
  const { first, second } = await seed()
  await page.goto(base)
  // The overview leads there from the competitor itself.
  await page.getByRole('checkbox', { name: rival + ' auswählen' }).check()
  await page.getByRole('region', { name: 'Auswahl' }).getByText('Tiefenanalyse').first().click()
  await page.waitForURL(/competitors\/studies/)
  const map = page.getByRole('group', {
    name: 'Landkarte der Beiträge nach Thema und geschätzten Besuchen',
  })
  await map.waitFor()
  await quiet(page)
  await pictures(page, 'result')

  // Three columns of the same height, and no list leaves a gap below it.
  const sizes = (selector: string) =>
    page.locator(selector).evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, bottom } = node.getBoundingClientRect()
        return { top: Math.round(top), bottom: Math.round(bottom) }
      }),
    )
  const top = await sizes('.cst-top-row > *')
  assert.equal(new Set(top.map(({ bottom }) => bottom)).size, 1)

  // A point of the map opens its article beside it. Nothing below moves.
  const ideas = page.locator('.cst-beside')
  const before = await ideas.evaluate((node) => node.getBoundingClientRect().top)
  await map.locator('.cst-dot').first().click()
  const side = page.locator('.cst-top-row .cst-side')
  await side.getByText('Aufbau', { exact: true }).waitFor()
  assert.equal(await ideas.evaluate((node) => node.getBoundingClientRect().top), before)
  await picture(page, 'article', false)
  await side.getByRole('button', { name: 'Zurück' }).click()
  await page.getByRole('button', { name: 'Bei dir', exact: true }).click()
  await picture(page, 'map-own', false)

  // Every article is in the table: sorted in the head, filtered by topic, kept in the address.
  const table = page.locator('.cst-table table')
  assert.ok(await table.locator('tbody tr').count())
  await table.getByRole('button', { name: 'Besuche' }).click()
  await page.waitForURL(/articlesby=/)
  await page.locator('.cst-table').getByRole('searchbox').fill('tomaten')
  await page.waitForURL(/articlesearch=tomaten/)
  assert.equal(await table.locator('tbody tr').count(), 2)
  await page.reload()
  await table.getByText('tomaten', { exact: false }).first().waitFor()
  assert.equal(await table.locator('tbody tr').count(), 2)
  await picture(page, 'search', false)

  // Without an own page the idea asks for one in its place, then the task exists.
  await page.locator('.cst-ideas').getByRole('button', { name: 'Werkzeuge' }).click()
  const sheet = page.locator('.cst-sheet:not([data-hidden])')
  // The comparison takes the topic along and the way back leads here.
  const studied = page.url()
  await sheet.getByRole('button', { name: 'Frage vergleichen' }).click()
  await compareOpened(page, undefined)
  assert.ok(await page.getByRole('textbox', { name: 'Suche oder Frage' }).inputValue())
  await page.goto(studied)
  await page.locator('.cst-ideas').getByRole('button', { name: 'Werkzeuge' }).click()
  await sheet.getByRole('button', { name: 'Als Aufgabe übernehmen' }).click()
  const field = sheet.getByRole('combobox', { name: 'Eigene Seite' })
  await field.fill('/gibt-es-nicht/')
  await field.blur()
  await sheet.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  await sheet.getByText('Diese Seite kennt die Analyse nicht', { exact: false }).waitFor()
  await picture(page, 'target', false)
  await field.fill('/blog/rosen-schneiden/')
  await field.blur()
  await sheet.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  const lead = sheet.getByRole('link', { name: 'Aufgabe ansehen' })
  await lead.waitFor()
  const { rows } = await admin.query<{ source: string }>(
    `SELECT source FROM data.data_evidence WHERE workspace_id=$1 AND baseline AND source='study'`,
    [p.site.fixture.a],
  )
  assert.equal(rows.length, 1)
  await lead.click()
  await page.waitForURL(/\/action/)
  await page.getByRole('heading', { name: /^Werkzeuge und Vorlagen / }).waitFor()
  await quiet(page)
  await picture(page, 'task', false)

  // The file holds all articles. The address of a run opens the same run again.
  await page.goto(p.site.origin + '/#/domains?site=' + p.site.fixture.a)
  await page.goto(base + '&cpView=studies&cpStudy=' + String(second.number))
  await map.waitFor()
  await page.getByRole('button', { name: 'Exportieren' }).first().click()
  const file = page.getByRole('dialog')
  await file.getByRole('button', { name: 'CSV', exact: true }).click()
  const download = page.waitForEvent('download')
  await file.getByRole('button', { name: 'CSV laden' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.match(csv, /rosen-schneiden/)

  // Nothing earlier to compare with: the keywords that moved tell what rises and falls.
  await page.goto(base + '&cpView=studies&cpStudy=' + String(first.number))
  await page.getByTitle(/^Gezählt nach gestiegenen und gefallenen Keywords/).waitFor()
  assert.equal(await page.getByText('Verlauf nicht bekannt').count(), 0)
  await page.goto(base + '&cpView=studies&cpStudy=' + String(second.number))
  await page.getByTitle('Vergleicht jeden Beitrag mit der vorigen Tiefenanalyse.').waitFor()

  await switchLanguage(page, 'EN')
  await page.getByText('What works better there').first().waitFor()
  await picture(page, 'english')
  p.clean()
})

// Everything a run answers before it has a result. The test decides what happens next.
async function answers({ page, base, now }: Awaited<ReturnType<typeof setUp>>) {
  await page.goto(base)
  const headers = await answered(page)
  const id = randomUUID()
  const world: { start?: StudyStart; state: StudyHead['state']; missing: StudyPlan['missing'] } = {
    ...{ state: 'reading', missing: ['linkPages', 'gap'] },
  }
  const head = (): StudyHead => {
    const { start, state } = world
    return {
      ...{ id, number: 7, scope: start!.scope, state, reason: state === 'failed' ? 'throttled' : null },
      ...{ planned: 200, read: 64, skipped: 3, createdAt: now },
      finishedAt: ['cancelled', 'failed'].includes(state) ? now + 1000 : null,
    }
  }
  await page.route('**/competitors/studies/plan', async (route) => {
    const scope = StudyPlan.shape.scope.parse(route.request().postDataJSON())
    const plan: StudyPlan = {
      ...{ scope, planned: 200, reused: 12, active: null, missing: world.missing },
      sources: [{ key: 'pages', kind: 'pages', day: iso(now), partial: false }],
    }
    await route.fulfill({ json: plan, headers })
  })
  await page.route('**/competitors/studies', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    world.start = route.request().postDataJSON() as StudyStart
    world.state = 'reading'
    await route.fulfill({ json: head(), headers })
  })
  await page.route('**/competitors/studies/7', (route) =>
    route.fulfill({
      headers,
      json: StudyDetail.parse({ run: head(), result: null, wordingState: 'idle', wordingReason: null }),
    }),
  )
  await page.route('**/competitors/studies/*/cancel', async (route) => {
    world.state = 'cancelled'
    await route.fulfill({ json: head(), headers })
  })
  return world
}

await test('the first analysis starts by one click, shows its progress and can be stopped', async () => {
  await using p = await setUp()
  const { page, base } = p
  const world = await answers(p)
  await page.goto(base + '&cpView=studies')
  await page.getByText(`Was läuft bei ${rival}?`).waitFor()
  await quiet(page)
  await pictures(page, 'start')
  await page.getByRole('button', { name: 'Kostenlos starten' }).click()
  await page.waitForURL(/studies\/7/)
  await page.getByText('64 von 200 Seiten gelesen').waitFor()
  assert.equal(world.start?.scope.host, rival)
  assert.equal(world.start.repeatOf, undefined)
  // The way out stands on the same line as the progress.
  const line = async (text: string) => (await page.getByText(text, { exact: true }).boundingBox())!
  const [progress, stop] = [await line('64 von 200 Seiten gelesen'), await line('Abbrechen')]
  assert.ok(Math.abs(progress.y + progress.height / 2 - (stop.y + stop.height / 2)) <= 1.5)
  await pictures(page, 'running')
  await page.getByRole('button', { name: 'Abbrechen' }).click()
  await page.getByText('Analyse abgebrochen').waitFor()
  await picture(page, 'cancelled', false)
  await page.getByRole('button', { name: 'Wiederholen' }).click()
  await page.getByText('64 von 200 Seiten gelesen').waitFor()
  world.state = 'failed'
  await page.reload()
  await page.getByText('Die Website bremst Abrufe', { exact: false }).waitFor()
  await picture(page, 'failed', false)
  p.clean()
})

await test('missing lists are bought in the usual window, then the analysis starts by itself', async () => {
  await using p = await setUp()
  const { page, base } = p
  const world = await answers(p)
  const orders: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/documents/buy-market')) orders.push(request.url())
  })
  await page.goto(base + '&cpView=studies')
  await page.getByRole('button', { name: 'Daten holen' }).click()
  const dialog = page.getByRole('dialog')
  const buy = dialog.getByRole('button', { name: /^Holen/ })
  await buy.waitFor()
  await quiet(page)
  await picture(page, 'lists-1440', false)
  await page.setViewportSize({ width: 375, height: 812 })
  await picture(page, 'lists-375', false)
  await page.setViewportSize({ width: 1440, height: 940 })
  assert.equal(orders.length, 0)
  await buy.click()
  await page.getByText('Daten werden geholt').waitFor()
  assert.ok(orders.length)
  await picture(page, 'coming', false)
  const begun = () => world.start?.scope.host
  assert.equal(begun(), undefined)
  world.missing = []
  await page.waitForURL(/studies\/7/)
  assert.equal(begun(), rival)
  p.clean()
})

await test('a partial result says so, new winners are reported and readers cannot change anything', async () => {
  await using p = await setUp()
  const { page, seed, base } = p
  const saved = await seed()
  const { number } = await saved.partial()
  await page.goto(base + '&cpView=studies')
  await page.getByText('Teilergebnis').waitFor()
  await page.getByText('74 von 108 Seiten gelesen', { exact: false }).waitFor()
  await page.waitForURL(/competitors\/studies/)
  // It is a card of the page and carries the next step itself.
  await page.locator('.cst > .panel.cst-news').getByRole('button', { name: 'Wiederholen' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Wiederholen' }).count(), 1)
  await picture(page, 'partial')
  const bell = page.getByRole('button', { name: 'Neue Gewinner melden' })
  await bell.click()
  await page.getByRole('button', { name: 'Meldungen sind an' }).waitFor()
  await page.reload()
  await page.getByRole('button', { name: 'Meldungen sind an' }).waitFor()

  // The bell of the head names them and leads to the run.
  const headers = await answered(page)
  await page.route('**/competitors/studies/notices', (route) =>
    route.fulfill({
      headers,
      json: { items: [{ id: saved.second.id, number, host: rival, count: 3, day: iso(Date.now()) }] },
    }),
  )
  await page.reload()
  await page.locator('.nt-bell').click()
  await page
    .getByText('3 neue Gewinner bei ' + rival)
    .first()
    .waitFor()
  await picture(page, 'notice', false)
  await page
    .getByText('3 neue Gewinner bei ' + rival)
    .first()
    .click()
  await page.waitForURL(new RegExp('studies/' + String(number)))

  // Reading alone shows the result without start, watch, purchase or task.
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch()
    const text = await response.text()
    await route.fulfill({ response, body: text.replaceAll('"canStart":true', '"canStart":false') })
  })
  await page.reload()
  await page.locator('.cst-ideas').waitFor()
  for (const name of [
    'Wiederholen',
    'Neue Gewinner melden',
    'Als Aufgabe übernehmen',
    'Besser formulieren',
  ])
    assert.equal(await page.getByRole('button', { name }).count(), 0, name)
  await picture(page, 'reader', false)
})
