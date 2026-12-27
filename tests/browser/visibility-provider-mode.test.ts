import { modelProbe } from '../visibility-model.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Stored } from '@crawlfoundry/contracts/documents'
import { ProviderResult } from '@crawlfoundry/contracts/provider-settings'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { guided } from './guide.ts'
import { product } from './product.ts'

await test('operator web search policy survives editing the limit and invalidates a prior search approval', async () => {
  const model = 'gemini-2.5-flash-lite'
  const sent: ProviderRequest[] = []
  const providers: Record<string, unknown> = {
    externalSend: modelProbe,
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
  await using p = await product(providers)
  const { site, page } = p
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
  const path = 'documents/visibility-runs'
  const text = 'Welche Möbel passen auf den Balkon?'
  const prompt = Stored.parse(
    await ok(
      await owner.call('documents/save', {
        id: randomUUID(),
        version: null,
        title: 'Balkon',
        maximumCents: 0,
        body: {
          kind: 'prompt',
          text,
          brand: 'Garten',
          market: 'DE',
          language: 'de',
          tracked: true,
        },
      }),
    ),
  )
  const quote = async () => {
    const target = { action: 'run', prompt: prompt.id, version: prompt.version, provider: 'gemini' }
    const { quote: q } = VisibilityState.parse(
      await ok(await owner.call(path, { action: 'quote', target })),
    )
    const line = q?.lines[0]
    assert.ok(q?.affordable && line)
    const buy = {
      ...target,
      request: q.approval.request,
      approval: q.approval,
      profile: line.profile,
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
  const plain = await quote()
  assert.equal(plain.line.webSearch, false)
  assert.equal(plain.line.unitFeeUsd, null)
  assert.notEqual(plain.line.profile, original.line.profile)
  await expectProblem(await owner.call(path, original.buy), 409, 'conflict')
  assert.equal(sent.length, 0)
  const guide = guided(page, 'gemini')
  await page.goto(origin + '/admin/providers')
  await p.click('Ansehen: Google Gemini')
  await guide.press('Modelle: Ändern')
  await guide.window
    .getByText(/^\d+(,\d)? Cent$/)
    .first()
    .waitFor()
  await guide.window.getByLabel('Höchstens im Monat, in Euro').fill('6')
  await guide.press('Übernehmen')
  await guide.window.getByText(/höchstens 6\s€ im Monat/).waitFor()
  await page.keyboard.press('Escape')
  await page.goto(origin + '/#/ki/prompts?site=' + site.fixture.a + '&entry=' + prompt.id)
  // The price says how the assistant answers, before anything is bought.
  const detail = page.locator('.kv-detail')
  const measure = detail.getByRole('button', { name: /^Messen/u, disabled: false })
  await measure.hover()
  await page.getByRole('tooltip').getByText('Gemini · Ohne Websuche', { exact: true }).waitFor()
  assert.equal(sent.length, 0)
  await measure.click()
  await detail.locator('.kv-text').getByText('Gartenmöbel für Balkone.', { exact: true }).waitFor()
  assert.equal(sent.length, 1)
  assert.equal(Object.hasOwn(JSON.parse(sent[0]!.body ?? '{}') as object, 'tools'), false)
  assert.equal(await save(3, true), true)
  assert.equal((await quote()).line.webSearch, true)
  p.clean()
})
