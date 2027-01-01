// The AI checker under Tools: a priced check of any domain, and below it the free reading of
// the answers a website has already stored.
import assert from 'node:assert/strict'
import { QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
import { CheckOffer, CheckPage } from '@crawlfoundry/contracts/domain-checks'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { countAnswers } from '@crawlfoundry/core'
import { Stored } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
import { pictures } from './browser.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'

await test('the AI checker buys after consent and reads saved answers for free', async () => {
  await using p = await product(undefined, undefined, undefined, { marketPurchases: true })
  const { site, page, dialog, visible } = p
  const owner = await featureClient(site, 'owner')
  const save = async (title: string, body: object) =>
    Stored.parse(
      await ok(
        await owner.call('documents/save', {
          id: randomUUID(),
          title,
          version: null,
          maximumCents: 0,
          body,
        }),
      ),
    )
  const text = 'Wo kaufe ich Rosen?'
  const { id: prompt } = await save(text, {
    kind: 'prompt',
    text,
    brand: 'Garten',
    market: 'DE',
    language: 'de',
    tracked: true,
  })
  await save('Observation', {
    kind: 'answer',
    model: 'Assistant A',
    prompt,
    observedAt: Date.now() - 4000,
    response: 'Garten hat Rosen.',
    citations: ['https://garten.example/rosen/'],
    sources: [],
    followUps: [],
  })
  await countAnswers(site.db, new AbortController().signal)

  // The former page of the website keeps its website.
  await page.goto(site.origin + '/o/studio-nord/w/garten-example/ai/checker')
  await page.waitForURL(/\/tools\/checker\?site=/u)
  const own = page.locator('.visibility-checker')
  await own.getByText('Antworten mit Link · 1 von 1').waitFor()
  await verifyLayout(page, 'checker with saved answers')
  await accessibility(page)
  // Another website has no answers yet and names the way to them.
  await own.getByRole('combobox', { name: 'Website', exact: true }).selectOption({ index: 1 })
  await visible('Noch keine KI-Antworten gespeichert. Sie entstehen in der KI-Sichtbarkeit.')

  const lead = page.locator('.dc-lead')
  await lead.getByRole('combobox').fill('garten.example')
  await page.getByLabel('Thema').fill('Rosen')
  await page.route(
    '**/checks/quote',
    async (route) => {
      const response = await route.fetch()
      const json = CheckOffer.parse(await response.json())
      assert.equal(json.state, 'offer')
      json.quote.blocked = 'closed'
      await route.fulfill({ response, json })
    },
    { times: 1 },
  )
  await page.getByRole('combobox', { name: 'Markt und Sprache' }).selectOption('US|en')
  const check = lead.getByRole('button', { name: /^Prüfen/u })
  await check.click()
  await visible('Der Verkauf ist gerade geschlossen. Frühere Prüfungen bleiben offen.')
  assert.ok(await dialog.getByRole('button', { name: /^Für höchstens/u }).isDisabled())
  await dialog.getByRole('button', { name: 'Abbrechen' }).click()
  await dialog.waitFor({ state: 'detached' })
  await check.click()
  await verifyLayout(page, 'checker price')
  await dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/u }).click()
  await page
    .getByRole('heading', { name: 'Wer liefert der KI die Antworten?', exact: true })
    .waitFor({ timeout: 90_000 })
  await visible('Keine Antwort nennt garten.example als Quelle')
  // A direct link still opens when only AI visibility is enabled.
  let readOnly = false
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch()
    const dashboard = Dashboard.parse(await response.json())
    for (const workspace of dashboard.sites) {
      workspace.modules = workspace.modules?.filter((item) => item !== 'backlinks')
      if (readOnly) workspace.canStart = false
    }
    if (dashboard.directory) dashboard.directory.tools = ['visibility']
    await route.fulfill({ response, json: dashboard })
  })
  await page.reload()
  await visible('Wer liefert der KI die Antworten?')
  await visible('Als Quelle genannt · ChatGPT')
  await visible('Als Quelle genannt · Google')
  let mixed = true
  await page.route('**/checks/page', async (route) => {
    const response = await route.fetch()
    const json = CheckPage.parse(await response.json())
    assert.ok(json.body)
    json.findings = mixed
      ? [
          {
            brandStatus: 'with_link',
            brandReason: null,
            mentioned: true,
            competitors: ['beet.example'],
          },
          { brandStatus: 'not_mentioned', brandReason: null, mentioned: false, competitors: [] },
        ]
      : []
    json.findings.push({
      brandStatus: 'unknown',
      brandReason: 'no_answer',
      mentioned: null,
      competitors: null,
    })
    json.body.stored = {
      type: 'storedAnswers',
      total: mixed ? 5 : 3,
      skipped: 2,
      rows: [
        ...(mixed
          ? [
              {
                engine: 'google',
                question: 'Tulpen?',
                answer: 'Garten und Beet & Blatt.',
                sources: [{ url: 'https://garten.example/tulpen', domain: 'garten.example' }],
                months: [],
                volume: 0,
              },
              {
                engine: 'chatgpt',
                question: 'Tulpen?',
                volumeKind: 'ai_estimate',
                aiRequests: { engine: 'chatgpt', estimate: 17, observedAt: 1 },
                answer: 'Ja.',
                sources: [{ url: 'https://garten.example/tulpen', domain: 'garten.example' }],
                months: [],
                volume: null,
              },
            ]
          : []),
        { engine: 'google', question: 'Rosen?', answer: '', sources: [], months: [], volume: null },
      ],
    }
    await route.fulfill({ response, json })
  })
  await page.reload()
  await visible('Eine Antwort nennt keine Quelle.')
  const notice = page.getByText('Eine Antwort nennt keine Quelle.', { exact: true })
  assert.equal(await notice.count(), 1)
  await page
    .locator('.tl-row')
    .filter({ has: notice })
    .getByRole('heading', { name: 'Fragen' })
    .waitFor()
  await page.locator('.dc-stand').filter({ hasText: '2 Antworten wurden nicht übernommen.' }).waitFor()
  const table = page.locator('.tl-table').filter({ hasText: 'Tulpen?' })
  await table.getByRole('cell', { name: '0', exact: true }).waitFor()
  await table.getByRole('cell', { name: '17', exact: true }).waitFor()
  await table.getByText(/Noch unbekannt .*Antwort fehlt/).waitFor()
  const brand = page.getByRole('combobox', { name: 'Deine Marke', exact: true })
  const rival = page.getByRole('combobox', { name: 'Genannte Wettbewerber' })
  const filters = page.locator('.feature-row').filter({ has: rival })
  const viewport = page.viewportSize()
  const theme = await page.evaluate(() => document.documentElement.dataset.theme)
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    for (const mode of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
      }, mode)
      await brand.selectOption('with_link')
      await rival.selectOption('beet.example')
      await table.getByText(/Deine Marke · Mit Link/).waitFor()
      assert.equal(await table.getByRole('checkbox').count(), 1)
      const name = `checker-filters-${width}-${mode}`
      await verifyLayout(page, name)
      await accessibility(page, '.feature-row')
      for (const field of [brand, rival]) {
        const box = await field.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width, name)
      }
      if (pictures) await filters.screenshot({ path: `.agent-work/staging/browser/${name}.png` })
      await rival.selectOption('')
      await brand.selectOption('')
      await table.getByText(/Deine Marke · Nicht genannt/).waitFor()
    }
  }
  if (viewport) await page.setViewportSize(viewport)
  await page.evaluate((value) => {
    if (value) document.documentElement.dataset.theme = value
    else delete document.documentElement.dataset.theme
  }, theme)
  await rival.selectOption('beet.example')
  await table.getByText(/Deine Marke · Mit Link/).waitFor()
  assert.equal(await table.getByRole('checkbox').count(), 1)
  await brand.selectOption('not_mentioned')
  await page.getByText('Keine Frage passt zu deiner Auswahl.').waitFor()
  await rival.selectOption('')
  await table.getByText(/Deine Marke · Nicht genannt/).waitFor()
  await brand.selectOption('')
  const chart = page.locator('.tc-map')
  await chart.getByLabel('Google · Tulpen?', { exact: true }).click()
  await page.locator('.tc-focus').getByText('0 Suchen im Monat').waitFor()
  await chart.getByLabel('ChatGPT · Tulpen?', { exact: true }).click()
  await page.locator('.tc-focus').getByText('Geschätzt 17 Anfragen im Monat').waitFor()
  const heights = await chart
    .locator('.column i')
    .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().height))
  assert.ok(heights[1]! > heights[0]!)
  await table.getByRole('checkbox', { name: /Google · Tulpen/ }).check()
  assert.ok(await table.getByRole('checkbox', { name: /ChatGPT · Tulpen/ }).isChecked())
  await visible('1 Frage beobachten')
  await page.getByRole('checkbox', { name: /Google · Rosen/ }).check()
  await page.getByRole('combobox', { name: 'Website', exact: true }).selectOption(site.fixture.a)
  await p.click('2 Fragen beobachten')
  const lines = dialog.getByRole('textbox', { name: 'Deine Fragen' })
  await lines.waitFor()
  assert.equal(await lines.inputValue(), 'Tulpen?\nRosen?')
  await dialog.getByLabel('Markenname', { exact: true }).waitFor()
  assert.deepEqual(
    await dialog
      .getByRole('combobox')
      .evaluateAll((fields) => fields.map((field) => (field as HTMLSelectElement).value)),
    ['US', 'en'],
  )
  await p.accept('Weiter')
  const later = dialog.getByText('Nur speichern', { exact: true })
  if (await later.count()) await later.click()
  const saved = page.waitForResponse((response) => response.url().endsWith('/visibility-questions'))
  const checkAddress = page.url()
  await p.accept('Speichern')
  const reply = await saved
  assert.ok(reply.ok())
  const added = QuestionBatchResult.parse(await reply.json())
  assert.equal(added.workspaceId, site.fixture.a)
  assert.equal(added.done.length, 2)
  await page.waitForURL(/\/ai\/prompts/u)
  await page.goto(checkAddress)
  await table.getByRole('checkbox', { name: /Google · Tulpen/ }).check()
  await page.getByRole('combobox', { name: 'Website', exact: true }).selectOption(site.fixture.a)
  await p.click('1 Frage beobachten')
  await dialog.getByLabel('Markenname', { exact: true }).waitFor()
  await p.accept('Weiter')
  if (await later.count()) await later.click()
  await p.accept('Speichern')
  await dialog.getByText('Diese Frage gibt es schon.', { exact: true }).waitFor()
  mixed = false
  readOnly = true
  await page.goto(checkAddress)
  await visible('Eine Antwort gefunden, sie nennt keine Quelle.')
  assert.equal(await notice.count(), 0)
  assert.equal(await page.getByRole('checkbox', { name: /Google · Rosen/ }).count(), 0)
  await page.locator('.dc-stand').filter({ hasText: '2 Antworten wurden nicht übernommen.' }).waitFor()
  await page.goto(site.origin + '/tools/prompts')
  await page.getByRole('combobox', { name: 'Website', exact: true }).selectOption('')
  await page.getByRole('heading', { name: 'Gefundene Fragen' }).waitFor()
  await brand.selectOption('unknown')
  await page
    .locator('.tl-table')
    .getByText(/Noch unbekannt .*Antwort fehlt/)
    .waitFor()
  assert.equal(await page.getByRole('checkbox', { name: /Google · Rosen/ }).count(), 0)
  await verifyLayout(page, 'discovered questions without text')
  p.clean()
})
