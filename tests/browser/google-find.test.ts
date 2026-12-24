import assert from 'node:assert/strict'
import { test } from 'node:test'
import { googleFixture } from '../google.ts'
import { product } from './product.ts'

await test('the dialog finds the property itself and names every other outcome', async () => {
  const { providers, property, state } = googleFixture()
  state.accounts = {}
  state.expired = new Set()
  const accounts = state.accounts
  let code = 'fixture-gsc-a'
  await using p = await product(providers, () => code)
  const { page, site, click, accept, visible, dialog } = p
  const sent: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/sources/connect')) sent.push(request.url())
  })
  const text = (value: string | RegExp) => dialog.getByText(value).first()
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const primary = async (name: string | null) =>
    assert.deepEqual(await dialog.locator('.btn.primary').allInnerTexts(), name ? [name] : [])
  const height = async () => (await dialog.boundingBox())?.height ?? 0
  const both = async (name: string) => {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.setAttribute('data-theme', value)
      }, theme)
      await p.screens('google-find-' + name + '-' + theme)
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
    })
  }
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click('Search Console verbinden')

  // No account yet: one step, no name and no sharing to fill in.
  await button('Mit Google anmelden').waitFor()
  await primary('Mit Google anmelden')
  assert.equal(await dialog.locator('input').count(), 0)
  await both('1-kein-konto')

  // Nothing found: said plainly after the return, with a search again beside it.
  accounts.a = { sites: ['sc-domain:other.example', 'https://www.garten.example/'] }
  await accept('Mit Google anmelden')
  await text('Keine passende Property').waitFor()
  await text('Keines der verbundenen Google-Konten hat Zugriff auf garten.example.').waitFor()
  await primary('Anderes Konto hinzufügen')
  assert.equal(await button('Erneut suchen').count(), 1)
  await both('3-nichts-gefunden')

  // Searching looks different and keeps the height of the dialog.
  const before = await height()
  const waiting = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  state.hold = () => {
    waiting.resolve()
    return go.promise
  }
  await accept('Erneut suchen')
  await waiting.promise
  await text('Suche nach garten.example').waitFor()
  assert.equal(await text('Keine passende Property').count(), 0)
  assert.ok(Math.abs((await height()) - before) <= 24, String([before, await height()]))
  await primary(null)
  await both('2-suche')
  delete state.hold
  go.resolve()
  await text('Keine passende Property').waitFor()

  // Google is away or busy: never shown as a missing property.
  for (const [answer, sentence, shot] of [
    [{ refuse: 503 }, 'Google ist gerade nicht erreichbar.', '6-nicht-erreichbar'],
    [{ refuse: 429 }, 'Google lässt gerade keine weiteren Abrufe zu.', undefined],
  ] as const) {
    accounts.a = answer
    await button('Erneut suchen').first().click()
    await text(sentence).waitFor()
    assert.equal(await text('Keine passende Property').count(), 0)
    await primary('Erneut suchen')
    if (shot) await both(shot)
  }

  // An expired account is repaired beside its own name and stays one account.
  accounts.a = { sites: [] }
  state.expired.add('a')
  await button('Erneut suchen').first().click()
  await text('Zugriff abgelaufen oder widerrufen').waitFor()
  assert.equal(await text('Keine passende Property').count(), 0)
  await primary('Neu anmelden')
  await both('5-abgelaufen')
  accounts.n = { sites: [] }
  code = 'fixture-gsc-n'
  await accept('Neu anmelden')
  await text('Keine passende Property').waitFor()
  await text('Google-Konto von Robin Keller').waitFor()

  // A directory is offered as what it is, never preselected.
  accounts.b = { sites: ['https://garten.example/shop/'] }
  code = 'fixture-gsc-b'
  await accept('Anderes Konto hinzufügen')
  await text('Nur der Bereich /shop/').waitFor()
  assert.equal(await dialog.getByRole('radio').first().isChecked(), false)
  await primary('Anderes Konto hinzufügen')
  await both('4-nur-teilbereich')
  await dialog.getByRole('radio').first().check()
  await primary('Verbinden')
  assert.equal(await text('Passende Property gefunden').count(), 0)

  // Several properties: the whole domain leads. One failing account does not hide them.
  accounts.c = { sites: ['https://garten.example/', property, 'http://garten.example/'] }
  accounts.n = { refuse: 503 }
  code = 'fixture-gsc-c'
  await button('Erneut suchen').click()
  await text('Google ist gerade nicht erreichbar.').waitFor()
  await accept('Anderes Konto hinzufügen')
  await text('Ganze Domain mit allen Unterdomains').waitFor()
  await text('Google ist gerade nicht erreichbar.').waitFor()
  const choices = dialog.getByRole('radio')
  assert.equal(await choices.count(), 4)
  assert.ok(await choices.first().isChecked())
  await primary('Verbinden')
  await both('4-mehrere')
  assert.equal(sent.length, 0)
  await accept('Verbinden')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  assert.equal(sent.length, 1)

  // The connected account is told apart from a choice. An expired one is renewed here.
  const connection = page.getByRole('button', { name: /^Verbindung · Google Search Console/ })
  await connection.click()
  await accept('Google-Zugang wechseln')
  await text('Diese Website ist verbunden').waitFor()
  await both('verbunden')
  await page.keyboard.press('Escape')

  p.clean()
})

await test('one match is ready to connect with a single click', async () => {
  const { providers, property, state } = googleFixture()
  state.accounts = { a: { sites: [property, 'sc-domain:other.example'] } }
  await using p = await product(providers, () => 'fixture-gsc-a')
  const { page, site, click, accept, visible, dialog } = p
  await page.goto(site.origin + '/#/uebersicht?tab=google&site=' + site.fixture.a)
  await click('Search Console verbinden')
  await accept('Mit Google anmelden')
  await dialog.getByText('Passende Property gefunden').waitFor()
  await dialog.getByText('Ganze Domain mit allen Unterdomains').waitFor()
  assert.equal(await dialog.getByRole('radio').count(), 0)
  assert.deepEqual(await dialog.locator('.btn.primary').allInnerTexts(), ['Verbinden'])
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      document.documentElement.setAttribute('data-theme', value)
    }, theme)
    await p.screens('google-find-4-gefunden-' + theme)
  }
  await accept('Verbinden')
  await dialog.waitFor({ state: 'hidden' })
  await visible('rosen pflegen')
  p.clean()
})
