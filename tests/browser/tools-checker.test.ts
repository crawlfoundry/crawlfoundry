// The AI checker under Tools: a priced check of any domain, and below it the free reading of
// the answers a website has already stored.
import assert from 'node:assert/strict'
import { CheckOffer, CheckPage } from '@crawlfoundry/contracts/domain-checks'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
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
  await page.route('**/api/v1/dashboard', async (route) => {
    const response = await route.fetch()
    const dashboard = Dashboard.parse(await response.json())
    for (const workspace of dashboard.sites)
      workspace.modules = workspace.modules?.filter((item) => item !== 'backlinks')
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
    json.body.stored = {
      type: 'storedAnswers',
      total: mixed ? 4 : 3,
      skipped: 2,
      rows: [
        ...(mixed
          ? [
              {
                engine: 'google',
                question: 'Tulpen?',
                answer: 'Ja.',
                sources: [{ url: 'https://garten.example/tulpen', domain: 'garten.example' }],
                months: [],
                volume: null,
              },
            ]
          : []),
        { engine: 'google', question: 'Rosen?', answer: 'Ja.', sources: [], months: [], volume: null },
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
  mixed = false
  await page.reload()
  await visible('Eine Antwort gefunden, sie nennt keine Quelle.')
  assert.equal(await notice.count(), 0)
  await page.locator('.dc-stand').filter({ hasText: '2 Antworten wurden nicht übernommen.' }).waitFor()
  p.clean()
})
