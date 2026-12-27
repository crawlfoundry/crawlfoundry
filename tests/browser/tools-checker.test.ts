// The AI checker under Tools: a priced check of any domain, and below it the free reading of
// the answers a website has already stored.
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { countAnswers } from '@crawlfoundry/core'
import { Stored } from '@crawlfoundry/contracts/documents'
import { featureClient, ok } from '../features.ts'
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
  await lead.getByRole('button', { name: /^Prüfen/u }).click()
  await verifyLayout(page, 'checker price')
  await dialog.getByRole('button', { name: /^Für höchstens .+ prüfen$/u }).click()
  await page
    .getByRole('heading', { name: 'Wer liefert der KI die Antworten?', exact: true })
    .waitFor({ timeout: 90_000 })
  await visible('Keine Antwort nennt garten.example als Quelle')
  p.clean()
})
