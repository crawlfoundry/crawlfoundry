import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { countAnswers } from '@crawlfoundry/core'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('an existing observation distinguishes citations, additional sources and tracking across paths', async () => {
  await using p = await product()
  const { site, page, dialog, click, accept, screens, visible } = p
  // Places in the navigation are real links.
  const open = (name: string) =>
    page
      .getByRole('link', { name, exact: true })
      .or(page.getByRole('button', { name, exact: true }))
      .first()
      .click()
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await visible('Prüfungen sind hier noch nicht möglich')
  await screens('ai-explorer')
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Welcher Händler hat Rosen?')
  await dialog.getByLabel('Markenname').fill('Garten')
  await dialog.getByLabel('Für die Auswertung vormerken').check()
  const stored = page.waitForResponse((response) => response.url().endsWith('/documents/save'))
  await accept('Prompt speichern')
  const { id: prompt } = (await (await stored).json()) as { id?: string }
  await visible('Noch keine Antwort erfasst')
  // The saved prompt opens under its own readable number.
  assert.match(new URL(page.url()).pathname, /\/ai\/prompts\/\d+$/)
  const record = await featureClient(site, 'owner')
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
  await countAnswers(site.db, new AbortController().signal)
  await page.goto(page.url())
  await visible('Assistant A')
  await screens('ai-history')
  await open('KI-Sichtbarkeit')
  await visible('Assistant A')
  await visible('100 %')
  await screens('ai-tracking')
  await click('Fragen')
  await page.locator('.vt-cell').first().click()
  await dialog.getByText('Garten hat saisonale Rosen.').waitFor()
  await page.keyboard.press('Escape')
  await open('KI-Checker')
  await page.locator('.vc-report').getByText('Antworten mit Link · 1 von 1').waitFor()
  await click('Vergleich')
  await page.locator('.visibility-checker').getByLabel('Domain', { exact: true }).fill('shop.example')
  await click('Domain hinzufügen')
  await page.locator('.vc-pair .vc-score').getByText('0 von 1', { exact: true }).first().waitFor()
  await open('KI-Sichtbarkeit')
  await open('Alle Prompts')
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
  await open('KI-Sichtbarkeit')
  await visible('Noch keine Fragen im Tracking')
  await open('Übersicht')
  // The head of the tracking has the same words as the tab and stays until the next page is here.
  await page.getByRole('main').getByRole('heading', { name: 'Übersicht', exact: true }).waitFor()
  await page.getByRole('main').getByText('KI-Sichtbarkeit', { exact: true }).first().click()
  await visible('Wie sichtbar bist du in KI?')
  await open('Werkzeuge')
  await page.getByRole('main').getByRole('button', { name: 'Prompt Explorer', exact: true }).click()
  await visible('Prüfungen sind hier noch nicht möglich')
  // Without a supplier a question still goes to the tracking of a website.
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.b)
  await click('Prompt hinzufügen')
  await dialog.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Wer verkauft Gartenmöbel?')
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
  } finally {
    release()
  }
  await dialog.waitFor({ state: 'hidden' })
  // The prompt opens in its website, under a readable address.
  await page.waitForURL(/\/w\/radhaus-example\/ai\/prompts\/\d+$/)
  await visible('Wer verkauft Gartenmöbel?')
  assert.ok(!page.url().includes('verkauft'))
  p.clean()
})
