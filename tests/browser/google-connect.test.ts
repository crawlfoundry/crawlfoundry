// One sign-in at Google connects Search Console and Analytics in one window. Whatever Google
// answers, the window opens again over the view where somebody started.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConnectResult } from '@crawlfoundry/contracts/sources'
import { featureClient, ok } from '../features.ts'
import { googleFixture } from '../google.ts'
import { analyticsFixture } from '../tracking.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

type Answer = 'both' | 'gsc' | 'ga4' | 'cancelled'
const consoleName = 'Google Search Console'
const analyticsName = 'Google Analytics 4'

async function google(first: Answer = 'both') {
  const fixture = googleFixture()
  const { scope } = fixture
  const asked: string[][] = []
  const answers = { next: first }
  const providers = { ...analyticsFixture().providers, ...fixture.providers }
  const p = await product(providers, () => 'fixture-' + answers.next)
  const { page, context, site } = p
  await context.route('https://accounts.google.com/**', async (route) => {
    const args = new URL(route.request().url()).searchParams
    asked.push(
      (args.get('scope') ?? '')
        .split(' ')
        .map((value) => (value === scope.gsc ? 'gsc' : value === scope.ga4 ? 'ga4' : value))
        .sort(),
    )
    if (answers.next !== 'cancelled') return route.fallback()
    const params = new URLSearchParams({ state: args.get('state') ?? '', error: 'access_denied' })
    await route.fulfill({
      status: 303,
      headers: { location: args.get('redirect_uri') + '?' + params.toString() },
    })
  })
  const connected: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/sources/connect')) connected.push(request.url())
  })
  const main = page.getByRole('main')
  const guide = guided(page, 'google')
  const { window } = guide
  return {
    ...p,
    ...fixture,
    guide,
    asked,
    answers,
    connected,
    main,
    property: (name: string) => window.getByRole('combobox', { name: 'Property für ' + name }),
    at: (path: string) =>
      site.origin + '/#' + path + (path.includes('?') ? '&' : '?') + 'site=' + site.fixture.a,
    primary: async (...labels: string[]) =>
      assert.deepEqual(await window.locator('.btn.primary').allInnerTexts(), labels),
    start: (name = 'Mit Google verbinden') =>
      main.getByRole('button', { name, exact: true }).first().click(),
    sign: () => guide.press('Bei Google anmelden'),
    clean() {
      assert.doesNotMatch(page.url(), /google=|missing=|reason=/)
      p.clean()
    },
    // An answer of a test has to come from the version that is open.
    async headers() {
      const release = await page.locator('meta[name=cf-release]').getAttribute('content')
      return { 'X-Crawl-Release': release ?? '' }
    },
  }
}

await test('one sign-in connects both services, and nothing is asked twice', async () => {
  await using g = await google()
  const { page, guide, property, visible } = g
  await page.goto(g.at('/uebersicht?tab=google'))
  await visible('Noch keine Suchdaten')
  await g.start()
  await guide.title('Bei Google anmelden')
  await g.primary('Bei Google anmelden')
  await guide.window.getByText('Setze beide Haken.').waitFor()
  const look = guide.window.getByRole('link', { name: 'bei Google' })
  assert.equal(await look.getAttribute('href'), 'https://search.google.com/search-console')
  await guide.looks('login')
  await g.sign()
  // Back from Google the window goes on with the next open step.
  await guide.title('Gehört das zu garten.example?')
  assert.deepEqual(g.asked, [['ga4', 'gsc']])
  assert.equal(await property(consoleName).locator('option:checked').innerText(), 'garten.example')
  assert.equal(await property(analyticsName).locator('option:checked').innerText(), 'Garten Analytics')
  await g.primary('Verbinden')
  await guide.looks('zuordnen')

  // Nothing is lost by a click beside the window or by a reload.
  await page.mouse.click(5, 5)
  await guide.window.waitFor({ state: 'hidden' })
  await g.start()
  await guide.title('Gehört das zu garten.example?')
  await page.reload()
  await guide.title('Gehört das zu garten.example?')
  assert.equal(g.asked.length, 1)
  assert.equal(g.connected.length, 0)

  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
  assert.equal(g.connected.length, 2)
  await guide.window.getByText('Neue Zahlen kommen jeden Tag von allein.').waitFor()
  assert.equal(await guide.window.locator('.guide-figures > div').count(), 2)
  // One switch shares the sign-in for both services.
  const share = guide.window.getByRole('switch', { name: /Auch für andere Websites/ })
  assert.equal(await share.getAttribute('aria-checked'), 'false')
  await share.click()
  await share.and(page.locator('[aria-checked=true]')).waitFor()
  await guide.looks('fertig')
  await guide.press('Zahlen ansehen')
  await guide.window.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  await page.reload()
  await visible('rosen pflegen')
  assert.equal(await guide.window.count(), 0)

  // The same window shows what applies, with everything to change in place.
  await page.goto(g.at('/einstellungen?s=connections'))
  await page.getByRole('button', { name: 'Verwalten · Google-Suche', exact: true }).click()
  await guide.title('Google ist verbunden')
  assert.match(new URL(page.url()).pathname, /\/settings\/connections\/google$/)
  await share.and(page.locator('[aria-checked=true]')).waitFor()
  await guide.looks('laeuft')
  await guide.press('Jetzt prüfen')
  await guide.says(/Die Zahlen kommen an|Gerade erst geprüft/)
  await guide.press('Google Search Console: Ändern')
  await guide.title('Welches Konto liest Google Search Console?')
  await guide.looks('aendern')
  await guide.press('Nicht ändern')
  await guide.press('Trennen')
  const drop = page.locator('dialog[open] > .dialog-page')
  await drop.getByText('Google Search Console und Google Analytics 4').waitFor()
  await drop.getByRole('button', { name: 'Google trennen', exact: true }).click()
  await guide.window.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Google-Suche verbinden', exact: true }).waitFor()
  g.clean()
})

await test('every view gets its window back after the sign-in and after a reload', async (suite) => {
  await using g = await google('cancelled')
  const { page, guide, main } = g
  const analytics = async () => {
    await guide.title('Wer zählt deine Besucher?')
    await guide.window.getByRole('radio', { name: /Google Analytics 4/ }).check({ force: true })
    await guide.next()
  }
  const places: [name: string, path: string, start: () => Promise<void>][] = [
    ['search', '/uebersicht?tab=google', () => g.start()],
    [
      'visitors',
      '/uebersicht?tab=besucher',
      async () => {
        await g.start('Monitoring einrichten')
        await analytics()
      },
    ],
    ['start card', '/uebersicht', () => g.start()],
    [
      'AI visibility',
      '/uebersicht?tab=ki',
      async () => {
        await g.start('Besucherquelle verbinden')
        await analytics()
      },
    ],
    ['goals', '/uebersicht?tab=ziele', () => g.start()],
    ['keywords', '/keywords', () => g.start()],
    [
      'connections',
      '/einstellungen?s=connections',
      () => main.getByRole('button', { name: 'Google-Suche verbinden', exact: true }).click(),
    ],
  ]
  for (const [name, path, start] of places)
    await suite.test(name, async () => {
      await page.goto(g.at(path))
      await page.getByRole('heading', { level: 1 }).waitFor()
      const asked = g.asked.length
      await start()
      await guide.title('Bei Google anmelden')
      await g.sign()
      await guide.says('Du hast die Anmeldung abgebrochen.')
      assert.equal(g.asked.length, asked + 1)
      const here = page.url()
      await page.reload()
      await guide.says('Du hast die Anmeldung abgebrochen.')
      assert.equal(page.url(), here)
      await page.keyboard.press('Escape')
      await guide.window.waitFor({ state: 'hidden' })
      // Closed is closed, also after another reload.
      await page.reload()
      await page.getByRole('heading', { level: 1 }).waitFor()
      assert.equal(await guide.window.count(), 0)
    })
  g.clean()
})

await test('a tick that was left out is caught up on with one more sign-in', async () => {
  await using g = await google('gsc')
  const { page, guide, answers } = g
  await page.goto(g.at('/uebersicht?tab=google'))
  await g.start()
  await g.sign()
  await guide.says('Google Analytics 4 fehlt.')
  await guide.looks('login-haken')
  answers.next = 'ga4'
  await g.sign()
  await guide.title('Gehört das zu garten.example?')
  assert.deepEqual(g.asked, [['ga4', 'gsc'], ['ga4']])
  assert.equal(await guide.window.getByRole('combobox').count(), 2)
  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
  assert.equal(g.connected.length, 2)
  g.clean()
})

await test('a cancelled sign-in starts again in the same place', async () => {
  await using g = await google('cancelled')
  const { page, guide, answers } = g
  await page.goto(g.at('/uebersicht?tab=google'))
  await g.start()
  await g.sign()
  await guide.says('Du hast die Anmeldung abgebrochen.')
  await g.primary('Bei Google anmelden')
  await guide.looks('abgebrochen')
  // Going on later loses nothing.
  await guide.press('Später weiter')
  await guide.window.waitFor({ state: 'hidden' })
  await g.start()
  await guide.title('Bei Google anmelden')
  assert.equal(await guide.window.getByText('Du hast die Anmeldung abgebrochen.').count(), 0)
  answers.next = 'both'
  await g.sign()
  await guide.title('Gehört das zu garten.example?')
  assert.equal(g.asked.length, 2)
  g.clean()
})

await test('one failing service leaves the other one ready', async () => {
  await using g = await google()
  const { page, guide, property, state } = g
  state.analyticsDown = true
  await page.goto(g.at('/uebersicht?tab=google'))
  await g.start()
  await g.sign()
  await guide.says('Google ist gerade nicht erreichbar.')
  state.analyticsDown = false
  await guide.press('Nochmal versuchen')
  await guide.says('Freigegeben: Google Search Console und Google Analytics 4.')
  await guide.next()

  // Connecting one of them can fail too. The other one is connected all the same.
  await page.route(
    '**/sources/connect',
    async (route) => {
      const { input } = route.request().postDataJSON() as { input: { login?: { provider: string } } }
      if (input.login?.provider !== 'ga4') return route.fallback()
      await route.fulfill({ headers: await g.headers(), json: { ok: false, issue: 'quota' } })
    },
    { times: 2 },
  )
  await guide.press('Verbinden')
  await guide.says(/Google lässt gerade keine weiteren Abrufe zu/)
  await property(consoleName).waitFor({ state: 'detached' })
  await guide.looks('teils-verbunden')
  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
  g.clean()
})

await test('several properties wait for a choice, a removed access for a moment', async () => {
  await using g = await google()
  const { page, guide, state, property } = g
  state.analytics = ['42', '43']
  await page.goto(g.at('/uebersicht?tab=google'))
  const headers = await g.headers()
  const refused = { status: 503, headers, json: { error: 'unavailable', requestId: randomUUID() } }
  await page.route('**/google/begin', (route) => route.fulfill(refused), { times: 1 })
  await g.start()
  await g.sign()
  await guide.says('Google ist gleich wieder bereit')
  await g.sign()
  // Nothing is guessed. The button waits until this is decided too.
  await guide.title('Gehört das zu garten.example?')
  assert.equal(await property(analyticsName).locator('option:checked').innerText(), 'Property wählen')
  const connect = guide.window.getByRole('button', { name: 'Verbinden', exact: true })
  assert.ok(await connect.isDisabled())
  await guide.looks('mehrere')
  await property(analyticsName).selectOption('Nicht verbinden')
  assert.ok(await connect.isEnabled())
  await property(analyticsName).selectOption({ index: 2 })
  await connect.click()
  await guide.title('Google ist verbunden')
  assert.equal(g.connected.length, 2)
  g.clean()
})

await test('Cloud search asks only for Search Console even when Analytics is available', async () => {
  await using g = await google('gsc')
  const { page, guide } = g
  await page.route('**/api/v1/capabilities', async (route) => {
    const response = await route.fetch()
    const capabilities = (await response.json()) as object
    await route.fulfill({ response, json: { ...capabilities, hosted: true } })
  })
  await page.goto(g.at('/uebersicht?tab=google'))
  await g.start()
  await guide.window.getByText('Setze den Haken.').waitFor()
  await g.sign()
  await guide.title('Gehört das zu garten.example?')
  assert.deepEqual(g.asked, [['gsc']])
  assert.equal(await guide.window.getByRole('combobox').count(), 1)
  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
  assert.equal(g.connected.length, 1)
  await guide.press('Zahlen ansehen')
  await g.visible('rosen pflegen')
  g.clean()
})

await test('a module that is off is never asked for', async () => {
  await using g = await google('gsc')
  const { page, guide, site } = g
  const owner = await featureClient(site, 'owner')
  await ok(
    await owner.call('settings/modules', {
      ...{ level: 'organization', feature: 'monitoring', version: 0, enabled: false },
    }),
  )
  await page.goto(g.at('/uebersicht?tab=google'))
  await page.reload()
  await g.start()
  await guide.window.getByText('Setze den Haken.').waitFor()
  await g.sign()
  await guide.title('Gehört das zu garten.example?')
  assert.equal(await guide.window.getByRole('combobox').count(), 1)
  assert.deepEqual(g.asked, [['gsc']])
  g.clean()
})

await test('another source of visitors stays, and Google is only asked for the search', async () => {
  await using g = await google('gsc')
  const { page, guide, site } = g
  const owner = await featureClient(site, 'owner')
  const input = { provider: 'tracking' }
  const other = ConnectResult.parse(
    await ok(await owner.call('sources/connect', { request: randomUUID(), input })),
  )
  assert.ok(other.ok && other.state.source)
  await page.goto(g.at('/uebersicht?tab=google'))
  await page.reload()
  await g.start()
  await g.sign()
  await guide.title('Gehört das zu garten.example?')
  assert.deepEqual(g.asked, [['gsc']])
  await guide.press('Verbinden')
  await guide.title('Google ist verbunden')
  assert.equal(g.connected.length, 1)
  g.clean()
})

await test('only what the product knows is said, never a word from the address', async () => {
  await using g = await google()
  const { page, guide, site } = g
  const place = site.origin + '/o/studio-nord/w/garten-example/overview/search?google='
  await page.goto(place + 'failed&reason=other_account&missing=anything')
  await guide.says(/Dein bisheriger Zugang bleibt bestehen/)
  await page.keyboard.press('Escape')
  await guide.window.waitFor({ state: 'hidden' })
  await page.goto(place + 'partial&missing=ga4')
  await guide.title('Bei Google anmelden')
  g.clean()
})

await test('without the access of the installation the operator sets it up right there', async () => {
  const { providers } = analyticsFixture()
  await using p = await product(providers)
  const { page, site, click } = p
  const guide = guided(page, 'google')
  await page.goto(site.origin + '/#/einstellungen?s=connections&site=' + site.fixture.a)
  await click('Google-Suche verbinden')
  await guide.title('Google ist noch gesperrt')
  const address = site.origin + '/admin/providers/google'
  await guide.window.getByText(address, { exact: true }).waitFor()
  await guide.looks('warten')
  await guide.window.locator('.guide-main').click()
  await guide.window.waitFor({ state: 'hidden' })
  p.clean()
})
