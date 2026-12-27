import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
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
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Welcher Händler hat Rosen?')
  await dialog.getByLabel('Markenname').fill('Garten')
  await accept('Weiter')
  const stored = page.waitForResponse((response) => response.url().endsWith('/visibility-questions'))
  await accept('Speichern')
  const [prompt] = QuestionBatchResult.parse(await (await stored).json()).done
  const detail = page.locator('.kv-detail')
  await detail.getByText('Noch nicht gemessen').waitFor()
  // The saved question opens under its own readable number.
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
  // The answer stands beside the list. What it links to and what it only read stay apart.
  await detail.getByRole('button', { name: 'Assistant A', pressed: true }).waitFor()
  await detail.locator('.kv-text').getByText('Garten hat saisonale Rosen.').waitFor()
  assert.equal(await detail.locator('.kv-text mark.own').innerText(), 'Garten')
  await detail.getByText(/Manuell erfasst/u).waitFor()
  await screens('ai-question')
  await detail.getByRole('button', { name: 'Quellen 2', exact: true }).click()
  const links = (title: string) => detail.locator('.kv-links > div').filter({ hasText: title })
  await links('Verlinkt').getByText('garten.example').first().waitFor()
  await links('Nur gelesen').getByText('shop.example').first().waitFor()
  await detail.getByRole('button', { name: 'Suchen 1', exact: true }).click()
  await detail.getByText('Wie lange blühen sie?').waitFor()
  // Closing gives the list its whole width back.
  await detail.getByRole('button', { name: 'Einzelheiten schließen' }).click()
  await detail.waitFor({ state: 'detached' })
  await visible('1 von 1')
  await open('KI-Sichtbarkeit')
  const named = page.locator('.kv-named')
  await named.getByText('von einer Antwort', { exact: true }).waitFor()
  await page.locator('.kv-answers').getByText('Garten hat saisonale Rosen.').waitFor()
  await screens('ai-overview')
  // The tools read the saved answers of the website that was open last.
  await open('Werkzeuge')
  await page.getByRole('main').getByRole('button', { name: 'KI-Checker', exact: true }).click()
  await page.locator('.vc-report').getByText('Antworten mit Link · 1 von 1').waitFor()
  await page.getByLabel('Mit einer Domain vergleichen', { exact: true }).fill('shop.example')
  await click('Domain hinzufügen')
  await page.locator('.vc-pair .vc-score').getByText('0 von 1', { exact: true }).first().waitFor()
  await page.goto(site.origin + '/#/ki/prompts?site=' + site.fixture.a)
  await page.locator('.kv-list').getByRole('button', { name: 'Welcher Händler hat Rosen?' }).waitFor()
  await screens('ai-questions')
  await page.locator('.kv-list').getByRole('button', { name: 'Welcher Händler hat Rosen?' }).click()
  await detail.getByRole('button', { name: 'Pausieren', exact: true }).click()
  await visible('Frage pausiert.')
  await detail.getByRole('button', { name: 'Fortsetzen', exact: true }).waitFor()
  await open('KI-Sichtbarkeit')
  await visible('Nennen dich ChatGPT und Google?')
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
  await dialog.getByRole('textbox', { name: 'Deine Fragen' }).fill('Wer verkauft Gartenmöbel?')
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(site.origin + '/api/v1/**/visibility-questions', async (route) => {
    await hold
    await route.fallback()
  })
  const saving = page.waitForRequest('**/visibility-questions')
  await dialog.getByLabel('Markenname').fill('Holz')
  await accept('Weiter')
  await accept('Speichern')
  await saving
  try {
    await page.keyboard.press('Escape')
    assert.ok(await dialog.isVisible())
  } finally {
    release()
  }
  await dialog.waitFor({ state: 'hidden' })
  // The question opens in its website, under a readable address.
  await page.waitForURL(/\/w\/radhaus-example\/ai\/prompts\/\d+$/)
  await detail.getByRole('heading', { name: 'Wer verkauft Gartenmöbel?' }).waitFor()
  assert.ok(!page.url().includes('verkauft'))
  p.clean()
})
