import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { local } from '../../tools/local.ts'
import { launch } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'

await test('a refused purchase names who can allow it, only when the own allowance is the obstacle', async () => {
  await using t = await local({ web: true, worker: false, marketPurchases: true })
  const browser = await launch()
  const errors: string[] = []
  async function visit(profile: 'owner' | 'editor', path: string) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
    const account = await context.request.post(t.origin + '/api/v1/demo', {
      headers: { origin: t.origin },
      data: { profile },
    })
    assert.equal(account.status(), 200)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(t.origin + '/#' + path)
    const dialog = page.getByRole('dialog')
    return {
      page,
      dialog,
      main: page.getByRole('main'),
      amount: page.getByRole('textbox', { name: 'Betrag im Monat in Euro' }),
      accept: (name: string) => dialog.getByRole('button', { name, exact: true }).last().click(),
      async picture(name: string) {
        for (const width of [375, 1440]) {
          await page.setViewportSize({ width, height: width === 375 ? 812 : 940 })
          await verifyLayout(page, name + ' ' + width)
          await page.screenshot({ path: `.agent-work/staging/browser/${name}-${width}.png` })
        }
      },
    }
  }
  try {
    const owner = await visit('owner', '/org/team?org=' + t.fixture.org)
    const change = async (mode: 'none' | 'limited', amount?: string) => {
      await owner.main.getByRole('button', { name: 'Zugriff für Jana Wolf ändern', exact: true }).click()
      await owner.dialog.getByRole('combobox', { name: 'Guthaben ausgeben' }).selectOption(mode)
      if (amount) await owner.amount.fill(amount)
      await owner.accept('Weiter')
      await owner.dialog.getByRole('combobox', { name: 'Websites' }).selectOption('site')
      await owner.dialog.getByRole('checkbox', { name: 'garten.example' }).check()
      await owner.accept('Speichern')
      await owner.main.getByText('Zugriff geändert.', { exact: true }).waitFor()
    }
    await change('none')

    const member = await visit(
      'editor',
      '/domains?site=' +
        t.fixture.a +
        '&term=shop.example&kwMarket=AT&kwLanguage=de&kwDevice=mobile&kwLocation=Wien&zeit=60',
    )
    const buy = member.dialog.getByRole('button', { name: /Testabruf für maximal/ })
    const none = member.dialog.getByText('Du darfst hier kein Guthaben ausgeben', { exact: true })
    const short = member.dialog.getByText('Dein Betrag für diesen Monat reicht nicht', { exact: true })
    const budget = member.dialog.getByText(/überschreitet das verfügbare Guthaben/)
    await member.main.getByRole('button', { name: 'Domain-Daten abrufen', exact: true }).first().click()

    // Without any allowance the purchase names the person who can change that.
    await member.accept('Preis prüfen')
    await none.waitFor()
    await member.dialog.getByText('Robin Keller kann es dir erlauben.', { exact: true }).waitFor()
    assert.equal(await buy.count(), 0)
    assert.equal(await budget.count(), 0)
    await member.picture('spending-refused-none')
    await accessibility(member.page)
    const request = member.dialog.getByRole('button', { name: 'Robin Keller fragen' })
    const before = await member.dialog.evaluate((dialog) => dialog.getBoundingClientRect().height)
    await request.press('Enter')
    await member.dialog.locator('.dialog-page h2:focus').waitFor()
    assert.equal(await member.dialog.count(), 1)
    assert.equal(await member.dialog.evaluate((dialog) => dialog.getBoundingClientRect().height), before)
    await member.page.keyboard.press('Escape')
    assert.ok(await request.evaluate((button) => button === document.activeElement))
    await member.accept('Robin Keller fragen')
    assert.equal(await member.amount.inputValue(), '10')
    await member.picture('spending-refused-ask')
    await member.accept('Anfrage senden')
    await member.accept('Verstanden')
    await member.dialog.getByText(/^Angefragt am/).waitFor()

    // The bell leads the owner to the request. The answer is too small on purpose.
    await owner.page.reload()
    await owner.page.getByRole('button', { name: '1 ungelesene Meldung', exact: true }).click()
    await owner.dialog.getByText('Jana Wolf möchte bis zu 10,00 € im Monat ausgeben').waitFor()
    await owner.picture('spending-refused-bell')
    await owner.page.keyboard.press('Escape')
    await owner.main.getByRole('button', { name: 'Anfrage von Jana Wolf annehmen', exact: true }).click()
    await owner.amount.fill('0,10')
    await owner.accept('Annehmen')
    await owner.main.getByText('Anfrage angenommen.', { exact: true }).waitFor()

    await member.page.reload()
    await member.main.getByRole('button', { name: 'Domain-Daten abrufen', exact: true }).first().click()
    await member.accept('Preis prüfen')
    await short.waitFor()
    await member.dialog.getByText(/^Noch 0,10\s€ von 0,10\s€ übrig\./).waitFor()
    assert.equal(await buy.count(), 0)
    await member.picture('spending-refused-short')

    // Enough of their own, but the organization's budget is used up: asking for
    // more would not help, so the general notice stays.
    await change('limited', '50')
    await member.page.route('**/documents/quote-market', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...MarketQuote.parse(await response.json()), availableCents: 1 },
      })
    })
    await member.page.reload()
    await member.main.getByRole('button', { name: 'Domain-Daten abrufen', exact: true }).first().click()
    await member.accept('Preis prüfen')
    await budget.waitFor()
    assert.equal(await short.count(), 0)
    assert.equal(await none.count(), 0)

    // Both too small: the tighter organization budget decides.
    await change('limited', '0,10')
    await member.page.reload()
    await member.main.getByRole('button', { name: 'Domain-Daten abrufen', exact: true }).first().click()
    await member.accept('Preis prüfen')
    await budget.waitFor()
    assert.equal(await short.count(), 0)

    await member.page.unroute('**/documents/quote-market')
    await change('limited', '50')
    await member.page.reload()
    await member.main.getByRole('button', { name: 'Domain-Daten abrufen', exact: true }).first().click()
    await member.accept('Preis prüfen')
    await buy.waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
