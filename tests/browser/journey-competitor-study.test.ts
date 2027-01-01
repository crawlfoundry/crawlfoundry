// The deep analysis of a competitor from the first click to the comparison with the real server,
// worker, queue and gateway. Only the two websites and the saved lists of the supplier are played,
// so nothing leaves the test and nothing is bought.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import type { Page } from 'playwright'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { siteGateway } from '@crawlfoundry/worker/gateway'
import { startWorker } from '../../tools/local-worker.ts'
import { buy, keyword, ranked } from '../db/market-lists-fixture.ts'
import { verifyLayout, watchJourney, windowFits } from './checks.ts'
import { garden } from './journey-research.ts'
import { switchTheme } from './language.ts'
import { product } from './product.ts'

// The gateway refuses reserved names such as .example. Nobody can own .beispiel.
const own = 'garten.beispiel'
const rival = 'rosenhof.beispiel'
const shots = process.env.CF_SHOTS && '.agent-work/staging/browser'
const wait = { timeout: 120_000 }

const topics = {
  rosen: 'schneiden pflanzen duengen giessen vermehren umpflanzen ueberwintern anbinden mulchen setzen',
  rasen: 'maehen saeen kalken lueften walzen sanden vertikutieren bewaessern ausbessern abstechen',
  kompost: 'anlegen umsetzen sieben lagern mischen abdecken lueften duengen pruefen verteilen',
}
type Topic = keyof typeof topics
const title = (topic: string, verb: string) =>
  topic[0]!.toUpperCase() + topic.slice(1) + ' ' + verb.replaceAll('ue', 'ü').replaceAll('ae', 'ä')
type Article = { topic: Topic; verb: string; path: string; title: string; visits: number }

// 36 articles with an estimate. Twelve lead: nine about roses and three about compost. The others
// are only in the sitemap: a run reads those beside listed ones, not the pond as a whole.
const listed: Article[] = (['rosen', 'kompost', 'rasen'] as const).flatMap((topic, t) =>
  [...topics[topic].split(' '), 'planen', 'pflegen'].map((verb, i) => ({
    ...{ topic, verb, path: `/ratgeber/${topic}/${topic}-${verb}/`, title: title(topic, verb) },
    visits: i < [9, 3, 0][t]! ? 900 - i * 60 - t * 25 : 60 - i * 3 - t,
  })),
)
const only = (topic: string, verbs: string) =>
  verbs
    .split(' ')
    .map((verb) => ({ path: `/ratgeber/${topic}/${topic}-${verb}/`, title: title(topic, verb) }))
const beside = only('rasen', 'fegen harken ebnen begradigen')
const unfound = [
  ...beside,
  ...only('teich', 'reinigen bepflanzen abdichten belueften befuellen einfassen'),
]
const leading = new Set(
  listed
    .toSorted((a, b) => b.visits - a.visits)
    .slice(0, 12)
    .map(({ path }) => path),
)
const article = (heading: string, good: boolean) =>
  `<html lang="de"><head><title>${heading}</title></head><body><main><h1>${heading}</h1>` +
  `<p>${heading} gelingt mit etwas Ruhe und dem passenden Werkzeug an einem trockenen Tag.</p>` +
  (good
    ? '<h2>Vergleich</h2><table><tr><td>Frühling</td><td>Herbst</td></tr></table>' +
      '<img src="/a.png" alt=""><img src="/b.png" alt=""><img src="/c.png" alt="">' +
      `<ol><li>Werkzeug säubern</li><li>Boden lockern</li><li>In Ruhe arbeiten</li></ol>`
    : '') +
  '</main></body></html>'
const pages = new Map<string, string>()
for (const { path, title } of listed) pages.set(rival + path, article(title, leading.has(path)))
for (const { path, title } of unfound) pages.set(rival + path, article(title, false))
const mine = [
  'rosen-schneiden',
  'rosen-kaufen',
  'rasen-maehen',
  'rasen-saeen',
  'kompost-anlegen',
  'beete-planen',
]
for (const slug of mine) {
  const [topic, verb] = slug.split('-') as [string, string]
  pages.set(own + `/blog/${slug}/`, article(title(topic, verb), false))
}
pages.set(
  own + '/',
  `<html lang="de"><head><title>Garten</title></head><body><main><h1>Garten</h1>${mine
    .map((slug) => `<a href="/blog/${slug}/">${slug}</a>`)
    .join(' ')}</main></body></html>`,
)
const sitemap =
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  [...listed, ...unfound].map(({ path }) => `<url><loc>https://${rival}${path}</loc></url>`).join('') +
  '</urlset>'

async function setUp() {
  const handles = new AsyncDisposableStack()
  const p = handles.use(await product(undefined, undefined, undefined, { open: false }))
  const { site } = p
  const { a } = site.fixture
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  await admin.query('UPDATE app.workspace SET offline=true,domain=$2 WHERE id=$1', [a, own])

  // What the websites were asked for, and from which page on the competitor refuses.
  const web = { asked: [] as string[], refuseAfter: Infinity }
  const read = () => web.asked.filter((url) => url.startsWith(rival + '/ratgeber/'))
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-' + randomUUID()
      : join(tmpdir(), 'cf-' + randomUUID() + '.sock')
  const bridge = await serveBridge(
    socket,
    siteGateway(
      { contact: 'crawler@operator.auditfixture', own: ['93.184.216.12'] },
      {
        isolated: () => undefined,
        resolve: () => Promise.resolve(['93.184.216.10']),
        send: (url) => {
          const address = url.hostname + url.pathname
          web.asked.push(address)
          if (address === rival + '/robots.txt')
            return Promise.resolve({ status: 200, body: `Sitemap: https://${rival}/sitemap.xml` })
          if (address === rival + '/sitemap.xml') return Promise.resolve({ status: 200, body: sitemap })
          if (read().length > web.refuseAfter && url.hostname === rival)
            return Promise.resolve({ status: 403, body: '' })
          const body = pages.get(address)
          return Promise.resolve(body ? { status: 200, body } : { status: 404, body: '' })
        },
      },
    ),
  )
  handles.defer(async () => {
    const ended = once(bridge, 'close')
    bridge.close()
    await ended
  })
  handles.defer(await startWorker(site.urls.worker, site.epoch, undefined, undefined, undefined, socket))
  // A list of the pages of the competitor as the supplier delivers it.
  const list = (rows: Article[], ago: number) =>
    buy({ admin }, a, 'domainReport', ago, {
      ...{ domain: rival, delivery: 'purchase' },
      report: {
        type: 'pages',
        rows: rows.map(({ path, visits }) => ({
          url: `https://${rival}${path}`,
          organic: { keywords: 10 + Math.round(visits / 20), traffic: visits },
        })),
      },
    })
  const keywords = () =>
    buy({ admin }, a, 'domainSnapshot', 3, {
      domain: rival,
      ...ranked(
        listed
          .filter(({ path }) => leading.has(path))
          .flatMap(({ path, title, visits }) =>
            ['', ' anleitung'].map((tail, i) =>
              keyword(title.toLowerCase() + tail, 5 + i * 3, Math.round(visits / (3 + i)), {
                ...{ host: rival, path, volume: visits * 4 },
              }),
            ),
          ),
      ),
    })
  const orders = async () => {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM jobs.market_order WHERE actor<>'fixture')::int
        +(SELECT count(*) FROM jobs.keyword_order)::int n`,
    )
    return rows[0]?.n
  }
  return {
    ...{ ...p, admin, web, read, list, keywords, orders, clean: p.clean },
    main: p.page.getByRole('main'),
    visit: (path: string) => p.page.goto(site.origin + garden + path),
    [Symbol.asyncDispose]: () => handles.disposeAsync(),
  }
}
type Journey = Awaited<ReturnType<typeof setUp>>

async function pictures(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 940 })
    await switchTheme(page, theme)
    for (const [width, height] of [
      [1440, 940],
      [375, 812],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.waitForLoadState('networkidle')
      await verifyLayout(page, `${name}-${width}-${theme}`)
      if (!shots) continue
      await mkdir(shots, { recursive: true })
      await page.mouse.move(0, 0)
      await page.evaluate(() => scrollTo(0, 0))
      await page.screenshot({ path: `${shots}/real-${name}-${width}-${theme}.png`, fullPage: true })
    }
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await switchTheme(page, 'light')
}

// The first competitor of the website, added where the analysis asks for one.
async function choose({ visit, main, dialog, page }: Journey) {
  await visit('/competitors/studies')
  await main.getByRole('heading', { name: 'Wen möchtest du genauer ansehen?' }).waitFor()
  await main.getByRole('button', { name: 'Wettbewerber wählen' }).click()
  const field = dialog.getByRole('textbox', { name: 'Domain des Wettbewerbers' })
  if (!(await field.isVisible())) await dialog.getByRole('button', { name: /hinzufügen/ }).click()
  await field.fill(rival)
  await field.press('Enter')
  await dialog.getByText(rival + ' ist dabei').waitFor()
  await windowFits(page, 'Wettbewerber')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
}
const at = (path: string) => (url: URL) => url.pathname === garden + path
const map = ({ main }: Pick<Journey, 'main'>) =>
  main.getByRole('group', { name: 'Landkarte der Beiträge nach Thema und geschätzten Besuchen' })

await test('a competitor is read, understood, turned into a task and compared a second time', async () => {
  await using p = await setUp()
  const { site, page, main, dialog, admin, web, read, visit } = p
  const verify = watchJourney(p.context)
  await p.list(listed, 3)
  await p.keywords()

  // The own website is crawled first, so an idea can lead to one of its pages.
  await visit('/audit')
  await main.getByRole('button', { name: 'Neuer Crawl', exact: true }).click()
  await dialog.getByRole('button', { name: 'Crawl starten' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: 'Health Score' }).waitFor(wait)

  // What the run reads, what it uses and what it costs stands beside the button.
  await choose(p)
  await main.getByRole('heading', { name: `Was läuft bei ${rival}?` }).waitFor()
  await main.getByText('Liest bis zu 36 öffentliche Seiten', { exact: false }).waitFor()
  await main.getByText('Kostet nichts.', { exact: false }).waitFor()
  await main.getByText('Vorhanden: ', { exact: false }).waitFor()
  assert.deepEqual(read(), [], 'nothing is read before the click')
  await main.getByRole('button', { name: 'Kostenlos starten' }).click()
  await page.waitForURL(at('/competitors/studies/1'))
  await main.getByText(/von \d+ Seiten gelesen/).waitFor()
  await map(p).waitFor(wait)
  assert.equal(new Set(read()).size, read().length, 'no page is asked twice')
  assert.equal(read().length, listed.length + beside.length)

  // The figures, the map and the table show the websites as they were played.
  const total = listed.reduce((sum, { visits }) => sum + visits, 0)
  const count = (value: number) => value.toLocaleString('de-DE')
  const tile = (name: string) => main.locator('.cst-tile').filter({ hasText: name })
  await tile('Geschätzte Besuche im Monat').getByText(count(total), { exact: true }).waitFor()
  await tile('Beiträge ohne Treffer in der Liste').getByText('10', { exact: true }).waitFor()
  await tile('Steigen und fallen').getByText('Verlauf nicht bekannt').waitFor()
  assert.equal(await map(p).locator('.cst-dot').count(), listed.length)
  for (const row of ['Rosen 12/12', 'Kompost 12/12', 'Rasen 12/16'])
    await map(p)
      .getByRole('button', { name: row + ' Seiten gefunden' })
      .waitFor()
  // Nothing earlier to compare with is no course, neither stable nor zero.
  assert.equal(await map(p).locator('.cst-dot.cst-unknown').count(), listed.length)
  assert.equal(await main.getByText(/stabil|unklar/).count(), 0)
  assert.equal(await main.getByRole('button', { name: /^Steigende/ }).count(), 0)
  // What can start next is there without a reload, and nothing without an effect stands beside it.
  await main.getByRole('button', { name: 'Wiederholen' }).waitFor()
  assert.equal(await main.getByRole('button', { name: '3 M', exact: true }).count(), 0)
  const findings = main.locator('.cst-findings')
  const pattern = findings.locator('.cst-finding').filter({ hasText: 'Tabellen' })
  assert.match(await pattern.innerText(), /Starke\s+1\s+Schwache\s+0/)
  const table = main.locator('.cst-table table')
  const first = table.locator('tbody tr').first()
  assert.match(await first.innerText(), /^Rosen schneiden\s+Rosen\s+900\s+55\s+–\s+–$/)
  await table.getByRole('button', { name: 'Besuche' }).click()
  await page.waitForURL(/articlesby=/)
  assert.match(await first.innerText(), /^Rasen pflegen\s+Rasen\s+25\s+11\s+–\s+–$/)
  await table.getByRole('button', { name: 'Besuche' }).click()
  await pictures(page, 'result')

  // The structure of an article shows whole rows only and turns the page for the rest.
  const article = main.locator('.cst-every .cst-side')
  const room = article.locator('.cst-room')
  const whole = () =>
    room.evaluate((box) => {
      const end = box.getBoundingClientRect().bottom + 1
      return [...box.querySelectorAll('dt')].every((row) => row.getBoundingClientRect().bottom <= end)
    })
  assert.ok(await whole())
  await article.getByRole('button', { name: 'Nächste Seite' }).click()
  await article.getByText('2 / ', { exact: false }).waitFor()
  assert.ok(await whole())

  // The idea becomes a task. Its title says what to do, below it stand its page and its origin.
  await main.locator('.cst-ideas').getByRole('button', { name: 'Vergleiche als Tabelle zeigen' }).click()
  const sheet = main.locator('.cst-sheet:not([data-hidden])')
  await sheet.getByRole('button', { name: 'Als Aufgabe übernehmen' }).click()
  // It begins with an own page. The one that fits best is already filled in.
  assert.match(
    await sheet.getByRole('combobox', { name: 'Eigene Seite' }).inputValue(),
    /^\/blog\/rosen-schneiden\/$/,
  )
  await sheet.getByRole('button', { name: 'Aufgabe anlegen' }).click()
  await sheet.getByRole('link', { name: 'Aufgabe ansehen' }).click(wait)
  await page.waitForURL(/\/action/)
  await main.getByRole('heading', { name: 'Vergleiche als Tabelle zeigen' }).waitFor()
  await main
    .getByText('Wettbewerber: ' + rival)
    .first()
    .waitFor()
  await main.getByText('/blog/rosen-schneiden/').first().waitFor()
  await main.getByText('Erster Schritt:', { exact: false }).first().waitFor()
  const examples = main.locator('section').filter({
    has: page.getByRole('heading', { name: 'Vorbilder', exact: true }),
  })
  await examples.getByRole('link', { name: 'Rosen schneiden' }).waitFor()
  await examples.getByText('900', { exact: true }).waitFor()
  assert.equal(await examples.getByText(/Geschätzte Besuche im Monat, /).count(), 1)
  assert.equal(await main.getByText('Prüfkriterium').count(), 0)
  assert.equal(await main.getByText('tables', { exact: true }).count(), 0)
  await pictures(page, 'task')

  // A newer list: one weak article leads now, a strong one lost. Nothing is read twice.
  const riser = listed.at(-1)!
  const faller = listed[1]!
  await p.list(
    listed.map((row) => ({
      ...row,
      visits: row === riser ? 1200 : row === faller ? 30 : row.visits,
    })),
    1,
  )
  const before = read().length
  await visit('/competitors/studies/1')
  await main.getByRole('button', { name: 'Wiederholen' }).click()
  await page.waitForURL(at('/competitors/studies/2'))
  await map(p).waitFor(wait)
  assert.equal(read().length, before)
  // Two runs of one day are told apart by their time.
  const select = main.locator('.cst-run select')
  await select.waitFor()
  const runs = await select.locator('option').allTextContents()
  assert.ok(runs.length === 2 && runs.every((run) => /, \d\d:\d\d$/.test(run)), runs.join())
  await tile('Steigen und fallen').getByText('1 / 1', { exact: true }).waitFor()
  await main.getByTitle('Vergleicht jeden Beitrag mit der vorigen Tiefenanalyse.').waitFor()
  assert.equal(await map(p).locator('.cst-dot.rising').count(), 1)
  await map(p).locator('.cst-dot.rising').click()
  const side = main.locator('.cst-top-row .cst-side')
  await side.getByRole('heading', { name: riser.title }).waitFor()
  await side.getByText('steigt', { exact: true }).waitFor()
  await pictures(page, 'second')

  // The file holds every article of this run.
  await main.getByRole('button', { name: 'Exportieren' }).first().click()
  await dialog.getByRole('button', { name: 'CSV', exact: true }).click()
  await windowFits(page, 'Datei')
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'CSV laden' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  assert.equal(csv.match(/^"?page"?[;,]/gm)?.length, listed.length + beside.length)
  assert.ok(csv.includes(riser.path))
  await page.keyboard.press('Escape')

  // Without the competitor its analyses are out of reach, and the task stays.
  await visit('/competitors')
  await main.getByRole('button', { name: /^Wettbewerber 1\/10/ }).click()
  await dialog.getByRole('button', { name: rival + ' entfernen' }).click()
  await dialog.getByText(rival, { exact: true }).waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await visit('/competitors/studies/2')
  await main.getByRole('heading', { name: 'Diese Tiefenanalyse ist nicht mehr da' }).waitFor()
  await pictures(page, 'removed')
  assert.equal(await map(p).count(), 0)
  const { rows } = await admin.query('SELECT FROM data.work_package WHERE workspace_id=$1', [
    site.fixture.a,
  ])
  assert.equal(rows.length, 1)
  assert.equal(await p.orders(), 0)
  assert.ok(web.asked.every((url) => url.startsWith(own) || url.startsWith(rival)))
  verify()
  p.clean()
})

await test('a competitor that refuses half way leaves a partial result that says so', async () => {
  await using p = await setUp()
  const { page, main, web, read } = p
  const verify = watchJourney(p.context)
  await p.list(listed, 3)
  web.refuseAfter = 8
  await choose(p)
  await main.getByRole('button', { name: 'Kostenlos starten' }).click()
  const notice = main.getByText('Teilergebnis', { exact: false }).first()
  await notice.waitFor(wait)
  await main.getByText('8 von 40', { exact: false }).first().waitFor()
  await main
    .getByText('Die Website erlaubt das automatische Lesen nicht', { exact: false })
    .first()
    .waitFor()
  await main.locator('.cst-news').getByRole('button', { name: 'Wettbewerber wählen' }).waitFor()
  // Nobody read the own website, so nobody says what it lacks.
  await main.getByText('Deine Seiten sind noch nicht eingelesen.', { exact: false }).first().waitFor()
  assert.equal(await main.getByText('weit weg', { exact: false }).count(), 0)
  // After the refusal nothing more is asked.
  assert.equal(read().length, 9)
  await map(p).locator('.cst-dot').first().waitFor()
  assert.equal(await map(p).locator('.cst-dot').count(), listed.length)
  await main.getByText('Noch kein klarer Unterschied').waitFor()
  await pictures(page, 'partial')
  assert.equal(await p.orders(), 0)
  verify()
  p.clean()
})
