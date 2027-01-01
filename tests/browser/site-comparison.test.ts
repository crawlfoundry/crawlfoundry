// Pages of the website beside pages of its competitors: from the empty card over the running crawl
// to the window with every value, and nothing moves when somebody chooses something.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { Client } from 'pg'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { policy } from '@crawlfoundry/core'
import { readComparedPage } from '@crawlfoundry/core/site-comparisons'
import { openDatabase, work } from '@crawlfoundry/database'
import { competitors } from '../db/site-comparison-fixture.ts'
import { accessibility, verifyLayout, windowFits } from './checks.ts'
import { pictures } from './browser.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'
import { switchLanguage, switchTheme } from './language.ts'

const own = 'garten-wiesen.auditfixture'
const beet = 'beetfreunde.auditfixture'
const moos = 'gartenhaus-moosbach.auditfixture'
const daumen = 'gruener-daumen.auditfixture'
const blog = 'kleiner-gartenblog.auditfixture'
const paths = [
  ...['rosen', 'hochbeet-anlegen', 'werkzeug/spaten', 'ratgeber/rosen-schneiden-im-fruehjahr'],
  ...['saatgut', 'kompost', 'balkon/kraeuterkasten', 'teich', 'gutscheine', 'versand', 'kontakt'],
]
type Look = { title?: number; text?: number; h1?: number; bare?: number; ld?: boolean; kb?: number }
const html = ({ title = 1, text = 1, h1 = 1, bare = 0, ld = true, kb = 40 }: Look, links: string[]) =>
  `<html lang="de"><head>${'<title>Garten</title>'.repeat(title)}
   ${'<meta name="description" content="Alles für den Garten">'.repeat(text)}
   ${ld ? '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"G"}</script>' : ''}
   <link rel="stylesheet" href="/a.css"><script src="/a.js"></script><script src="/b.js"></script></head>
   <body>${'<h1>Garten</h1>'.repeat(h1)}<p>Alles für den Garten</p>${'<img src="/x.jpg">'.repeat(bare)}
   ${'<img src="/y.jpg" alt="Beet">'.repeat(6)}${links.map((path) => `<a href="/${path}">${path}</a>`).join('')}
   <!--${'x'.repeat(kb * 1000)}--></body></html>`
// How each website looks on its n-th page.
const looks: Record<string, (n: number) => Look & { ms: number }> = {
  [own]: (n) => ({ ms: 620 + n * 90, bare: n % 3, ld: n < 4, text: n % 4 ? 1 : 0, kb: 60 + n * 9 }),
  [beet]: (n) => ({ ms: 180 + n * 20, kb: 34 }),
  [moos]: (n) => ({ ms: 1500 + n * 160, title: n % 3 ? 1 : 0, h1: 2, ld: false, kb: 510 }),
  [daumen]: (n) => ({ ms: 740 + n * 30, text: n % 2, ld: n % 2 === 0 }),
}

await test('pages beside competitors: empty, running, side by side and one website', async () => {
  await using p = await product()
  const { site, page, accept, dialog } = p
  const { a } = site.fixture
  await using cleanup = new AsyncDisposableStack()
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  cleanup.defer(() => admin.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  cleanup.defer(() => worker.close())
  await work.markSiteCrawl(worker, true)
  await competitors({ admin }, a, [], own)

  const fetch: FetchPage = async (job, _signal, authorize) => {
    assert.equal(await authorize?.(), true)
    const { hostname } = new URL(job.origin)
    const look = looks[hostname]
    if (!look) return { ok: false, reason: 'robots' }
    const n = paths.indexOf(job.path.slice(1)) + 1
    const { ms, ...rest } = look(n)
    const body = html(rest, hostname === daumen ? paths.slice(0, 4) : paths)
    const response = { ttfb: ms, transferred: body.length }
    return { ok: true, path: job.path, status: 200, redirects: 0, html: body, response }
  }
  let clock = Date.now() + 1000
  const crawl = async (pages = Infinity) => {
    for (let idle = 0; idle < 2 && pages > 0; idle++, clock += 5001)
      while (pages > 0 && (await readComparedPage(worker, fetch, new AbortController().signal, clock))) {
        idle = -1
        pages--
      }
  }
  const shot = async (name: string, target: Page = page) => {
    if (pictures)
      await target.screenshot({ path: `.agent-work/staging/browser/${name}.png`, fullPage: true })
  }
  const sizes = async (name: string, widths = [1440, 1024, 390]) => {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      await verifyLayout(page, name + ' ' + String(width))
      await shot(name + '-' + String(width))
    }
    await page.setViewportSize({ width: 1440, height: 940 })
    await accessibility(page)
  }
  const open = async (search = '') => {
    await page.goto(site.origin + '/#/audit?site=' + a + '&ansicht=leistung' + search)
    await page.reload()
    await page.getByRole('button', { name: 'Echte Besucher', exact: true }).click()
  }

  // What Chrome users wait, so that both comparisons share one card.
  await competitors({ admin }, a, [beet, moos, daumen, blog], own)
  await admin.query(
    `WITH s AS (INSERT INTO data.chrome_speed(workspace_id,host,device,origin,checked_at)
       SELECT $1,h.host,d,'https://'||h.host,$3 FROM unnest($2::text[]) h(host),unnest(ARRAY['phone','all']) d
       RETURNING id,host)
     INSERT INTO data.chrome_speed_week SELECT s.id,current_date-30-7*v,current_date-3-7*v,
       jsonb_build_object('lcp',jsonb_build_array(1500+300*array_position($2::text[],s.host)+40*v,750,80),
         'inp',jsonb_build_array(120+30*array_position($2::text[],s.host),800,60),
         'cls',jsonb_build_array(0.04*array_position($2::text[],s.host),780,90))
     FROM s,generate_series(0,20) v`,
    [a, [own, beet, moos, daumen], Date.now()],
  )
  await open()
  const card = page.locator('.rv-compare')
  const what = card.getByRole('group', { name: 'Was verglichen wird' })
  const speeds = card.getByRole('table', { name: 'Vergleich', exact: true })
  const pages = card.getByRole('table', { name: 'Seiten im Vergleich' })
  await speeds.getByText(beet).waitFor()
  await card.getByText('Noch kein Seitenvergleich').waitFor({ state: 'attached' })
  const still = steady(
    page,
    '.page-tools, .rv-card, .rv-top > .panel, .rv-chart svg, .rv-compare .segment',
  )
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 940 })
    // ResizeObserver adjusts the chart's view box after the viewport changes.
    await page.waitForFunction(() => {
      const svg = document.querySelector<SVGSVGElement>('.rv-chart svg.ca-plot')
      return svg && svg.viewBox.baseVal.width === Math.round(svg.getBoundingClientRect().width)
    })
    await still(`the pages instead of the loading times ${width}`, async () => {
      await what.getByRole('button', { name: 'Seiten' }).click()
      await card.getByText('Noch kein Seitenvergleich').waitFor()
      await page.waitForURL(/against=pages/)
    })
    await still(`the loading times again ${width}`, async () => {
      await what.getByRole('button', { name: 'Ladezeit' }).click()
      await speeds.getByText(beet).waitFor()
    })
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await what.getByRole('button', { name: 'Seiten' }).click()
  await sizes('seiten-leer')

  // The crawl starts on a click only, and the card says how far it is.
  await still('the crawl starts', async () => {
    await card.getByRole('button', { name: 'Seiten vergleichen' }).click()
    await pages.getByText('0 von 1 gelesen').first().waitFor()
  })
  assert.ok(await card.getByRole('button', { name: 'Seiten werden gelesen …' }).isDisabled())
  await crawl(14)
  await still('pages arrive', () =>
    pages
      .getByText(/^[1-9] von \d+ gelesen$/)
      .first()
      .waitFor(),
  )
  await sizes('seiten-laeuft', [1440, 390])
  await crawl()
  await still('the crawl ends', async () => {
    await pages.getByText('Lesen per robots.txt verboten').waitFor()
    await pages.getByText('10 von 10').waitFor()
  })
  await sizes('seiten-karte')
  await still('another order', () => pages.getByRole('button', { name: 'Ohne Befund' }).click())

  // Every value of every website, and the pages of one.
  await pages.getByRole('button', { name: own }).click()
  const pagesOf = (host: string) => dialog.getByRole('table', { name: 'Gelesene Seiten von ' + host })
  await pagesOf(own).getByRole('link', { name: '/hochbeet-anlegen' }).waitFor()
  await shot('seiten-fenster-1440')
  await accessibility(page)
  const website = dialog.getByRole('combobox', { name: 'Website' })

  const inside = steady(page, 'dialog[open], dialog .segment, dialog .layers')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 940 })
    await windowFits(page, 'window ' + String(width))
    for (const host of [moos, daumen, own])
      await inside(`${host} ${width}`, async () => {
        await website.selectOption(host)
        await pagesOf(host).waitFor()
      })
    await inside(`every website ${width}`, async () => {
      await dialog.getByRole('button', { name: /^Websites/ }).click()
      await dialog.getByRole('table', { name: 'Seiten im Vergleich' }).waitFor()
    })
    await verifyLayout(page, 'every website ' + String(width))
    // A website of this list opens its pages.
    await inside(`back to the pages ${width}`, async () => {
      await dialog.getByRole('button', { name: own }).click()
      await pagesOf(own).waitFor()
    })
    await verifyLayout(page, 'window ' + String(width))
  }
  await shot('seiten-fenster-390')
  await page.setViewportSize({ width: 1440, height: 940 })
  await website.selectOption(moos)
  await dialog.getByRole('list', { name: 'Befunde' }).getByText('10 Seiten').first().waitFor()
  await shot('seiten-fenster-anderer-1440')
  // Who could not be read has no pages to show, only the reason.
  await website.selectOption(blog)
  await pagesOf(blog).getByText('Lesen per robots.txt verboten').waitFor()
  await accept('Schließen')

  // The address brings the same view back, in English and in the dark as well.
  await page.reload()
  await pages.getByText('10 von 10').waitFor()
  await switchLanguage(page, 'EN')
  await switchTheme(page, 'dark')
  const table = card.getByRole('table', { name: 'Pages compared' })
  await table.getByText('10 of 10').waitFor()
  await sizes('seiten-karte-en-dunkel')
  await table.getByRole('button', { name: own }).click()
  await dialog.getByRole('table', { name: 'Pages read of ' + own }).waitFor()
  await shot('seiten-fenster-en-dunkel-1440')
  await accessibility(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('seiten-fenster-en-dunkel-390')
  p.clean()
})
