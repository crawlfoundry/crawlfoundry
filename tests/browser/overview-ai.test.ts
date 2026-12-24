import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SourceState } from '@crawlfoundry/contracts/sources'
import { featureClient } from '../features.ts'
import { googleFixture } from '../google.ts'
import { overviewFixture } from './overview-fixture.ts'
import { product } from './product.ts'

await test('the AI tab keeps its figures while a period loads and names a source in trouble', async () => {
  const { providers } = googleFixture()
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page, visible, screens } = p
  const { a } = site.fixture
  const fill = overviewFixture(site, await featureClient(site, 'owner'))
  await fill.visibility()
  await fill.connect('ga4', '42')
  const main = page.getByRole('main')
  const address = site.origin + '/#/uebersicht?tab=ki&site=' + a
  const panel = (title: string) =>
    main.locator('.oa-panel').filter({ has: page.getByRole('heading', { name: title }) })
  const answers = panel('Nennen dich KI-Assistenten?')
  const visits = panel('Kommen Besucher über KI?')
  await page.goto(address)
  await answers.getByText('Assistant A').first().waitFor()
  await visits.getByText('In diesem Zeitraum kam kein erkennbarer Besuch aus einem KI-Dienst.').waitFor()

  // While the next period is on its way, the choice keeps its focus and both surfaces stay.
  const arrived = Promise.withResolvers<void>()
  await page.route('**/sources/period', async (route) => {
    await arrived.promise
    await route.continue()
  })
  const asked = page.waitForRequest((request) => request.url().endsWith('/sources/period'))
  const picker = main.getByRole('group', { name: 'Zeitraum für den Verlauf' })
  const longer = picker.getByRole('button').nth(2)
  await longer.focus()
  await page.keyboard.press('Enter')
  await asked
  assert.equal(await longer.getAttribute('aria-pressed'), 'true')
  assert.equal(await longer.evaluate((button) => button === document.activeElement), true)
  await answers.waitFor()
  await visits.waitFor()
  arrived.resolve()
  await visits.getByText('In diesem Zeitraum kam kein erkennbarer Besuch aus einem KI-Dienst.').waitFor()
  assert.equal(await longer.evaluate((button) => button === document.activeElement), true)
  await page.unrouteAll({ behavior: 'wait' })

  // Changes what the server says about the source of the visits.
  const status = '**/sources/monitoring'
  const report = async (change: (state: SourceState) => SourceState) => {
    // The page also reads on its own. An answer on its way ends first, or two sides would send it.
    await page.unrouteAll({ behavior: 'wait' })
    await page.route(status, async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: change(SourceState.parse(await response.json())) })
    })
    await page.goto(address)
    await page.reload()
  }

  // Trouble with the source must not look like a period without visits.
  await report((state) => ({
    ...state,
    source: state.source && { ...state.source, failure: 'access' },
  }))
  await main.getByRole('alert').waitFor()
  await visits.getByText('Deine Besucherquelle liefert gerade keine Werte.').waitFor()
  assert.equal(await visits.getByText(/kein erkennbarer Besuch/).count(), 0)
  await answers.waitFor()
  await screens('overview-ai-trouble')
  await visits.getByRole('link', { name: 'Zur Besucherquelle' }).click()
  await page.waitForURL((url) => url.pathname.endsWith('/overview/visitors'))

  // Without a source of the installation the right to connect does not help.
  await report((state) => ({ ...state, source: null, install: null, providers: [] }))
  await visible('Einrichten kann die Person, die diese Installation betreibt.')
  assert.equal(await main.getByRole('button', { name: 'Besucherquelle verbinden' }).count(), 0)
  await answers.waitFor()
  await screens('overview-ai-operator')
  p.clean()
})
