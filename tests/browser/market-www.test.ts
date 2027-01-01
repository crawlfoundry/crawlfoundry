// A website named www. on the pages around the domain overview: no page blames a missing
// right for something else, and the website never competes with its own second name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { SchedulePreview } from '@crawlfoundry/contracts/schedules'
import { DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import { verifyLayout } from './checks.ts'
import { product } from './product.ts'

type Mode = 'links only' | 'stalled' | undefined

await test('a www website gets the real reason on every page', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, clean } = p
  const ws = site.fixture.a
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  try {
    await db.query("UPDATE app.workspace SET domain='www.rad-werk1.example' WHERE id=$1", [ws])
    const main = page.getByRole('main')
    const empty = main.locator('.empty-state')
    const rights = main.getByText('Freischalten kann')
    const open = async (hash: string) => {
      await page.goto('about:blank')
      await page.goto(site.origin + '/#' + hash)
    }

    let mode: Mode
    await page.route('**/domain-profile/status', async (route) => {
      const answer = await route.fetch()
      const value = DomainStatus.parse(await answer.json())
      const none = { ...value, canBuy: false, blocked: null, dueCents: 0 }
      const json =
        mode === 'links only' && value.group === 'keywords'
          ? { ...none, modules: value.modules.map((m) => ({ ...m, price: null })) }
          : mode === 'stalled'
            ? {
                ...none,
                modules: value.modules.map((m) => ({
                  ...m,
                  price: null,
                  state: 'failed',
                  reason: 'stalled',
                  since: Date.now() - 90_000_000,
                })),
              }
            : value
      return route.fulfill({ response: answer, json })
    })

    // Keyword data is missing for phones. The first step changes the selection, and the
    // purchase says that it only brings link data.
    mode = 'links only'
    await open('/domain?site=' + ws + '&kwDevice=mobile')
    await empty.getByText('Keyword-Daten gibt es nur für Desktop.').waitFor()
    const desktop = empty.getByRole('button', { name: 'Desktop verwenden' })
    await desktop.waitFor()
    await empty.getByRole('button', { name: /^Nur Linkdaten abrufen/ }).waitFor()
    assert.equal(await empty.locator('.primary').count(), 1)
    await verifyLayout(page, 'link data only')

    // An order without a result explains itself. Another domain would not help.
    mode = 'stalled'
    await open('/domain?site=' + ws)
    await empty.waitFor()
    assert.equal(await empty.getByRole('button', { name: 'Domain und Markt wählen' }).count(), 0)
    assert.equal(await empty.getByText('Für diese Auswahl gibt es gerade kein Angebot').count(), 0)
    assert.equal(await rights.count(), 0)
    mode = undefined

    // Backlinks without an offer name the reason instead of a price of zero.
    await page.route('**/backlinks/prices*', async (route) => {
      const answer = await route.fetch()
      const value = BacklinkPrices.parse(await answer.json())
      return route.fulfill({ response: answer, json: { ...value, sources: [], packages: [] } })
    })
    await open('/backlinks?site=' + ws + '&blDomain=rivale.example')
    await page.locator('.trail h1').waitFor()
    await main.getByText('Wird geladen').waitFor({ state: 'detached' })
    assert.doesNotMatch(await main.innerText(), /0,00\s€/)
    await page.unroute('**/backlinks/prices*')

    // The regular check of a www website has a price and can be switched on.
    await open('/backlinks?site=' + ws)
    await page.locator('.auto-ctl').click()
    const activate = dialog.getByRole('button', { name: /aktivieren/ })
    const forward = dialog.getByRole('button', { name: 'Weiter', exact: true })
    await forward.click()
    await forward.click()
    await activate.and(page.locator(':enabled')).waitFor()
    assert.equal(await dialog.getByText('www. im Namen noch nicht').count(), 0)

    // Without a price the dialog names the missing account, not the website name.
    await page.route('**/automation/preview', async (route) => {
      const answer = await route.fetch()
      const value = SchedulePreview.parse(await answer.json())
      const json = { ...value, previewId: null, expiresAt: null, problems: ['no_price'] }
      return route.fulfill({ response: answer, json })
    })
    await open('/backlinks?site=' + ws)
    await page.locator('.auto-ctl').click()
    await dialog
      .getByText(/^Regelmäßige Backlink-Prüfungen brauchen ein eigenes/)
      .filter({ visible: true })
      .waitFor()
    assert.ok(await forward.isDisabled())
    assert.equal(await activate.count(), 0)

    // Both names of the website are one line in the comparison.
    await open('/domains?site=' + ws + '&term=rad-werk1.example&rivals=rivale.example')
    await main.getByText('www.rad-werk1.example im Vergleich mit rivale.example').waitFor()
    const choices = main.getByRole('combobox', { name: 'Domain für Messstand und Abruf' })
    assert.deepEqual(await choices.locator('option').allInnerTexts(), [
      'www.rad-werk1.example',
      'rivale.example',
    ])

    // An administrator is not told to ask an administrator.
    await db.query(
      "UPDATE app.membership SET role='admin',scope='all',level='manage',revision=revision+1 WHERE user_id=$1",
      [site.fixture.owner.subject],
    )
    await open('/?site=' + ws)
    await empty.first().waitFor()
    await main.getByText('Das kann nur ein Inhaber der Organisation einrichten.').waitFor()
    assert.equal(await main.getByText('Verwaltungsrechten').count(), 0)
    assert.equal(await rights.count(), 0)
    clean()
  } finally {
    await db.end()
  }
})
