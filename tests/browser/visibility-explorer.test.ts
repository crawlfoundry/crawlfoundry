import { priceReply } from '../dataforseo-rates.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { ProviderResponse, type LocalVisibility } from '@crawlfoundry/core/providers'
import { VisibilityAction } from '@crawlfoundry/contracts/visibility'
import type { VisibilityConfig } from '../../packages/core/src/providers/visibility.ts'
import { accessibility, verifyLayout } from './checks.ts'
import { product } from './product.ts'
import { saleClosed } from './sale-closed.ts'

const task = z.tuple([z.object({ tag: z.uuid() })])

function localProviders(visibility: VisibilityConfig): { visibility: LocalVisibility } {
  const providers: Record<string, unknown> = {}
  providers.visibility = visibility
  return providers as { visibility: LocalVisibility }
}

await test('Prompt Explorer previews itemized costs, enforces balance, uses simulated provider responses and saves to tracking', async () => {
  const calls: string[] = []
  const config: VisibilityConfig = {
    eurPerUsd: '1',
    openai: { apiKey: 'sk-browser-test-openai-key' },
    gemini: { apiKey: 'AIza-browser-test-gemini-key', model: 'gemini-2.5-flash-lite' },
    perplexity: {
      apiKey: 'pplx-browser-test-secret-key',
      model: 'perplexity/hydra-1-flash',
      webSearch: false,
    },
    anthropic: { apiKey: 'sk-ant-browser-test-secret-key', maxSearchUses: 1 },
    dataforseo: { login: 'dfs@example.com', password: 'dfs-browser-secret', eurPerUsd: '1' },
    transports: {
      openai: () => {
        calls.push('openai')
        return Promise.resolve(
          JSON.stringify({
            id: 'resp_b1',
            model: 'gpt-6-luna',
            status: 'completed',
            output: [
              {
                type: 'web_search_call',
                action: {
                  queries: ['beste gartenmoebel'],
                  sources: [{ url: 'https://ratgeber.example/oai' }],
                },
              },
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Für Terrassen eignet sich **Alpenrad** und **GartenWerk**.',
                    annotations: [
                      {
                        type: 'url_citation',
                        url_citation: { url: 'https://garten.example/terrasse?utm_source=oai' },
                      },
                    ],
                  },
                ],
              },
            ],
            usage: { input_tokens: 1500, output_tokens: 200 },
          }),
        )
      },
      gemini: () => {
        calls.push('gemini')
        return Promise.resolve(
          JSON.stringify({
            responseId: 'gem_b1',
            modelVersion: 'gemini-2.5-flash-lite',
            candidates: [
              {
                content: { parts: [{ text: '**GartenWerk** bietet kompakte Sets.' }] },
                groundingMetadata: {
                  webSearchQueries: ['kompakte balkonmoebel'],
                  groundingChunks: [{ web: { uri: 'https://garten.example/sets' } }],
                  groundingSupports: [{ groundingChunkIndices: [0] }],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 150 },
          }),
        )
      },
      perplexity: () => {
        calls.push('perplexity')
        return Promise.resolve(
          JSON.stringify({
            id: 'pplx_b1',
            model: 'perplexity/hydra-1-flash',
            status: 'completed',
            citations: ['https://garten.example/pplx'],
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: '**GartenWerk** schneidet gut ab [1].' }],
              },
            ],
            usage: {
              input_tokens: 500,
              output_tokens: 120,
              cost: { currency: 'USD', total_cost: 0.004 },
            },
          }),
        )
      },
      anthropic: () => {
        calls.push('anthropic')
        return Promise.resolve(
          JSON.stringify({
            id: 'msg_b1',
            model: 'claude-sonnet-5-5',
            content: [
              { type: 'server_tool_use', name: 'web_search', input: { query: 'gartenwerk moebel' } },
              {
                type: 'text',
                text: '**GartenWerk** bietet wetterfeste Möbel.',
                citations: [
                  { type: 'web_search_result_location', url: 'https://garten.example/claude' },
                ],
              },
            ],
            usage: {
              input_tokens: 3000,
              output_tokens: 250,
              server_tool_use: { web_search_requests: 1 },
            },
          }),
        )
      },
      google_ai_overview: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        calls.push('google_ai_overview')
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_b_aio',
                data: task.parse(JSON.parse(req.body!))[0],
                status_code: 20000,
                cost: 0.004,
                result: [
                  {
                    items: [
                      {
                        type: 'ai_overview',
                        markdown: '**GartenWerk** ist Testsieger.',
                        references: [{ url: 'https://garten.example/aio' }],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        )
      },
      google_ai_mode: (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        calls.push('google_ai_mode')
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_b_aim',
                data: task.parse(JSON.parse(req.body!))[0],
                status_code: 20000,
                cost: 0.004,
                result: [
                  {
                    items: [
                      {
                        type: 'ai_overview',
                        markdown: '**GartenWerk** hat viele Varianten.',
                        references: [{ url: 'https://garten.example/aim' }],
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        )
      },
    },
  }

  await using p = await product(localProviders(config))
  const { site, page, dialog, click } = p
  await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
  await page
    .getByRole('searchbox', { name: 'Frage eingeben' })
    .fill('Welche Möbel passen auf kleine Terrassen?')
  await page.getByLabel('Markenname').fill('GartenWerk')

  await click('Preis prüfen')
  await dialog.getByText('Verbindlicher Höchstbetrag', { exact: true }).waitFor()
  await dialog.getByText('Das verfügbare Guthaben reicht für diesen Höchstbetrag nicht aus.').waitFor()
  const confirmBtn = dialog.getByRole('button', { name: /Verbindlich abfragen · max\./u })
  assert.equal(await confirmBtn.isDisabled(), true)
  assert.equal(calls.length, 0)
  // Every provider keeps its name on the left and its price beside it, like the other lines.
  const lines = await dialog.locator('dl.details').evaluate((list) => {
    const box = (e: Element) => e.getBoundingClientRect()
    return [...list.querySelectorAll('dt')].map((name) => {
      const price = name.nextElementSibling!
      return {
        name: Math.round(box(name).left - box(list).left),
        price: Math.round(box(price).left - box(list).left),
        beside: box(price).top < box(name).bottom,
      }
    })
  })
  assert.ok(lines.length > 4)
  assert.ok(lines.every((line) => line.name === 0 && line.price > 0 && line.beside))
  assert.equal(new Set(lines.map((line) => line.price)).size, 1)
  await page.keyboard.press('Escape')

  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE billing.wallet SET balance=4000 WHERE organization_id=$1', [site.fixture.org])
  } finally {
    await pg.end()
  }

  // The order names exactly the chosen providers, at the prices beside them in the window.
  const choice = page.locator('button[aria-pressed]').filter({ hasText: 'max.' })
  const cents = (text: string) => Number(/(\d+),(\d\d)\s*€/u.exec(text)?.slice(1).join(''))
  const ordered = async (names: string[], order: () => Promise<void>) => {
    const chosen = await choice.and(page.locator('[aria-pressed="true"]')).allTextContents()
    const expected = chosen.map((text) => [text.split(' · ')[0], cents(text)])
    assert.deepEqual(expected.map(([name]) => name).sort(), names.toSorted())
    await click('Preis prüfen')
    await dialog.getByText(/40,00\s*€/).waitFor()
    assert.equal(await confirmBtn.isDisabled(), false)
    const shown = await dialog
      .locator('dl.details dt')
      .filter({ hasText: /^1 × / })
      .evaluateAll((all) => all.map((e) => [e.textContent, e.nextElementSibling?.textContent ?? '']))
    const priced = shown.map(([name, price]) => [name!.slice(4).split(' · ')[0], cents(price!)])
    assert.deepEqual(priced.toSorted(), expected.toSorted())
    const sum = priced.reduce((all, [, price]) => all + Number(price), 0)
    assert.ok(sum > 0)
    assert.equal(cents(await confirmBtn.innerText()), sum)
    const request = page.waitForRequest((r) => !!r.postData()?.includes('"explorer-run"'))
    await order()
    const sent = VisibilityAction.parse((await request).postDataJSON())
    assert.ok(sent.action === 'explorer-run' && sent.approval)
    assert.deepEqual(
      sent.providers,
      priced.map(([name]) => ids[name as keyof typeof ids]),
    )
    assert.equal(sent.maximumCents + sent.approval.externalMaximumCents, sum)
    return sent.providers
  }
  const ids = {
    ChatGPT: 'openai',
    Gemini: 'gemini',
    Perplexity: 'perplexity',
    Claude: 'anthropic',
    'Google AI Overview': 'google_ai_overview',
    'Google AI Mode': 'google_ai_mode',
  }
  await choice.filter({ hasText: 'Claude' }).click()
  await ordered(
    Object.keys(ids).filter((name) => name !== 'Claude'),
    () => saleClosed(p, 'explorer-run', /^Verbindlich abfragen/u),
  )
  assert.equal(calls.length, 0)
  await choice.filter({ hasText: 'Claude' }).click()
  const bought = await ordered(Object.keys(ids), () => confirmBtn.click())

  await page.getByRole('button', { name: 'Neue Frage' }).waitFor()
  assert.equal(await page.getByRole('searchbox', { name: 'Frage eingeben' }).count(), 0)
  await click('Frage ändern')
  assert.equal(
    await page.getByRole('searchbox', { name: 'Frage eingeben' }).inputValue(),
    'Welche Möbel passen auf kleine Terrassen?',
  )
  await click('Zurück')
  await page.getByRole('heading', { name: 'ChatGPT · gpt-6-luna', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Gemini · gemini-2.5-flash-lite', exact: true }).waitFor()
  await page
    .getByRole('heading', { name: 'Perplexity · perplexity/hydra-1-flash', exact: true })
    .waitFor()
  await page.getByRole('heading', { name: 'Claude · claude-sonnet-5-5', exact: true }).waitFor()
  await page
    .getByRole('heading', { name: 'Google AI Overview · google-ai-overview', exact: true })
    .waitFor()
  await page.getByRole('heading', { name: 'Google AI Mode · google-ai-mode', exact: true }).waitFor()
  assert.deepEqual(calls.toSorted(), bought.toSorted())
  await page.getByText('https://garten.example/terrasse').waitFor()
  await page.getByRole('button', { name: 'ChatGPT · garten.example · Zitiert' }).click()
  await page.getByText('https://ratgeber.example/oai').waitFor()
  await page.getByRole('button', { name: 'Suchanfragen', exact: true }).first().click()
  await page.getByText('beste gartenmoebel', { exact: true }).waitFor()
  const history = page.getByRole('searchbox', { name: 'Fragen suchen' })
  await history.fill('Balkon')
  await page.getByText('Keine passenden Fragen').first().waitFor()
  await history.fill('Terrassen')
  await page
    .locator('.vx-side')
    .getByRole('button', { name: /Welche Möbel/ })
    .click()
  assert.equal(calls.length, 6)

  await click('Ins Tracking übernehmen')
  const saved = page.getByRole('button', { name: 'Im Tracking gespeichert' })
  await saved.waitFor()
  await page.reload()
  await saved.waitFor()
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await verifyLayout(page, 'Explorer results ' + width)
    await accessibility(page)
  }
  await saved.click()
  // The explorer shows the same question and stays until the code of the next page is here.
  await page.waitForURL((url) => url.pathname.includes('/ai/prompts'))
  await page.getByText('Welche Möbel passen auf kleine Terrassen?').first().waitFor()
  assert.equal(calls.length, 6)
  p.clean()
})

await test('a provider rejection keeps the wallet intact and shows an actionable reason after reload', async () => {
  let calls = 0
  await using p = await product(
    localProviders({
      eurPerUsd: '1',
      openai: { apiKey: 'sk-browser-test-openai-key' },
      transports: {
        openai: () => {
          calls++
          return Promise.reject(new ProviderResponse(429, '{"error":{"message":"private-error-text"}}'))
        },
      },
    }),
  )
  const { site, page, dialog, click } = p
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE billing.wallet SET balance=100 WHERE organization_id=$1', [site.fixture.org])
    await page.goto(site.origin + '/#/ki/explorer?site=' + site.fixture.a)
    await page
      .getByRole('searchbox', { name: 'Frage eingeben' })
      .fill('Wie prüfe ich eine kanonische URL?')
    await page.getByLabel('Markenname').fill('GartenWerk')
    await click('Preis prüfen')
    await dialog.getByRole('button', { name: /Verbindlich abfragen · max\./u }).click()
    const label = page.getByText('Anbieterlimit erreicht · Kontingent prüfen', { exact: true })
    await label.waitFor()
    await page.reload()
    await label.waitFor()
    assert.equal(calls, 1)
    assert.equal(await page.getByText('private-error-text').count(), 0)
    assert.deepEqual(
      (
        await pg.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
          site.fixture.org,
        ])
      ).rows,
      [{ balance: 100, reserved: 0 }],
    )
  } finally {
    await pg.end()
  }
  p.clean()
})
