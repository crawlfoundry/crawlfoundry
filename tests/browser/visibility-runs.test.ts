import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { featureClient, ok } from '../features.ts'
import { visibilityModel } from '../visibility-model.ts'
import { product } from './product.ts'

await test('from the explorer through explicit local consent to a dated answer, source and paused plan', async () => {
  await using model = await visibilityModel()
  await using p = await product(model.providers)
  const { site, page, dialog, click, visible, accept, screens } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await page
    .getByRole('searchbox', { name: 'Frage eingeben' })
    .fill('Welches Werkzeug vergleicht Seiten?')
  await click('Prompt hinzufügen')
  await dialog.getByLabel('Markenname').fill('Foundry')
  await dialog.getByLabel('Für die Auswertung vormerken').check()
  await accept('Prompt speichern')
  await visible('Modell abfragen')
  assert.equal(model.calls.length, 0)
  const prompt = new URLSearchParams(page.url().split('?').at(-1)).get('entry')
  assert.ok(prompt)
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
  await page.reload()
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
  await click('Abfragen planen')
  await dialog.getByRole('combobox', { name: 'Intervall' }).selectOption('1')
  await dialog.getByRole('combobox', { name: 'Anzahl der Abfragen' }).selectOption('3')
  await dialog.getByText(/in einem Tag/u).waitFor()
  await screens('ai-local-consent')
  await accept('Zeitplan aktivieren · 0,00 €')
  await visible('Zeitplan pausieren')
  await page.reload()
  await visible('Zeitplan pausieren')
  assert.equal(model.calls.length, 1)
  await click('Zeitplan pausieren')
  await visible('Abfragen planen')
  model.state.finish = 'length'
  await click('Modell abfragen')
  await accept('Einmal abfragen · 0,00 €')
  await page.getByText(/Letzte Abfragen.*Keine verwertbare Antwort/u).waitFor()
  await visible('100 %')
  await click('Sprache wechseln · EN')
  await visible('Ask the model')
  await click('Schedule requests')
  await dialog.getByText('Germany · German · local-qa:1').waitFor()
  await dialog.getByRole('combobox', { name: 'Number of requests' }).selectOption('2')
  await dialog.getByRole('option', { name: '2 requests', exact: true }).waitFor({ state: 'attached' })
  await screens('ai-local-schedule-en')
  await page.keyboard.press('Escape')
  assert.equal(model.calls.length, 2)
  p.clean()
})
