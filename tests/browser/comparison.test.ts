// What the figures of a page compare with: one icon beside the period with the period before,
// the year before and nothing. It applies to the whole page, stands in the address and moves
// nothing, whatever is chosen.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { test } from 'node:test'
import type { Page, Request } from 'playwright'
import { PeriodRequest, PeriodResult } from '@crawlfoundry/contracts/sources'
import { featureClient } from '../features.ts'
import { googleFixture } from '../google.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { addClient } from './clients.ts'
import { overviewFixture } from './overview-fixture.ts'
import { comparison, periodPicker, periodsSettled } from './period.ts'
import { product } from './product.ts'
import { steady } from './steady.ts'

const shots = process.env.CF_SHOTS
const shot = async (page: Page, name: string) => {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: `${shots}/${name}.png` })
}
async function looks(page: Page, name: string, before?: () => Promise<unknown>) {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((mode) => (document.documentElement.dataset.theme = mode), theme)
      await verifyLayout(page, `${name} ${width} ${theme}`)
      await before?.()
      await shot(page, `${name}-${width}-${theme}`)
      if (before) await page.keyboard.press('Escape')
    }
  }
  await accessibility(page)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await page.setViewportSize({ width: 1440, height: 900 })
  // The periods unfold again after the narrow sizes.
  await page.locator('.period-picker .segment').waitFor()
}
const head =
  '.page-bar, .page-actions > *, .period-picker > :not([popover]), .period-picker .segment .btn'
const compared = async (page: Page, wanted: string | null) => {
  await page.waitForURL((url) => url.searchParams.get('compare') === wanted)
  await page.waitForLoadState('networkidle')
  await periodsSettled(page)
}

await test('one icon compares the whole overview, the dashboard and a client without moving the head', async () => {
  const google = googleFixture()
  google.state.daily = true
  await using p = await product(google.providers)
  const { page, site, context } = p
  const owner = await featureClient(site, 'owner')
  await overviewFixture(site, owner).connect('gsc', google.property)
  // The fixture knows no days of the year before. The page gets them like the server sends them.
  let known = true
  await page.route('**/sources/period', async (route) => {
    const request = PeriodRequest.parse(route.request().postDataJSON())
    const response = await route.fetch()
    if (request.compare !== 'year') return route.fulfill({ response })
    const result = PeriodResult.parse(await response.json())
    const day = (time: number) => new Date(time).toISOString().slice(0, 10)
    const to = Date.now() - 367 * 86400000
    result.comparison = known
      ? {
          period: { from: day(to - (request.span - 1) * 86400000), to: day(to) },
          values: { clicks: 10, impressions: 200, position: 8, ctr: 0.05 },
        }
      : { reason: 'no_comparison', availableFrom: day(Date.now() - 200 * 86400000) }
    await route.fulfill({ response, json: result })
  })
  // A source gives one report at a time. A second request meanwhile would wait for it.
  const reading = new Map<Request, string>()
  const doubled: string[] = []
  page.on('request', (request) => {
    if (!/\/sources\/period$/.test(request.url())) return
    const { feature, refresh } = PeriodRequest.parse(request.postDataJSON())
    if (!refresh) return
    const source = request.url() + ' ' + feature
    if ([...reading.values()].includes(source)) doubled.push(source)
    reading.set(request, source)
  })
  const ended = (request: Request) => void reading.delete(request)
  page.on('requestfinished', ended)
  page.on('requestfailed', ended)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(site.origin + '/#/uebersicht?tab=google&zeit=30&site=' + site.fixture.a)
  const compare = comparison(page)
  await compare.button.waitFor()
  await page.getByText('rosen pflegen').first().waitFor()
  await compared(page, null)
  // The overview opens with the period before. The state is told, never written beside the icon.
  assert.equal(await compare.state(), 'Vergleich: Zeitraum davor')
  assert.equal((await compare.button.innerText()).trim(), '')
  assert.equal(await compare.button.getAttribute('data-on'), 'true')
  await compare.button.hover()
  await page.getByRole('tooltip').getByText('Vergleich: Zeitraum davor').waitFor()
  await page.mouse.move(0, 0)
  const width = (await compare.button.boundingBox())!.width
  const still = steady(page, head + ', .gp-filters .field, .gp-filters .segment .btn')
  // The tables below the figures stay, whatever they compare with.
  const row = page.getByRole('row').filter({ hasText: 'rosen pflegen' }).first()
  await still('Menü', async () => {
    await compare.button.click()
    await compare.menu.waitFor()
  })
  assert.deepEqual(
    await compare.menu
      .getByRole('menuitemradio')
      .evaluateAll((list) =>
        list.map((entry) => [
          entry.querySelector('.compare-name')?.firstChild?.textContent,
          entry.getAttribute('aria-checked'),
        ]),
      ),
    [
      ['Zeitraum davor', 'true'],
      ['Vorjahr', 'false'],
      ['Ohne Vergleich', 'false'],
    ],
  )
  await page.keyboard.press('Escape')
  await compare.menu.waitFor({ state: 'hidden' })
  await looks(page, 'vergleich-menue', async () => {
    await compare.button.click()
    await compare.menu.waitFor()
  })

  const main = page.getByRole('main')
  // The closed menu names the choices too, so only what is on screen counts.
  const named = async (text: RegExp) =>
    (await main.getByText(text).filter({ visible: true }).count()) +
    (await main.getByTitle(text).filter({ visible: true }).count())
  assert.ok(await named(/Vorzeitraum/))
  await still('Vorjahr', async () => {
    await compare.choose('Vorjahr')
    await compared(page, 'year')
  })
  assert.equal(await compare.state(), 'Vergleich: Vorjahr')
  assert.equal((await compare.button.boundingBox())!.width, width)
  await row.waitFor()
  // Every earlier figure on the page is now the one of the year before.
  await main
    .getByTitle(/· Vorjahr \d/)
    .filter({ visible: true })
    .first()
    .waitFor()
  assert.equal(await named(/Vorzeitraum/), 0)
  await looks(page, 'vergleich-vorjahr')
  await still('Ohne', async () => {
    await compare.choose('Ohne Vergleich')
    await compared(page, 'none')
  })
  assert.equal(await compare.state(), 'Ohne Vergleich')
  assert.equal(await compare.button.getAttribute('data-on'), 'false')
  await row.waitFor()
  assert.equal(await named(/Vorjahr|Vorzeitraum/), 0)
  await looks(page, 'vergleich-ohne')
  // The address restores the choice, another period keeps it.
  await page.reload()
  await compare.button.waitFor()
  assert.equal(await compare.state(), 'Ohne Vergleich')
  await periodPicker(page).choose(90)
  await compared(page, 'none')
  await compare.choose('Zeitraum davor')
  await compared(page, null)
  // Google keeps 16 months. Beyond three of them there is no whole year before.
  await periodPicker(page).choose(180)
  await compared(page, null)
  await compare.button.click()
  assert.equal(await compare.entry('Vorjahr').isDisabled(), true)
  await compare
    .entry('Vorjahr')
    .getByText('Google hält nur 16 Monate. Das Vorjahr geht bis 3 Monate.')
    .waitFor()
  await page.keyboard.press('Escape')

  // Without measurements of last year the entry says from when it works.
  known = false
  await page.goto(site.origin + '/#/uebersicht?zeit=30&site=' + site.fixture.a)
  await compare.button.waitFor()
  await compared(page, null)
  await compare.button.click()
  await compare
    .entry('Vorjahr')
    .getByText(/^Möglich ab \p{L}+ \d{4}$/u)
    .waitFor()
  assert.equal(await compare.entry('Vorjahr').isDisabled(), true)
  await page.keyboard.press('Escape')
  await looks(page, 'vergleich-fehlt', async () => {
    await compare.button.click()
    await compare
      .entry('Vorjahr')
      .getByText(/^Möglich ab/)
      .waitFor()
  })
  // An address with the year keeps it, shows no wrong figure and says once why.
  await page.goto(site.origin + '/#/uebersicht?zeit=30&compare=year&site=' + site.fixture.a)
  await page.getByText(/^Für das Vorjahr fehlen hier noch Daten\. Möglich ab /).waitFor()
  assert.match((await compare.state()) ?? '', /^Vergleich: Vorjahr · Möglich ab /)
  assert.equal(await compare.button.getAttribute('data-on'), 'false')
  known = true

  // The dashboard and the page of a client compare the same way.
  const client = await addClient(page, site.origin, site.fixture.org, 'Gartenbau', [site.fixture.a])
  for (const [name, address] of [
    ['dashboard', '/?period=30'],
    ['kunde', '/o/studio-nord/clients?client=' + client + '&period=30'],
  ] as const) {
    await page.goto(site.origin + address)
    await compare.button.waitFor()
    await compared(page, null)
    assert.equal(await compare.state(), 'Vergleich: Zeitraum davor', name)
    for (const [choice, address] of [
      ['Vorjahr', 'year'],
      ['Ohne Vergleich', 'none'],
      ['Zeitraum davor', null],
    ] as const)
      await still(name + ' ' + choice, async () => {
        await compare.choose(choice)
        await compared(page, address)
      })
    await compare.choose('Vorjahr')
    await compared(page, 'year')
    await looks(page, 'vergleich-' + name)
  }

  assert.deepEqual(doubled, [])

  // A reader compares too, without starting any load.
  const reader = await context.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(reader.status(), 200)
  await page.goto(site.origin + '/#/uebersicht?zeit=30&site=' + site.fixture.a)
  await page.reload()
  await compare.button.waitFor()
  await compare.choose('Vorjahr')
  await compared(page, 'year')
  assert.match((await compare.state()) ?? '', /^Vergleich: Vorjahr/)
  p.clean()
})
