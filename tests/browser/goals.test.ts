import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright'
import { GoalAnswer } from '@crawlfoundry/contracts/visitor-goals'
import { featureClient } from '../features.ts'
import { googleFixture } from '../google.ts'
import { googleVisits, type VisitsOptions } from '../google-visits.ts'
import { pictures } from './browser.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'
import { switchLanguage, switchTheme } from './language.ts'

const last = '2026-11-17'

async function goals(visits: Omit<VisitsOptions, 'last'>) {
  const google = googleFixture()
  google.state.visits = googleVisits({ last, ...visits })
  const p = await product(google.providers, undefined, undefined, { open: false })
  const { page, site } = p
  const main = page.getByRole('main')
  return {
    ...p,
    main,
    address: site.origin + '/#/uebersicht?tab=ziele&site=' + site.fixture.a,
    connect: async () => overviewFixture(site, await featureClient(site, 'owner')).connect('ga4', '42'),
    tile: (name: string) =>
      main.locator('.gl-tiles').getByRole('button', { name: new RegExp('^' + name) }),
    // Waits for the figures that an action asks the server for.
    figures: async (act: () => Promise<unknown>) => {
      const answered = page.waitForResponse((reply) => /\/goals\?/.test(reply.url()))
      await act()
      const reply = await answered
      await main.locator('.gl-page[aria-busy=false]').waitFor()
      return GoalAnswer.parse(await reply.json())
    },
    shot: async (name: string, width = 1440) => {
      if (!pictures) return
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => scrollTo(0, 0))
      await page.screenshot({
        path: `.agent-work/staging/browser/${name}-${width}.png`,
        fullPage: !(await p.dialog.count()),
      })
      await page.setViewportSize({ width: 1440, height: 940 })
    },
    [Symbol.asyncDispose]: () => p[Symbol.asyncDispose](),
  }
}
// Place and size of everything that must not move while somebody chooses.
const places = (page: Page, parts: string) =>
  page.evaluate((parts) => {
    const top = document.querySelector('main')?.getBoundingClientRect().top ?? 0
    return [...document.querySelectorAll(parts)].map((element) => {
      const box = element.getBoundingClientRect()
      return [element.className, box.x, box.y - top, box.width, box.height].map((value) =>
        typeof value === 'number' ? Math.round(value) : String(value),
      )
    })
  }, parts)
const surfaces =
  '.gl-page .panel, .gl-tiles, .gl-tiles > *, .gl-tools > *, .gl-part .btn, .flow-chart, .flow-sources, .flow-targets, .daily-section'
// Of all channels or of one: every row of the flow stays where it is.
const rows = '.flow-sources li, .flow-targets tr'

await test('channel, part, steps and figure choose together, and nothing moves', async (suite) => {
  await using p = await goals({ days: 62, shop: { perHundred: 1.5, value: 60 } })
  const { page, main, site, screens, shot, tile, figures } = p
  await p.connect()
  await page.goto(p.address)
  await main.getByRole('heading', { name: 'Vom Kanal zum Ziel' }).waitFor()
  await page.waitForURL((url) => url.pathname.endsWith('/overview/goals'))
  await screens('goals')
  await shot('goals', 390)
  await page.evaluate(() => document.fonts.ready)
  const before = await places(page, surfaces)
  const flow = await places(page, rows)
  const still = async () => assert.deepEqual(await places(page, surfaces), before)
  const [visits] = await tile('Besuche').locator('.figure').allTextContents()

  await suite.test('a channel limits the course, the flow and the lists', async () => {
    const button = main.getByRole('button', { name: /^Organische Suche/ })
    const { report } = await figures(() => button.click())
    assert.equal(report?.channel, 'Organic Search')
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    assert.equal(await main.getByRole('combobox', { name: 'Kanal' }).inputValue(), 'Organic Search')
    assert.notEqual(await tile('Besuche').locator('.figure').textContent(), visits)
    assert.equal(new URL(page.url()).searchParams.get('via'), 'Organic Search')
    await still()
    assert.deepEqual(await places(page, rows), flow)
    await shot('goals-channel')
    // The same button shows everything again.
    await button.click()
    await page.waitForURL((url) => !url.searchParams.has('via'))
    await main.locator('.gl-page[aria-busy=false]').waitFor()
    assert.equal(await tile('Besuche').locator('.figure').textContent(), visits)
    await still()
  })

  await suite.test('a part is chosen by pulling across the course or with the keyboard', async () => {
    const plot = main.locator('.gl-course .daily-frame > input[type=range]')
    const box = await plot.boundingBox()
    assert.ok(box)
    const { report: part } = await figures(async () => {
      await page.mouse.move(box.x + box.width * 0.5, box.y + 60)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.6, box.y + 70)
      await page.mouse.move(box.x + box.width * 0.75, box.y + 70)
      await page.mouse.up()
    })
    assert.ok(part?.section)
    assert.ok(part.section.from > part.period.from && part.section.to < part.period.to)
    assert.equal(new URL(page.url()).searchParams.get('start'), part.section.from)
    await main.getByText(/^Alle Zahlen gelten für/).waitFor()
    await still()
    await shot('goals-part')
    const end = main.getByRole('slider', { name: 'Ende des Abschnitts' })
    const next = await figures(async () => {
      await end.focus()
      await page.keyboard.press('ArrowLeft')
    })
    assert.ok(next.report?.section && next.report.section.to < part.section.to)
    await still()
    await main.getByRole('button', { name: 'Ganzer Zeitraum' }).click()
    await page.waitForURL((url) => !url.searchParams.has('start'))
    await main.locator('.gl-page[aria-busy=false]').waitFor()
    assert.equal(await tile('Besuche').locator('.figure').textContent(), visits)
    await still()
  })

  await suite.test('steps and figure change the course in place', async () => {
    const { report } = await figures(() => main.getByRole('button', { name: 'Wochen' }).click())
    assert.equal(report?.interval, 'week')
    await main.getByRole('heading', { name: 'Ziele erreicht je Woche' }).waitFor()
    await still()
    await figures(() => main.getByRole('button', { name: 'Tage', exact: true }).click()).catch(
      () => null,
    )
    await tile('Umsatz').click()
    await main.getByRole('heading', { name: 'Umsatz je Tag' }).waitFor()
    await main.getByRole('columnheader', { name: 'Umsatz' }).waitFor()
    await still()
    await shot('goals-revenue')
  })

  await suite.test('all first pages open in a window', async () => {
    await main.getByRole('button', { name: 'Weitere Seiten' }).click()
    await p.dialog.getByRole('row').nth(9).waitFor()
    await shot('goals-pages')
    await p.dialog.getByRole('button', { name: 'Schließen' }).click()
  })

  await suite.test('the visitors show visits a day and every list in one card', async () => {
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
    await main.getByRole('heading', { name: 'Besuche je Tag' }).waitFor()
    await screens('visitors')
    const card = '.mv-table, .mv-shares .panel'
    const size = await places(page, card)
    for (const [name, content] of [
      ['Kanäle', 'Organische Suche'],
      ['Ereignisse', 'Datei heruntergeladen'],
    ] as const) {
      await main.getByRole('button', { name, exact: true }).click()
      await main.getByText(content, { exact: true }).waitFor()
      assert.deepEqual(await places(page, card), size)
      await shot('visitors-' + (name === 'Kanäle' ? 'channels' : 'events'))
    }
    await page.goto(p.address)
    await main.getByRole('heading', { name: 'Vom Kanal zum Ziel' }).waitFor()
  })

  await suite.test('dark, in English and on a phone', async () => {
    await switchTheme(p.page, 'dark')
    await shot('goals-dark')
    await shot('goals-dark', 390)
    await switchLanguage(p.page, 'EN')
    await main.getByRole('heading', { name: 'From channel to goal' }).waitFor()
    await screens('goals-en')
    await page.goto(site.origin + '/#/uebersicht?tab=ziele&zeit=365&site=' + site.fixture.a)
    await main.getByRole('heading', { name: 'Weekly Goals reached' }).waitFor()
    await shot('goals-year')
    await page.goto(site.origin + '/#/uebersicht?tab=besucher&site=' + site.fixture.a)
    await main.getByRole('button', { name: 'Events', exact: true }).click()
    await main.getByText('File downloaded', { exact: true }).waitFor()
    await shot('visitors-en-dark')
    await shot('visitors-en-dark', 390)
  })
  p.clean()
})

await test('from no connection to own goals, all in the same place', async (suite) => {
  await using p = await goals({
    days: 62,
    events: [
      { name: 'newsletter_anmeldung', perHundred: 2.4 },
      { name: 'kontakt_formular', perHundred: 1.1 },
      { name: 'file_download', perHundred: 1.6 },
    ],
  })
  const { page, main, dialog, screens, shot, tile } = p

  await suite.test('without a source it can be connected right here', async () => {
    await page.goto(p.address)
    await main.getByRole('button', { name: 'Mit Google verbinden' }).waitFor()
    await screens('goals-unconnected')
  })

  await suite.test('without a marked event the choice is one step away', async () => {
    await p.connect()
    await page.reload()
    await main.getByRole('heading', { name: 'Noch zählt nichts als Ziel' }).waitFor()
    await screens('goals-none')
    await main.getByRole('button', { name: 'Ziele festlegen' }).click()
    await dialog.getByText('newsletter_anmeldung').waitFor()
    const parts = 'dialog[open], .gl-choice > *, .gl-events > li'
    const before = await places(page, parts)
    await dialog.getByRole('checkbox', { name: /^Newsletter Anmeldung/ }).check()
    await dialog.getByRole('button', { name: 'Bezeichnung von Newsletter Anmeldung ändern' }).click()
    await dialog
      .getByRole('textbox', { name: 'Bezeichnung für newsletter_anmeldung' })
      .fill('Newsletter')
    assert.deepEqual(await places(page, parts), before)
    await shot('goals-choose')
    await shot('goals-choose', 390)
    const height = (await places(page, 'dialog[open]'))[0]
    await dialog.getByRole('searchbox').fill('gibt es nicht')
    await dialog.getByText('Kein Ereignis gefunden').waitFor()
    assert.deepEqual((await places(page, 'dialog[open]'))[0], height)
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await main.locator('.gl-lists').getByText('Newsletter', { exact: true }).waitFor()
    // Without a shop the rate stands where purchases and revenue would.
    await tile('Ziele je 100 Besuche').waitFor()
    assert.equal(await tile('Umsatz').count(), 0)
    await screens('goals-own')
    // The visitors call it by the same name.
    await main.getByRole('button', { name: 'Besucher', exact: true }).click()
    await main.getByRole('button', { name: 'Ereignisse', exact: true }).click()
    await main.locator('.mv-events').getByText('Newsletter', { exact: true }).waitFor()
    await page.goto(p.address)
  })

  // What the server says about a period that is not complete.
  const report = async (change: (answer: GoalAnswer) => GoalAnswer) => {
    await page.unrouteAll({ behavior: 'wait' })
    await page.route(/\/goals\?/, async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: change(GoalAnswer.parse(await response.json())) })
    })
    await page.reload()
  }
  await suite.test('a period without goals says why', async () => {
    await report((answer) => ({ ...answer, state: 'not_delivered', report: null }))
    await main.getByText('Google Analytics hat die Ziele gerade nicht geliefert').waitFor()
    await shot('goals-refused')
    await page.unrouteAll({ behavior: 'wait' })
  })
  p.clean()
})

await test('many pages and channels keep the room of a few', async () => {
  const channels = ['Organic Search', 'Direct', 'Referral', 'Paid Search', 'Organic Social', 'Email']
  const more = ['Display', 'Cross-network', 'Affiliates', 'Organic Video', 'Paid Social', 'Unassigned']
  await using p = await goals({
    days: 62,
    channels: [...channels, ...more].map((name, index) => [name, 900 / (index + 1)]),
    pages: Array.from({ length: 40 }, (_, index) =>
      index ? `/ratgeber/${'sehr-langer-abschnitt-'.repeat((index % 4) + 1)}${index}/` : '/',
    ),
    events: Array.from({ length: 14 }, (_, index) => ({
      name: 'formular_nummer_' + index,
      perHundred: 4 / (index + 1),
      marked: true,
    })),
    shop: { perHundred: 2.5, value: 2400 },
    withheld: true,
  })
  const { page, main } = p
  await p.connect()
  await page.goto(p.address)
  await main.getByRole('heading', { name: 'Vom Kanal zum Ziel' }).waitFor()
  await p.screens('goals-many')
  p.clean()
})
