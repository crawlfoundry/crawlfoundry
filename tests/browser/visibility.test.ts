import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('an existing observation distinguishes citations, additional sources and tracking across paths', async () => {
  await using p = await product()
  const { site, page, dialog, click, accept, screens, visible } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await visible('Beispielfragen')
  await page.getByRole('searchbox', { name: 'Frage eingeben' }).fill('Welcher Händler hat Rosen?')
  await screens('ai-explorer')
  await click('Prompt hinzufügen')
  await dialog.getByLabel('Markenname').fill('Garten')
  await dialog.getByLabel('Für die Auswertung vormerken').check()
  await accept('Prompt speichern')
  await visible('Noch keine Antwort erfasst')
  const record = await featureClient(site, 'owner')
  const prompt = new URLSearchParams(page.url().split('?').at(-1)).get('entry')
  assert.ok(prompt)
  await ok(
    await record.call('documents/save', {
      id: randomUUID(),
      title: 'Observation',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'answer',
        model: 'Assistant A',
        prompt,
        observedAt: Date.now() - 4000,
        response: 'Garten hat saisonale Rosen.',
        citations: ['https://garten.example/rosen/'],
        sources: ['https://shop.example/'],
        followUps: ['Wie lange blühen sie?'],
      },
    }),
  )
  await page.reload()
  await visible('Assistant A')
  await screens('ai-history')
  await click('Tracking')
  await visible('Assistant A')
  await visible('100 %')
  await screens('ai-tracking')
  await click('Prompts')
  await visible('Welcher Händler hat Rosen?')
  await screens('ai-prompts')
  await click('Welcher Händler hat Rosen?')
  await click('Assistant A')
  await dialog.getByText('Garten hat saisonale Rosen.').waitFor()
  await dialog.getByText('Genannt', { exact: true }).waitFor()
  await dialog.getByText('Zitiert · garten.example', { exact: true }).waitFor()
  await dialog.getByLabel('Mit einer anderen Marke prüfen').fill('Baumgarten')
  await dialog.getByText('Nicht genannt', { exact: true }).waitFor()
  await screens('ai-evidence')
  await page.keyboard.press('Escape')
  await click('Aus Tracking nehmen')
  await visible('Ins Tracking aufnehmen')
  await click('Tracking')
  await visible('Noch keine Fragen im Tracking')
  await click('Übersicht')
  await click('KI-Sichtbarkeit')
  await visible('Welcher Händler hat Rosen?')
  await click('Werkzeuge')
  await page.getByRole('main').getByRole('button', { name: 'Prompt Explorer', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Frage eingeben' }).fill('Wer verkauft Gartenmöbel?')
  await click('Prompt hinzufügen')
  const destination = dialog.getByRole('combobox', { name: 'Zielwebsite auswählen' })
  assert.equal(await destination.inputValue(), '')
  await destination.selectOption(site.fixture.b)
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(site.origin + '/api/v1/**/documents/save', async (route) => {
    await hold
    await route.fallback()
  })
  const saving = page.waitForRequest('**/documents/save')
  await dialog.getByLabel('Markenname').fill('Holz')
  await accept('Prompt speichern')
  await saving
  try {
    await page.keyboard.press('Escape')
    assert.ok(await dialog.isVisible())
    assert.ok(await destination.isDisabled())
  } finally {
    release()
  }
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForURL((url) => url.hash.includes(site.fixture.b))
  await visible('Wer verkauft Gartenmöbel?')
  assert.ok(page.url().includes(site.fixture.b))
  assert.ok(!page.url().includes('verkauft'))
  p.clean()
})
