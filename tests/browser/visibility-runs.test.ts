import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Stored } from '@crawlfoundry/contracts/documents'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import { QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
import { countAnswers } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { modelProbe, visibilityModel } from '../visibility-model.ts'
import { product } from './product.ts'
import { saleClosed } from './sale-closed.ts'
import { switchLanguage } from './language.ts'

await test('operator-paid requests show the direct maximum once and in the shared schedule', async () => {
  const sent: string[] = []
  const providers: Record<string, unknown> = {
    externalSend: modelProbe,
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
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Wer verkauft Rosen?')
  await dialog.getByLabel('Markenname').fill('Florist')
  await accept('Weiter')
  // The same account also offers Claude and Perplexity.
  await dialog.getByRole('button', { name: 'Nur OpenRouter', exact: true }).click()
  await dialog.getByRole('checkbox', { name: /OpenRouter/u, checked: true, disabled: true }).waitFor()
  for (const name of [/Claude/u, /Perplexity/u])
    await dialog.getByRole('checkbox', { name, checked: false }).waitFor()
  // The price stands on the button, who pays and what it is made of above it.
  const measure = dialog.getByRole('button', { name: /^Messen.*0,74\s€$/u, disabled: false })
  await measure.waitFor()
  await dialog.getByText(/Eigener Zugang beim Anbieter\./u).waitFor()
  await dialog.getByText('Eine Antwort, etwa', { exact: false }).waitFor()
  assert.equal(await dialog.getByText(/Guthaben/u).count(), 0)
  await saleClosed(p, dialog.getByRole('button', { name: /^Messen/u }), true)
  assert.equal(sent.length, 0)
  await measure.click()
  // The one click stored the question and bought its answer.
  const detail = page.locator('.kv-detail')
  await detail.locator('.kv-text').getByText('Florist verkauft Rosen.').waitFor()
  assert.deepEqual(sent, ['openrouter'])
  await click('Messungen und Zeitplan')
  await dialog.getByRole('row').filter({ hasText: 'Von Hand' }).getByText('1 von 1').waitFor()
  await dialog.locator('.kv-run').getByRole('button').click()
  await dialog.getByRole('row').filter({ hasText: 'OpenRouter' }).getByText('1 von 1').waitFor()
  await accept('Zurück')
  await accept('Zeitplan')
  await accept('Zeitplan einrichten')
  await dialog.getByRole('button', { name: 'Auswählen', exact: true }).click()
  await dialog.getByRole('checkbox', { name: 'Wer verkauft Rosen?', checked: true }).waitFor()
  await accept('Weiter')
  await dialog.getByRole('checkbox', { name: /^OpenRouter/u, checked: true }).waitFor()
  await accept('Weiter')
  await dialog.getByText('Eigener Zugang beim Anbieter').waitFor()
  await dialog.getByLabel(/^Insgesamt höchstens bis /u).waitFor()
  // The suggested limit of 1 € covers the dearest single answer of 0,74 €. A month has up to five weeks.
  await dialog.getByRole('button', { name: 'Zeitplan starten · höchstens 5,00 € im Monat' }).waitFor()
  assert.equal(sent.length, 1)
  p.clean()
})

await test('from the explorer through explicit local consent to a dated answer, source and the shared schedule', async () => {
  await using model = await visibilityModel()
  await using p = await product(model.providers)
  const { site, page, dialog, click, accept, screens } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Welches Werkzeug vergleicht Seiten?')
  await dialog.getByLabel('Markenname').fill('Foundry')
  await accept('Weiter')
  await dialog.getByRole('button', { name: 'Nur speichern', exact: true }).click()
  const saved = page.waitForResponse((response) => response.url().endsWith('/visibility-questions'))
  await accept('Speichern')
  const [prompt] = QuestionBatchResult.parse(await (await saved).json()).done
  assert.ok(prompt)
  const detail = page.locator('.kv-detail')
  await detail.getByText('Noch nicht gemessen').waitFor()
  assert.equal(model.calls.length, 0)
  const owner = await featureClient(site, 'owner')
  const { kind, version, workspaceId } = Stored.parse(
    await ok(await owner.call('documents/prompt/' + prompt)),
  )
  assert.equal(kind, 'prompt')
  assert.equal(workspaceId, site.fixture.a)
  assert.match(new URL(page.url()).pathname, /\/ai\/prompts\/\d+$/)
  assert.ok(!page.url().includes(prompt))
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
  await countAnswers(site.db, new AbortController().signal)
  await page.goto(page.url())
  await detail.getByText('Eine andere Empfehlung.').waitFor()
  await detail.getByText(/Manuell erfasst/u).waitFor()
  assert.equal(model.calls.length, 0)
  // A free model says so on its button. One click, and the answer appears beside the list.
  const measure = detail.getByRole('button', { name: /^Messen\s*kostenlos$/u })
  await measure.click()
  await detail.locator('.kv-text').getByText(model.state.answer).waitFor()
  assert.equal(model.calls.length, 1)
  await screens('ai-local-results')
  await detail.getByRole('region', { name: 'Verlauf dieser Frage' }).getByRole('row').nth(2).waitFor()
  await detail.getByRole('button', { name: /^Quellen/u }).click()
  const links = (title: string) => detail.locator('.kv-links > div').filter({ hasText: title })
  await links('Verlinkt')
    .getByRole('link', { name: /guide\.example/u })
    .waitFor()
  await links('Nur gelesen')
    .getByRole('link', { name: /reference\.example/u })
    .waitFor()
  assert.equal(
    await detail
      .locator('.kv-links')
      .getByText(/unverified\.example/u)
      .count(),
    0,
  )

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
  // The icon of the schedule says on every tab that something waits for a decision.
  await click('Der Zeitplan braucht dich')
  await dialog.getByText('Einzelnen Zeitplan übernehmen').waitFor()
  await accept('Zeitplan einrichten')
  await accept('Weiter')
  await accept('Weiter')
  const merging = dialog.getByText(
    'Mit deiner Zustimmung enden alle einzelnen Zeitpläne dieser Website.',
  )
  await merging.waitFor()
  // A change elsewhere, like an answer that was just counted, loads the page again behind the window.
  const reloaded = page.waitForResponse((response) =>
    response.url().endsWith('/documents/visibility-schedule'),
  )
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
  await dialog
    .getByRole('button', {
      name: 'Zeitplan beenden: Welches Werkzeug vergleicht Seiten? bei Ollama',
      exact: true,
    })
    .click()
  await dialog.getByText('Alle Fragen regelmäßig messen').waitFor()
  assert.equal((await status()).plans[0]?.remaining, 0)

  // A free model needs no limits, no end and no balance.
  await accept('Zeitplan einrichten')
  await dialog.getByRole('button', { name: 'Auswählen', exact: true }).click()
  const chosen = dialog.getByRole('checkbox', {
    name: 'Welches Werkzeug vergleicht Seiten?',
    checked: true,
  })
  await chosen.waitFor()
  await accept('Weiter')
  await accept('Weiter')
  const rhythm = dialog.getByLabel('Rhythmus')
  await rhythm.selectOption('daily')
  assert.equal(await dialog.getByLabel('Wochentag').isDisabled(), true)
  await screens('ai-local-consent')
  await accept('Zeitplan einrichten')
  await dialog.getByText(/^Läuft, nächste Messung am /u).waitFor()
  await page.reload()

  // With a schedule the same window shows it and opens it for changes.
  await click('Messungen und Zeitplan')
  await accept('Zeitplan')
  await accept('Ändern')
  await chosen.waitFor()
  await accept('Weiter')
  await accept('Weiter')
  assert.equal(await rhythm.inputValue(), 'daily')
  await rhythm.selectOption('weekly')
  await accept('Änderungen speichern')
  await dialog.getByText(/^Läuft, nächste Messung am /u).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(model.calls.length, 1)
  // An answer that was cut off is none. The figures before it stay.
  model.state.finish = 'length'
  await measure.click()
  await click('Messungen und Zeitplan')
  await dialog.getByText('0 von 1', { exact: true }).waitFor()
  await dialog.locator('.kv-run').getByRole('button').first().click()
  await dialog.getByText('Der Anbieter hat keine verwertbare Antwort geliefert.').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await detail.locator('.kv-text').getByText(model.state.answer).waitFor()
  // Nothing was charged for it, so the question was asked three times.
  assert.equal(model.calls.length, 4)
  await switchLanguage(page, 'EN')
  await detail.getByRole('button', { name: /^Measure/u }).waitFor()
  await click('Measurements and schedule')
  await accept('Schedule')
  await accept('Change')
  await accept('Next')
  await accept('Next')
  assert.equal(await dialog.getByLabel('Frequency').inputValue(), 'weekly')
  await screens('ai-local-schedule-en')
  await page.keyboard.press('Escape')
  p.clean()
})
