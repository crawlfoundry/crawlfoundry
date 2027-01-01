import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import { SavedGrid } from '@crawlfoundry/contracts/agent/local'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { rateScope } from '../../packages/core/src/keyword-quote.ts'
import { recordAgreement } from '../../packages/database/src/purchase-channel.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { fits, looks, manySites, still } from './agents.ts'
import { windowFits } from './checks.ts'
import { product } from './product.ts'

const agents = '/o/studio-nord/settings/agents'

// The installation buys with its own account and pays the invoice of the supplier.
await test('an owner allows a budget, pauses it and answers what the program asks', async () => {
  const keywordRates = exampleRates({ channel: 'selfhost' })
  await using p = await product({ keywordRates }, undefined, undefined, { open: false })
  const { site, page, context, dialog, visible } = p
  await using resources = new AsyncDisposableStack()
  const many = resources.use(await manySites(p))
  const owner = await featureClient(site, 'owner')
  // An amount is an agreement. Its sentence stands above the button.
  await page.goto(site.origin + agents + '/connect/own')
  await dialog.getByRole('button', { name: 'Weiter' }).click()
  const keyName = dialog.getByLabel('Name', { exact: true })
  await keyName.fill('Wochenbericht')
  await dialog
    .getByRole('group', { name: 'Was darf Wochenbericht?' })
    .getByRole('button', { name: 'Lesen und schreiben' })
    .click()
  await dialog
    .getByRole('group', { name: 'Budget in 30 Tagen' })
    .getByRole('button', { name: /^10\s€$/ })
    .click()
  await dialog
    .getByText(/höchstens 2,00\s€ je Kauf, 10,00\s€ in 30 Tagen und 30,00\s€ insgesamt/)
    .waitFor()
  await dialog.getByText(/Die Rechnung kommt direkt vom Lieferanten in US-Dollar\./).waitFor()
  await fits(page, 'a key with a budget')
  await page.setViewportSize({ width: 390, height: 844 })
  await windowFits(page, 'key with budget')
  await dialog.getByRole('button', { name: /^Genauer einstellen/ }).click()
  await dialog.locator('.dialog-page h2:focus').waitFor()
  await windowFits(page, 'individual rights with budget')
  await page.keyboard.press('Escape')
  await keyName.waitFor()
  assert.equal(await keyName.inputValue(), 'Wochenbericht')
  await looks(page, 'budget-key', 'dialog[open]')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/connections'),
  )
  await dialog.getByRole('button', { name: /^Anlegen, bis 10\s€ in 30 Tagen$/ }).click()
  const { connection, token } = CreatedConnection.parse(await (await created).json())
  await dialog.getByRole('button', { name: 'Kopieren' }).first().click()
  await dialog.getByRole('button', { name: 'Fertig' }).click()
  // Only an own account of this website has a price in euros. Nothing leaves this test:
  // it has neither credentials nor a worker, so every order stays in the queue.
  Object.assign(keywordRates, {
    simulated: false,
    direct: {
      organizationId: site.fixture.org,
      workspaceId: site.fixture.a,
      customerId: many.customers.garden,
      grantId: randomUUID(),
    },
  })
  // The terms of the supplier allow this installation to hand the data to programs.
  const admin = many.db
  const { rows } = await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')
  await recordAgreement(
    admin,
    {
      epoch: rows[0]?.epoch ?? assert.fail(),
      channel: 'selfhost',
      supplier: 'dataforseo',
      accountHash: rateScope(keywordRates),
      products: ['keywordMetrics', 'organic', 'area'],
      uses: ['app', 'reuse', 'api'],
      reference: 'example',
      startsAt: Date.now() - 1000,
      endsAt: null,
    },
    fingerprint(randomUUID()),
  )

  // The program, from its own computer.
  async function send(path: string, body: object) {
    const answer = await fetch(`${site.origin}/api/v1/sites/${site.fixture.a}${path}`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = (await answer.json()) as { data: unknown }
    assert.ok(answer.ok, JSON.stringify(result))
    return result.data
  }
  async function add(phrase: string) {
    const { ids } = MutationResult.parse(
      await ok(
        await owner.call('keywords/import', {
          market: 'DE',
          language: 'de',
          device: 'mobile',
          engine: 'google',
          location: null,
          source: 'manual',
          list: null,
          maximumCents: 0,
          tracked: true,
          entries: [{ phrase, topic: null }],
        }),
      ),
    )
    return ids
  }
  async function order(path: string, wish: object) {
    const { previewId } = PurchasePreview.parse(await send(path, wish))
    return Purchase.parse(await send('/purchases', { previewId }))
  }
  const buy = async (phrase: string) =>
    order('/keywords/data/preview', { keywordIds: await add(phrase) })
  const first = await buy('balkonkräuter')
  assert.equal(first.state, 'accepted')
  const left = (purchase: Purchase) => purchase.budget?.totalLeftCents ?? assert.fail()
  assert.equal(left(first), 3000 - first.maximumCents)

  const list = site.origin + agents + '/keys'
  await page.goto(list)
  const rights = page.getByRole('button', { name: 'Rechte und Budget von Wochenbericht' })
  await rights.getByText('Lesen und schreiben', { exact: true }).waitFor()
  await rights.getByText(/^0,\d\d\s€ von 10\s€$/).waitFor()
  const open = async () => {
    await page.getByRole('button', { name: 'Aktionen für Wochenbericht' }).click()
    await page.getByRole('menuitem', { name: 'Aktivität und Käufe' }).click()
    await page.getByRole('heading', { level: 1, name: 'Wochenbericht', exact: true }).waitFor()
  }
  await open()
  await page.getByText(/^von 10\s€ in 30 Tagen$/).waitFor()
  await page
    .locator('.va-buy')
    .filter({ hasText: 'Keyword-Daten' })
    .getByText('garten.example · Wird geliefert · erlaubt durch Budget')
    .waitFor()
  await looks(page, 'budget')

  // Paused: the next purchase is a question with a link.
  await page.getByRole('button', { name: 'Einkaufen pausieren' }).click()
  await page.getByRole('button', { name: 'Einkaufen fortsetzen' }).waitFor()
  const asked = await buy('hochbeet')
  assert.equal(asked.state, 'waiting_approval')
  assert.equal(asked.reason, 'paused')
  assert.ok(asked.approval)
  assert.equal(left(asked), left(first))
  await page.goto(list)
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('switch', { name: 'Wochenbericht' }) })
  await row.getByText('1 Kauf wartet auf dich').waitFor()
  await rights.getByText('Pausiert', { exact: true }).waitFor()
  await looks(page, 'budget-list')
  await open()
  await visible('Ein Kauf wartet auf dich')
  await looks(page, 'budget-waits')
  await page.getByRole('button', { name: 'Kauf ansehen' }).first().click()
  await page.waitForURL(asked.approval.url)
  await page
    .getByRole('heading', { level: 1, name: 'Wochenbericht möchte Keyword-Daten kaufen' })
    .waitFor()
  await visible('Einkaufen ist pausiert.')
  const once = page.getByRole('button', { name: /^Einmal für höchstens 0,\d\d\s€ kaufen$/ })
  await once.waitFor()
  await looks(page, 'approval')

  // Somebody without the right to buy sees the question, but no button.
  const other = await context.browser()?.newContext()
  assert.ok(other)
  resources.defer(() => other.close())
  const signedIn = await other.request.post(site.origin + '/api/v1/demo', {
    headers: { origin: site.origin },
    data: { profile: 'reader' },
  })
  assert.equal(signedIn.status(), 200)
  const reader = await other.newPage()
  await reader.goto(asked.approval.url)
  await reader.getByText('Freigeben darf nur, wer für diese Website einkaufen darf.').waitFor()
  assert.equal(await reader.getByRole('button', { name: /kaufen$|^Ablehnen$/ }).count(), 0)

  await once.click()
  await visible('Gekauft')
  await looks(page, 'approval-bought')
  // One time only: it does not count towards the budget.
  const allowed = Purchase.parse(await send('/purchases', { previewId: asked.previewId }))
  assert.equal(allowed.state, 'accepted')
  assert.equal(left(allowed), left(first))

  const refused = await buy('regentonne')
  assert.ok(refused.approval)
  await page.goto(refused.approval.url)
  await once.waitFor()
  await page.getByRole('button', { name: 'Ablehnen', exact: true }).click()
  await visible('Abgelehnt')
  await page.getByText(/hat abgelehnt\. Es wurde nichts gekauft\./).waitFor()
  assert.equal(
    Purchase.parse(await send('/purchases', { previewId: refused.previewId })).state,
    'declined',
  )

  // A keyword found before may be measured once more. The page says what that amount is for.
  const [found] = await add('gartenschere')
  const result = { absolute: 1, organic: 1, url: 'https://garten.example/', title: 'Gartenscheren' }
  await ok(
    await owner.call('keywords/readings', {
      id: found,
      reading: {
        ...{ kind: 'serp', source: 'manual', costCents: 0 },
        ...{ observedAt: Date.now() - 3 * 86_400_000 },
        value: { depth: 1, results: [result] },
      },
    }),
  )
  const measured = await order('/rankings/measurements/preview', { keywordIds: [found] })
  assert.ok(measured.approval)
  await page.goto(measured.approval.url)
  await page.getByText('Nur wenn ein Keyword plötzlich fehlt, wird es einmal nachgemessen.').waitFor()
  await looks(page, 'approval-rankings')
  await page.getByRole('link', { name: 'Käufe freigeben' }).click()
  await page.getByRole('link', { name: 'Freigabe öffnen' }).nth(1).waitFor()
  await looks(page, 'approvals')

  const grid = SavedGrid.parse(
    await send('/local/grids', {
      location: 'Hamburg',
      center: { lat: 53.55, lon: 9.99 },
      keywords: ['garten'],
      grid: 'ring9',
      cadence: 'weekly',
      maximumRuns: 3,
    }),
  )
  const series = await order(`/local/grids/${grid.id}/preview`, { version: grid.version })
  assert.ok(series.approval)
  await page.goto(series.approval.url)
  await page.getByText(/Wöchentlich.*3 Messungen für je höchstens/).waitFor()
  await page.getByText(/Höchstens .* in 30 Tagen/).waitFor()
  await page.getByRole('button', { name: /^Reihe bis .* freigeben$/ }).waitFor()
  assert.equal(await once.count(), 0)
  await looks(page, 'approval-local-schedule')
  await page.getByRole('button', { name: 'Ablehnen', exact: true }).click()
  await visible('Abgelehnt')

  // Less applies at once, more is a new agreement.
  await page.goto(`${site.origin}${agents}/${connection.number}`)
  await page.getByRole('button', { name: 'Einkaufen fortsetzen' }).click()
  await page.getByRole('button', { name: 'Einkaufen pausieren' }).waitFor()
  const edit = page.getByRole('button', { name: 'Budget ändern' })
  await edit.click()
  const change = dialog.getByRole('button', { name: /^(Speichern|Bis .* erlauben)$/ })
  const may = dialog.getByRole('group', { name: 'Was darf Wochenbericht?' })
  const amounts = dialog.getByRole('group', { name: 'Budget in 30 Tagen' })
  const own = dialog.getByRole('textbox', { name: 'Euro in 30 Tagen' })
  await fits(page, 'rights and budget')
  // No amount, right or exception moves the window.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, [
      ...['dialog[open]', '.va-rights .va-pick', '.va-budget', '.va-rights .va-rows'],
      ...['.va-rights .va-words', '.va-short', '.va-rights .actions'],
    ])
    await dialog.getByText(/^Je Kauf höchstens 2\s€\. Insgesamt 0,\d\d\s€ von 30\s€ bis /).waitFor()
    for (const name of ['Nur lesen', 'Lesen und schreiben']) {
      await may.getByRole('button', { name }).click()
      await room.check(`${name} at ${String(width)}`)
    }
    assert.equal(
      await amounts.getByRole('button', { name: 'Fragen' }).getAttribute('aria-pressed'),
      'true',
    )
    for (const amount of [/^Fragen$/, /^50\s€$/, /^10\s€$/]) {
      await amounts.getByRole('button', { name: amount }).click()
      await room.check(`${amount.source} at ${String(width)}`)
    }
    for (const [text, words] of [
      ['1250', /1\.250,00\s€ in 30 Tagen/],
      ['', 'Gib einen Betrag in Euro ein.'],
      ['10', /höchstens/],
    ] as const) {
      await own.fill(text)
      await dialog.getByText(words).first().waitFor()
      // The last one is what counts already.
      assert.equal(await change.isEnabled(), text === '1250')
      await room.check(`own amount ${text} at ${String(width)}`)
    }
    const opener = dialog.getByRole('button', { name: /^Genauer einstellen/ })
    const kept = await own.inputValue()
    const sites = dialog.locator('.va-rights .va-pick')
    await sites.press('Enter')
    await dialog.locator('.dialog-page h2:focus').waitFor()
    assert.equal(await dialog.count(), 1)
    await page.keyboard.press('Escape')
    assert.ok(await sites.evaluate((button) => button === document.activeElement))
    assert.equal(await own.inputValue(), kept)
    await room.check('back from website selection')
    await opener.press('Enter')
    const fine = page.getByRole('dialog', { name: 'Genauer einstellen' })
    await fine.locator('h2:focus').waitFor()
    assert.equal(await dialog.count(), 1)
    await page.keyboard.press('Escape')
    assert.ok(await opener.evaluate((button) => button === document.activeElement))
    assert.equal(await own.inputValue(), kept)
    await opener.click()
    if (width > 500) await fine.getByRole('button', { name: 'Arbeiten', exact: true }).click()
    else await fine.getByRole('combobox', { name: 'Genauer einstellen' }).selectOption('work')
    await fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Ansehen' }).click()
    await fine.getByRole('button', { name: 'Übernehmen' }).click()
    await dialog.getByText('Eine Änderung').waitFor()
    await room.check('fine-tuned at ' + String(width))
    await dialog.getByRole('button', { name: 'Zurücksetzen' }).click()
    await room.check('reset at ' + String(width))
    await dialog.getByRole('button', { name: 'Schließen' }).click()
    await edit.click()
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await amounts.getByRole('button', { name: /^20\s€$/ }).click()
  assert.match(await change.innerText(), /^Bis 20\s€ erlauben$/)
  await dialog.getByText(/höchstens 2,00\s€ je Kauf, 20,00\s€ in 30 Tagen/).waitFor()
  await looks(page, 'budget-more', 'dialog[open]')
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/^von 20\s€ in 30 Tagen$/).waitFor()

  // A website that joins later is not part of the agreement until the owner says so. The page
  // hears nothing of the server from here on, otherwise it would show the newest one by itself.
  await page.route('**/api/v1/events', () => undefined)
  await many.add(many.customers.cafe, 'eisdiele.example')
  await page.goto(list)
  await row.getByText('Budget gilt nicht überall').waitFor()
  await rights.click()
  await dialog.getByText(/^Das Budget gilt für 9 von 10 Websites\. Auf den anderen fragt /).waitFor()
  assert.ok(await change.isDisabled())
  await dialog.getByRole('button', { name: 'Auf alle ausweiten' }).click()
  await dialog.getByText('Das Budget gilt mit deiner Zustimmung für alle 10 Websites.').waitFor()
  await fits(page, 'a wider budget')
  await looks(page, 'budget-wider', 'dialog[open]')
  // One more came while the page stood there. Nobody saw it, so nothing is agreed.
  await many.add(many.customers.cafe, 'backstube.example')
  await change.click()
  await dialog.getByText('Inzwischen hat sich etwas geändert').waitFor()
  await dialog.getByText('Das Budget gilt mit deiner Zustimmung für alle 11 Websites.').waitFor()
  await fits(page, 'a changed selection')
  await looks(page, 'budget-changed', 'dialog[open]')
  const covered = async () =>
    (
      await admin.query<{ sites: string[] }>(
        'SELECT sites FROM app.grant_mandate WHERE grant_id=$1 AND ended_at IS NULL',
        [connection.id],
      )
    ).rows.map(({ sites }) => sites.length)
  assert.deepEqual(await covered(), [9])
  // The added website changes access. Saving refreshes both the list and the dashboard.
  // Keep the stream paused through the last click. The dashboard then reopens it
  // and rebuilds the page, so the disappearing warning alone isn't a ready signal.
  const updates = page.waitForRequest('**/api/v1/events')
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await covered(), [11])
  await updates
  await page.unroute('**/api/v1/events')
  await row.waitFor()
  await row.getByText('Budget gilt nicht überall').waitFor({ state: 'detached' })

  await open()
  await edit.click()
  await amounts.getByRole('button', { name: /^10\s€$/ }).click()
  assert.equal(await change.innerText(), 'Speichern')
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/^von 10\s€ in 30 Tagen$/).waitFor()
  await page.getByRole('button', { name: 'Rechte und Budget' }).click()
  await amounts.getByRole('button', { name: 'Fragen' }).click()
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Budget festlegen' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Einkaufen pausieren' }).count(), 0)
  p.clean()
})
