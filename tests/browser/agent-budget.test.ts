import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CreatedConnection } from '@crawlfoundry/contracts/agent/connections'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { MutationResult } from '@crawlfoundry/contracts/keywords'
import { Client } from 'pg'
import { rateScope } from '../../packages/core/src/keyword-quote.ts'
import { recordAgreement } from '../../packages/database/src/purchase-channel.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { featureClient, ok } from '../features.ts'
import { exampleRates } from '../keyword-orders.ts'
import { looks, still } from './agents.ts'
import { product } from './product.ts'

const agents = '/o/studio-nord/settings/agents'

// The installation buys with its own account and pays the invoice of the supplier.
await test('an owner allows a budget, pauses it and answers what the program asks', async () => {
  const keywordRates = exampleRates({ channel: 'selfhost' })
  await using p = await product({ keywordRates }, undefined, undefined, { open: false })
  const { site, page, context, dialog, visible } = p
  await using resources = new AsyncDisposableStack()
  const owner = await featureClient(site, 'owner')
  // The level with purchases starts with a budget. Its sentence stands above the button.
  await page.goto(site.origin + agents)
  await page.getByRole('link', { name: 'Eigenen Code verbinden' }).click()
  const pane = page.locator('.va-pane:not([inert])')
  await pane.getByLabel('Name', { exact: true }).fill('Wochenbericht')
  assert.equal(await pane.getByRole('combobox', { name: 'Stufe' }).inputValue(), 'buy')
  await pane.getByRole('combobox', { name: 'Budget in 30 Tagen' }).selectOption('1000')
  await pane
    .getByText(/höchstens 2,00\s€ je Kauf, 10,00\s€ in 30 Tagen und 30,00\s€ insgesamt/)
    .waitFor()
  await pane.getByText(/Die Rechnung kommt direkt vom Lieferanten in US-Dollar\./).waitFor()
  await looks(page, 'budget-key')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/connections'),
  )
  await pane.getByRole('button', { name: /^Erstellen und bis 10\s€ in 30 Tagen erlauben$/ }).click()
  const { connection, token } = CreatedConnection.parse(await (await created).json())
  // Only an own account of this website has a price in euros. Nothing leaves this test:
  // it has neither credentials nor a worker, so every order stays in the queue.
  Object.assign(keywordRates, {
    simulated: false,
    direct: {
      organizationId: site.fixture.org,
      workspaceId: site.fixture.a,
      customerId: connection.customerId,
      grantId: randomUUID(),
    },
  })
  // The terms of the supplier allow this installation to hand the data to programs.
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  const { rows } = await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')
  await recordAgreement(
    admin,
    {
      epoch: rows[0]?.epoch ?? assert.fail(),
      channel: 'selfhost',
      supplier: 'dataforseo',
      accountHash: rateScope(keywordRates),
      products: ['keywordMetrics', 'organic'],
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

  await page.goto(site.origin + agents)
  const row = page.getByRole('row', { name: /Wochenbericht/ })
  await row.getByText('Mitarbeiten und einkaufen', { exact: true }).waitFor()
  await row
    .getByText(/^0,\d\d\s€ von 10\s€$/)
    .last()
    .waitFor()
  await row.getByRole('link', { name: /Wochenbericht/ }).click()
  await page.getByRole('heading', { level: 1, name: /^Wochenbericht für / }).waitFor()
  await page.getByText(/^von 10\s€ in 30 Tagen$/).waitFor()
  await page.locator('.va-buys summary').filter({ hasText: 'Keyword-Daten' }).click()
  await page.locator('.va-buys').getByText('Wird geliefert').waitFor()
  await looks(page, 'budget')

  // Paused: the next purchase is a question with a link.
  await page.getByRole('button', { name: 'Einkaufen pausieren' }).click()
  await page.getByRole('button', { name: 'Einkaufen fortsetzen' }).waitFor()
  const asked = await buy('hochbeet')
  assert.equal(asked.state, 'waiting_approval')
  assert.equal(asked.reason, 'paused')
  assert.ok(asked.approval)
  assert.equal(left(asked), left(first))
  await page.goto(site.origin + agents)
  await row.getByText('1 Kauf wartet auf dich').last().waitFor()
  await row.getByText('Pausiert', { exact: true }).last().waitFor()
  await looks(page, 'budget-list')
  await row.getByRole('link', { name: /Wochenbericht/ }).click()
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

  // Less applies at once, more is a new agreement.
  await page.goto(`${site.origin}${agents}/${connection.number}`)
  await page.getByRole('button', { name: 'Einkaufen fortsetzen' }).click()
  await page.getByRole('button', { name: 'Einkaufen pausieren' }).waitFor()
  await page.getByRole('button', { name: 'Budget ändern' }).click()
  const change = dialog.getByRole('button', { name: /^(Speichern|Bis .* erlauben)$/ })
  // No level, amount or exception moves the window.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const room = await still(page, ['dialog[open]', '.va-levels', '.va-budget', '.va-rows', '.va-foot'])
    await dialog.getByText(/^Je Kauf höchstens 2\s€\. Insgesamt 0,\d\d\s€ von 30\s€ bis /).waitFor()
    for (const name of [/^Ansehen/, /^Mitarbeiten(?! und)/, /^Mitarbeiten und einkaufen/]) {
      await dialog.getByRole('radio', { name }).check()
      await room.check(`${name.source} at ${width}`)
    }
    for (const amount of ['0', '50', '10']) {
      await dialog.getByRole('button', { name: new RegExp(`^${amount}\\s€$`) }).click()
      await room.check(`${amount} at ${width}`)
    }
    assert.equal(
      await dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
      0,
      'nothing sticks out at ' + width,
    )
    const own = dialog.getByRole('textbox', { name: 'Euro in 30 Tagen' })
    for (const [text, words] of [
      ['1250', /1\.250,00\s€ in 30 Tagen/],
      ['', 'Gib einen Betrag in Euro ein.'],
      ['10', /höchstens/],
    ] as const) {
      await own.fill(text)
      await dialog.getByText(words).first().waitFor()
      // The last one is what counts already.
      assert.equal(await change.isEnabled(), text === '1250')
      await room.check(`own amount ${text} at ${width}`)
    }
    await dialog.getByRole('button', { name: /^Genauer einstellen/ }).click()
    const fine = page.getByRole('dialog', { name: 'Genauer einstellen' })
    if (width > 500) await fine.getByRole('button', { name: /^Bereiche/ }).click()
    await fine.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: 'Ansehen' }).click()
    await fine.getByRole('button', { name: 'Übernehmen' }).click()
    await dialog.getByText('Eine Änderung').waitFor()
    await room.check('fine-tuned at ' + width)
    await dialog.getByRole('button', { name: 'Zurücksetzen' }).click()
    await room.check('reset at ' + width)
    await dialog.getByRole('button', { name: 'Abbrechen' }).click()
    await page.getByRole('button', { name: 'Budget ändern' }).click()
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await dialog.getByRole('button', { name: /^20\s€$/ }).click()
  assert.match(await change.innerText(), /^Bis 20\s€ in 30 Tagen erlauben$/)
  await dialog.getByText(/höchstens 2,00\s€ je Kauf, 20,00\s€ in 30 Tagen/).waitFor()
  await looks(page, 'budget-more', 'dialog[open]')
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/^von 20\s€ in 30 Tagen$/).waitFor()
  await page.getByRole('button', { name: 'Budget ändern' }).click()
  await dialog.getByRole('button', { name: /^10\s€$/ }).click()
  assert.equal(await change.innerText(), 'Speichern')
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/^von 10\s€ in 30 Tagen$/).waitFor()
  await page.getByRole('button', { name: 'Stufe ändern' }).click()
  await dialog.getByRole('radio', { name: /^Mitarbeiten(?! und)/ }).check()
  await change.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Budget festlegen' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Einkaufen pausieren' }).count(), 0)
  p.clean()
})
