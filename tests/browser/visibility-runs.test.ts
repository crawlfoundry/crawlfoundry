import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { featureClient, ok } from '../features.ts'
import { visibilityModel } from '../visibility-model.ts'
import { product } from './product.ts'
import { saleClosed } from './sale-closed.ts'

await test('operator-paid requests show the direct maximum once and in the shared schedule', async () => {
  const sent: string[] = []
  const providers: Record<string, unknown> = {
    visibility: {
      transports: {
        openrouter: () => {
          sent.push('openrouter')
          return Promise.resolve(
            JSON.stringify({
              id: 'gen-local-quote',
              model: 'openai/gpt-5.2',
              choices: [{ finish_reason: 'stop', message: { content: 'Florist verkauft Rosen.' } }],
              usage: {
                prompt_tokens: 12000,
                completion_tokens: 500,
                cost: 0.035,
                is_byok: false,
                cost_details: { server_tool_cost: 0.007 },
              },
            }),
          )
        },
      },
    },
  }
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page, dialog, click, accept } = p
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  const { identity } = Dashboard.parse(
    await (await page.request.get(site.origin + '/api/v1/dashboard')).json(),
  )
  const response = await page.request.post(site.origin + '/api/v1/operator/providers', {
    headers: { origin: site.origin, 'X-Crawl-Session': identity.session },
    data: {
      kind: 'openrouter',
      version: 0,
      secret: 'local-fake-router-credential',
      settings: {
        models: ['openai/gpt-5.2'],
        eurPerUsd: '1',
        monthlyLimitCents: 500,
      },
    },
  })
  assert.ok(ProviderResult.parse(await response.json()).ok)
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Wer verkauft Rosen?')
  await dialog.getByLabel('Markenname').fill('Florist')
  await dialog.getByLabel('Für die Auswertung vormerken').check()
  await accept('Prompt speichern')
  // The same account also offers Claude and Perplexity.
  await page.getByRole('combobox', { name: 'Anbieter', exact: true }).selectOption('openrouter')
  await click('Modell abfragen')
  await dialog.getByText('Betreiber zahlt direkt').waitFor()
  await dialog.getByRole('button', { name: 'Verbindlich abfragen · max. 0,74 €' }).waitFor()
  assert.equal(await dialog.getByText('Verfügbares Guthaben').count(), 0)
  await dialog.getByText('Gültig bis').waitFor()
  await saleClosed(p, 'run', /^Verbindlich abfragen/u)
  assert.equal(sent.length, 0)
  await click('Modell abfragen')
  await accept('Verbindlich abfragen · max. 0,74 €')
  await page.getByText(/^Letzte Abfragen/u).click()
  await page.getByText(/Einmalige Modellabfrage · 0,04 USD/u).waitFor()
  assert.deepEqual(sent, ['openrouter'])
  await click('Abfragen planen')
  await dialog.getByRole('checkbox', { name: 'Wer verkauft Rosen?', checked: true }).waitFor()
  await dialog.getByText('Eigener Zugang beim Anbieter').waitFor()
  await dialog.getByText(/^Insgesamt höchstens .+ bis /u).waitFor()
  // The suggested limit of 1 € covers the dearest single answer of 0,74 €. A month has up to five weeks.
  await dialog.getByRole('button', { name: 'Zeitplan starten · höchstens 5,00 € im Monat' }).waitFor()
  assert.equal(sent.length, 1)
  p.clean()
})

await test('from the explorer through explicit local consent to a dated answer, source and the shared schedule', async () => {
  await using model = await visibilityModel()
  await using p = await product(model.providers)
  const { site, page, dialog, click, visible, accept, screens } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await click('Prompt hinzufügen')
  await dialog
    .getByRole('textbox', { name: 'Prompt', exact: true })
    .fill('Welches Werkzeug vergleicht Seiten?')
  await dialog.getByLabel('Markenname').fill('Foundry')
  await dialog.getByLabel('Für die Auswertung vormerken').check()
  const saved = page.waitForResponse((response) => response.url().endsWith('/documents/save'))
  await accept('Prompt speichern')
  await visible('Modell abfragen')
  assert.equal(model.calls.length, 0)
  const { id: prompt, kind, version, workspaceId } = Stored.parse(await (await saved).json())
  assert.equal(kind, 'prompt')
  assert.equal(workspaceId, site.fixture.a)
  assert.match(new URL(page.url()).pathname, /\/ai\/prompts\/\d+$/)
  assert.ok(!page.url().includes(prompt))
  const owner = await featureClient(site, 'owner')
  const yesterday = Date.now() - 86400000
  await ok(
    await owner.call('documents/save', {
      id: randomUUID(),
      title: 'Observation',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'answer',
        model: model.state.model,
        prompt,
        observedAt: yesterday,
        response: 'Eine andere Empfehlung.',
        citations: [],
        sources: [],
        followUps: [],
      },
    }),
  )
  await page.goto(page.url())
  await click('Modell abfragen')
  await dialog.getByText(/512 Ausgabetokens/u).waitFor()
  assert.equal(model.calls.length, 0)
  await accept('Einmal abfragen · 0,00 €')
  await page.getByText(/1 von 200 Prompts im Tracking/u).waitFor()
  await visible('Erwähnungen je Tag')
  await screens('ai-local-results')
  const days = page.getByRole('combobox', { name: 'Antworten nach Messtag (UTC)' })
  await days.selectOption(new Date(yesterday).toISOString().slice(0, 10))
  await click(model.state.model)
  await dialog.getByText('Eine andere Empfehlung.').waitFor()
  await dialog.getByText('Manuell erfasst').waitFor()
  await page.keyboard.press('Escape')
  await days.selectOption('')
  await click(model.state.model)
  await dialog.getByText(model.state.answer).waitFor()
  await dialog.getByText(model.state.citation, { exact: true }).waitFor()
  await dialog.getByText(model.state.research, { exact: true }).waitFor()
  await dialog.getByText('Einmalige Modellabfrage').waitFor()
  assert.equal(await dialog.getByText('https://unverified.example/', { exact: true }).count(), 0)
  await page.keyboard.press('Escape')

  // A single plan from before stays visible. It can be ended or replaced by the shared schedule.
  const status = async () =>
    VisibilityState.parse(
      await ok(await owner.call('documents/visibility-runs', { action: 'status', prompt })),
    )
  const offer = (await status()).offers[0]
  assert.ok(offer)
  await ok(
    await owner.call('documents/visibility-runs', {
      action: 'schedule',
      prompt,
      version,
      provider: offer.provider,
      profile: offer.profile,
      maximumCents: 0,
      priceVersion: offer.priceVersion,
      confirmed: true,
      days: 1,
      runs: 3,
      previous: null,
    }),
  )
  await page.goto(page.url())
  await visible('Einzelnen Zeitplan beenden')
  await click('Abfragen planen')
  const merging = dialog.getByText(
    'Mit deiner Zustimmung enden alle einzelnen Zeitpläne dieser Website.',
  )
  await merging.waitFor()
  // A change elsewhere, like an answer that was just counted, loads the page again behind the window.
  const reloaded = page.waitForResponse((response) => response.url().endsWith('/documents/visibility'))
  await ok(
    await owner.call('documents/save', {
      id: randomUUID(),
      title: 'Notiz',
      version: null,
      maximumCents: 0,
      body: { kind: 'note', content: 'Etwas anderes.', origin: null, tags: [], reviewed: true },
    }),
  )
  await (await reloaded).finished()
  await merging.waitFor()
  await page.keyboard.press('Escape')
  await click('Einzelnen Zeitplan beenden')
  await page.getByText('Einzelnen Zeitplan beenden').waitFor({ state: 'detached' })
  assert.equal((await status()).plans[0]?.remaining, 0)

  // Without a schedule the window starts with this question. A free model needs no end and no balance.
  await click('Abfragen planen')
  const chosen = dialog.getByRole('checkbox', {
    name: 'Welches Werkzeug vergleicht Seiten?',
    checked: true,
  })
  await chosen.waitFor()
  await dialog.getByRole('button', { name: 'Täglich', exact: true }).click()
  await screens('ai-local-consent')
  await accept('Zeitplan einrichten')
  await dialog.waitFor({ state: 'hidden' })
  await page.reload()

  // With a schedule the same button opens it for changes.
  await click('Abfragen planen')
  await dialog.getByText('Zeitplan ändern', { exact: true }).waitFor()
  await chosen.waitFor()
  await dialog.getByRole('button', { name: 'Täglich', exact: true, pressed: true }).waitFor()
  await dialog.getByRole('button', { name: 'Wöchentlich', exact: true }).click()
  await accept('Änderungen speichern')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(model.calls.length, 1)
  model.state.finish = 'length'
  await click('Modell abfragen')
  await accept('Einmal abfragen · 0,00 €')
  await page.getByText(/Letzte Abfragen.*Keine verwertbare Antwort/u).waitFor()
  await visible('100 %')
  await click('Sprache wechseln · EN')
  await visible('Ask the model')
  await click('Schedule requests')
  await dialog.getByText('Change schedule', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Weekly', exact: true, pressed: true }).waitFor()
  await screens('ai-local-schedule-en')
  await page.keyboard.press('Escape')
  assert.equal(model.calls.length, 2)
  p.clean()
})
