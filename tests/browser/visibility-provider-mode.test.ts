import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { product } from './product.ts'

await test('operator web search policy survives editing the limit and invalidates a prior search approval', async () => {
  const model = 'gemini-2.5-flash-lite'
  const sent: ProviderRequest[] = []
  const providers: Record<string, unknown> = {
    visibility: {
      transports: {
        gemini: (req: ProviderRequest) => {
          sent.push(req)
          return Promise.resolve(
            JSON.stringify({
              responseId: 'gem_text',
              modelVersion: model,
              candidates: [{ content: { parts: [{ text: 'Gartenmöbel für Balkone.' }] } }],
              usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 30 },
            }),
          )
        },
      },
    },
  }
  await using p = await product(providers, undefined, undefined, { open: false })
  const { site, page, dialog } = p
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  } finally {
    await pg.end()
  }
  const origin = site.origin
  const { identity } = Dashboard.parse(
    await (await page.request.get(origin + '/api/v1/dashboard')).json(),
  )
  const url = origin + '/api/v1/operator/providers'
  const save = async (version: number, webSearch?: boolean) => {
    const response = await page.request.post(url, {
      headers: { origin, 'X-Crawl-Session': identity.session, 'X-Crawl-Provider': 'gemini' },
      data: {
        kind: 'gemini',
        version,
        ...(!version && { secret: 'local-fake-model-credential' }),
        settings: { models: [model], webSearch, eurPerUsd: '1', monthlyLimitCents: 500 },
      },
    })
    const result = ProviderResult.parse(await response.json())
    assert.ok(result.ok)
    return result.settings.items[0]?.settings.webSearch
  }
  const owner = await featureClient(site, 'owner')
  const question = {
    text: 'Welche Möbel passen auf den Balkon?',
    brand: 'Garten',
    market: 'DE',
    language: 'de',
    providers: ['gemini'],
  }
  const path = 'documents/visibility-runs'
  const quote = async () => {
    const state = VisibilityState.parse(
      await ok(await owner.call(path, { action: 'explorer-quote', ...question })),
    )
    const q = state.explorationQuote
    const line = q?.lines[0]
    assert.ok(q?.affordable && line)
    const buy = {
      action: 'explorer-run',
      ...question,
      request: q.approval.request,
      approval: q.approval,
      profiles: [line.profile],
      maximumCents: q.totalMaximumCents,
      priceVersion: q.priceVersion,
      confirmed: true,
    }
    return { line, buy }
  }
  assert.equal(await save(0), undefined)
  const original = await quote()
  assert.equal(original.line.webSearch, true)
  assert.equal(await save(1, false), false)
  const text = await quote()
  assert.equal(text.line.webSearch, false)
  assert.equal(text.line.unitFeeUsd, null)
  assert.notEqual(text.line.profile, original.line.profile)
  await expectProblem(await owner.call(path, original.buy), 409, 'conflict')
  assert.equal(sent.length, 0)
  await page.goto(origin + '/admin/providers')
  await page
    .getByRole('row')
    .filter({ hasText: 'Google Gemini' })
    .getByRole('button', { name: 'Bearbeiten' })
    .click()
  await dialog.getByLabel('Monatslimit in Euro').fill('6')
  await p.accept('Speichern')
  await dialog.getByText('Gespeichert. Die Änderung gilt sofort.').waitFor()
  await page.keyboard.press('Escape')
  await page.goto(origin + '/#/ki/explorer?site=' + site.fixture.a)
  await page.getByRole('searchbox', { name: 'Frage eingeben' }).fill(question.text)
  await page.getByLabel('Markenname').fill(question.brand)
  await p.click('Preis prüfen')
  await dialog.getByText('Ohne Websuche', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: /Verbindlich abfragen · max\./u }).click()
  await page.getByText('Gartenmöbel für Balkone.', { exact: true }).first().waitFor()
  assert.equal(sent.length, 1)
  assert.equal(Object.hasOwn(JSON.parse(sent[0]!.body ?? '{}') as object, 'tools'), false)
  assert.equal(await save(3, true), true)
  assert.equal((await quote()).line.webSearch, true)
  p.clean()
})
