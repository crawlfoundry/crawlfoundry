import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { seedProfiles } from './domain-view-seed.ts'

const shots = '.agent-work/staging/domain-overview-build/shots/'
const rivals = [
  'gartenwelt.example',
  'rosenhof.example',
  'beetfreunde.example',
  'pflanzenmarkt.example',
  'saatgut-shop.example',
  'gruenzeug.example',
  'hofladen.example',
]
const all = {
  ranked: 1,
  totals: 1,
  history: 1,
  pages: 1,
  rivals: 1,
  gap: 1,
  linkTotals: 1,
  anchors: 1,
  referrers: 1,
  linkPages: 1,
  linkHistory: 1,
}

await test('domain overview: tabs as addresses, own and foreign domains, stale and missing blocks with prices', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, visible } = p
  await mkdir(shots, { recursive: true })
  const ws = site.fixture.a
  const data = Dashboard.parse(await (await page.request.get(site.origin + '/api/v1/dashboard')).json())
  const own = data.sites.find((row) => row.workspaceId === ws)
  assert.ok(own)
  await seedProfiles(site.urls.migrate, ws, [
    {
      domain: own.domain,
      scale: 1,
      seed: 7,
      ages: { ...all, linkDays: 0, linkChanges: 0 },
      rivals,
      brand: 'gartenglück',
    },
    ...rivals.map((domain, i) => ({
      domain,
      scale: 1.8 - i * 0.22,
      seed: 20 + i,
      ages: i === 0 ? all : { totals: 3, linkTotals: 3, history: 3 },
      rivals: [own.domain, ...rivals.filter((r) => r !== domain)].slice(0, 6),
    })),
    // Older key figures and no pages: the partly stale foreign domain.
    {
      domain: 'blumenwiese.example',
      scale: 0.7,
      seed: 99,
      ages: { ranked: 2, totals: 45, history: 45, rivals: 45, linkTotals: 20, linkHistory: 2 },
      rivals: rivals.slice(0, 5),
    },
  ])
  const open = async (query: string) => {
    await page.goto(site.origin + '/#/domain?site=' + ws + '&kwMarket=DE&kwLanguage=de&zeit=480' + query)
    await page.waitForLoadState('networkidle')
  }
  // The page title always stays visible in the head.
  const titled = async () => {
    const title = page.locator('.page-bar > h1')
    const box = await title.boundingBox()
    assert.ok(box && box.width > 40, 'the head shows its title')
  }
  const theme = (dark: boolean) =>
    page.evaluate((d) => (document.documentElement.dataset.theme = d ? 'dark' : 'light'), dark)

  // Each tab is an address. The head keeps its place when switching.
  const tabs = [
    ['overview', ''],
    ['opportunities', '&doTab=opportunities'],
    ['rankings', '&doTab=rankings'],
    ['market', '&doTab=market'],
    ['history', '&doTab=history'],
  ] as const
  let head: number | undefined
  for (const [name, query] of tabs) {
    await open(query)
    await visible('Datenstand')
    const box = await page.locator('.page-head').boundingBox()
    assert.ok(box)
    head ??= box.height
    assert.equal(Math.round(box.height), Math.round(head), name + ' keeps the head height')
    await verifyLayout(page, 'domain ' + name)
    await titled()
    await page.screenshot({ path: shots + name + '-hell.png', fullPage: true })
  }
  // The history draws the daily links with gained and lost domains.
  await visible('Links je Tag')
  await visible('Neu und verloren')
  // The competitor switch keeps one line.
  await open('')
  const switcher = page
    .locator('.dv-card')
    .filter({ hasText: 'Wettbewerber' })
    .locator('.dv-switch .segment')
  const line = await switcher.first().boundingBox()
  assert.ok(line && line.height < 48, 'the competitor switch keeps one line')
  // A tab link carries its own address.
  const market = page
    .getByRole('tab', { name: 'Markt' })
    .or(page.getByRole('link', { name: 'Markt' }))
    .first()
  assert.match((await market.getAttribute('href')) ?? '', /domain\/market|doTab=market/)

  await open('')
  await theme(true)
  await page.waitForTimeout(300)
  await page.screenshot({ path: shots + 'overview-dunkel.png', fullPage: true })
  await theme(false)

  // No data status under cards, no rating capsules.
  assert.equal(await page.locator('.dv-card .badge').count(), 0)

  // Keywords can be chosen and handed on.
  await page
    .locator('.dv-card')
    .filter({ hasText: 'Top-Keywords' })
    .locator('input[type=checkbox]')
    .nth(1)
    .check()
  await visible('1 ausgewählt')
  await visible('Beobachten')

  // A foreign domain with complete data.
  await open('&term=' + rivals[0])
  await visible('Datenstand')
  await page.screenshot({ path: shots + 'fremd-hell.png', fullPage: true })

  // Partly stale: older blocks offer a fetch with price, missing ones keep their place.
  await open('&term=blumenwiese.example')
  await visible('Datenstand')
  const fetch = page.getByRole('button', { name: /^Abrufen · / }).first()
  await fetch.waitFor()
  assert.match((await fetch.textContent()) ?? '', /\d,\d\d\s€/)
  await verifyLayout(page, 'domain stale')
  await titled()
  await page.screenshot({ path: shots + 'teilweise-veraltet-hell.png', fullPage: true })

  // The confirmation lists each module with its price before anything is bought.
  await page.getByRole('button', { name: /^Aktualisieren · / }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Höchstpreis').waitFor()
  await page.screenshot({ path: shots + 'kauf-dialog-hell.png' })
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()

  // Nothing saved: one card with what a fetch brings and costs.
  await open('&term=blumenhaus.example')
  await visible('Noch keine Marktdaten für blumenhaus.example')
  await titled()
  await page.getByRole('button', { name: /^Alles abrufen · / }).waitFor()
  await page.screenshot({ path: shots + 'leer-hell.png', fullPage: true })

  // Another workspace never reads this profile.
  const foreign = await page.request.post(
    site.origin + '/api/v1/workspaces/' + site.fixture.b + '/domain-profile/prices',
    {
      headers: {
        origin: site.origin,
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': own.accessRevision,
      },
      data: {
        domain: own.domain,
        group: 'keywords',
        market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
      },
    },
  )
  assert.notEqual(foreign.status(), 200)
})
