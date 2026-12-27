import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleFixture } from '../google.ts'
import { guided, match } from './guide.ts'
import { product } from './product.ts'

// Search Console with several accounts. Google leaves Analytics out of every sign-in here.
async function finder(code: string) {
  const fixture = googleFixture()
  const accounts: NonNullable<typeof fixture.state.accounts> = {}
  const expired = new Set<string>()
  Object.assign(fixture.state, { accounts, expired })
  const next = { code }
  const p = await product(fixture.providers, () => 'fixture-gsc-' + next.code)
  const { page, site } = p
  const sent: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/sources/connect')) sent.push(request.url())
  })
  const guide = guided(page, 'google')
  return {
    ...p,
    ...fixture,
    guide,
    accounts,
    expired,
    sent,
    choice: guide.window.getByRole('combobox', { name: 'Property für Google Search Console' }),
    primary: async (...labels: string[]) =>
      assert.deepEqual(await guide.window.locator('.btn.primary').allInnerTexts(), labels),
    // Whom the next sign-in at Google brings.
    next(as: string) {
      next.code = as
    },
    async sign(as: string) {
      next.code = as
      await guide.press('Bei Google anmelden')
    },
    start: () => page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a),
  }
}

await test('the window finds the property itself and names every other outcome', async () => {
  await using g = await finder('a')
  const { click, visible, accounts, choice, guide, primary } = g
  await g.start()

  // Nothing found: said plainly after the return, with the way to Google beside it.
  accounts.a = { sites: ['sc-domain:other.example', 'https://www.garten.example/'] }
  await click('Mit Google verbinden')
  await g.sign('a')
  await guide.says('Google Search Console kennt garten.example in diesem Konto nicht.')
  await primary('Bei Google anmelden')
  const add = guide.window.getByRole('link', { name: 'lege sie dort an' })
  assert.equal(await add.getAttribute('href'), 'https://search.google.com/search-console')
  await guide.looks('fehlt')

  // Google is away or busy: never shown as a missing property.
  accounts.a = { refuse: 503 }
  accounts.b = { refuse: 503 }
  await g.sign('b')
  await guide.says('Google ist gerade nicht erreichbar.')
  accounts.a = { refuse: 429 }
  accounts.b = { refuse: 429 }
  await guide.press('Nochmal versuchen')
  await guide.says('Google lässt gerade keine weiteren Abrufe zu')

  // A directory is offered as what it is, never preselected.
  accounts.a = { sites: [] }
  accounts.b = { sites: ['https://garten.example/shop/'] }
  await guide.press('Nochmal versuchen')
  await guide.next()
  await guide.title('Gehört das zu garten.example?')
  assert.equal(await choice.locator('option:checked').innerText(), 'Property wählen')
  const connect = guide.window.getByRole('button', { name: 'Verbinden', exact: true })
  assert.ok(await connect.isDisabled())
  assert.deepEqual(await choice.locator('option').allInnerTexts(), [
    'Property wählen',
    'https://garten.example/shop/',
    'Nicht verbinden',
  ])
  await choice.selectOption({ label: 'https://garten.example/shop/' })
  assert.ok(await connect.isEnabled())

  // Several properties: the whole domain leads.
  accounts.c = { sites: ['https://garten.example/', g.property, 'http://garten.example/'] }
  g.next('c')
  await guide.press('Mit anderem Konto anmelden')
  await guide.says('Oder mach ohne weiter')
  await guide.next()
  await guide.title('Gehört das zu garten.example?')
  assert.deepEqual(await choice.locator('option').allInnerTexts(), [
    'garten.example',
    'https://garten.example/',
    'http://garten.example/',
    'https://garten.example/shop/',
    'Nicht verbinden',
  ])
  assert.equal(await choice.locator('option:checked').innerText(), 'garten.example')
  assert.equal(g.sent.length, 0)
  await connect.click()
  await guide.title('Google ist verbunden')
  await guide.press('Fertig')
  await guide.window.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  assert.equal(g.sent.length, 1)
  g.clean()
})

await test('a connected website changes its account in place and keeps its property', async () => {
  await using g = await finder('a')
  const { page, site, click, accounts, guide, primary } = g
  await g.start()
  accounts.a = { sites: [g.property, 'sc-domain:other.example'] }
  await click('Mit Google verbinden')
  await g.sign('a')
  await match(guide)
  await page.goto(site.origin + '/#/einstellungen?s=connections&site=' + site.fixture.a)
  const open = () => page.getByRole('button', { name: 'Verwalten · Google-Suche', exact: true }).click()
  await open()
  await guide.press('Google Search Console: Ändern')
  await guide.title('Welches Konto liest Google Search Console?')
  await guide.window.getByText('Deine bisherigen Zahlen bleiben, auch mit neuem Zugang.').waitFor()
  await primary('Mit anderem Konto anmelden')

  // The new account reads the same property. One click takes it over, also after a reload.
  accounts.b = { sites: [g.property] }
  const other = async (as: string) => {
    g.next(as)
    await guide.press('Mit anderem Konto anmelden')
  }
  await other('b')
  await guide.title('Welches Konto liest Google Search Console?')
  const mine = guide.window.getByRole('radio', { name: /Google-Konto von Robin Keller 2/ })
  assert.ok(await mine.isChecked())
  await primary('Übernehmen')
  await guide.looks('wechsel')
  await page.reload()
  await guide.title('Welches Konto liest Google Search Console?')
  await primary('Übernehmen')
  await guide.press('Übernehmen')
  await guide.title('Google ist verbunden')
  assert.equal(g.sent.length, 2)

  // An account without this property changes nothing and says so.
  accounts.n = { sites: ['sc-domain:other.example'] }
  await guide.press('Google Search Console: Ändern')
  await other('n')
  await guide.says('Google Search Console kennt garten.example in diesem Konto nicht.')
  await primary('Mit anderem Konto anmelden')
  await guide.press('Nicht ändern')
  await guide.title('Google ist verbunden')

  // The access ends at Google. The window says why, keeps the numbers and renews it.
  g.expired.add('b')
  await page.route('**/google/choices', (route) =>
    route.fallback({
      postData: JSON.stringify({ ...(route.request().postDataJSON() as object), fresh: true }),
    }),
  )
  await guide.press('Schließen')
  await open()
  await guide.title('Google liefert keine Zahlen')
  await guide.says('Google Search Console lehnt den Zugang ab.')
  await guide.window.getByText('Deine bisherigen Zahlen bleiben, auch mit neuem Zugang.').waitFor()
  await primary('Neu anmelden')
  await guide.looks('problem')
  g.next('n')
  await guide.press('Neu anmelden')
  await guide.window.getByText(/Dein bisheriger Zugang bleibt bestehen/).waitFor()
  g.expired.delete('b')
  g.next('b')
  await guide.press('Neu anmelden')
  await guide.title('Google ist verbunden')
  g.clean()
})
