import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import type { LocalVisibility } from '@crawlfoundry/core/providers'
import type { VisibilityConfig } from '../../packages/core/src/providers/visibility.ts'
import { product } from './product.ts'

function localProviders(visibility: VisibilityConfig): { visibility: LocalVisibility } {
  const providers: Record<string, unknown> = {}
  providers.visibility = visibility
  return providers as { visibility: LocalVisibility }
}

await test('Prompt Explorer previews itemized costs, enforces balance, runs real providers and saves to tracking', async () => {
  const calls: string[] = []
  const config: VisibilityConfig = {
    eurPerUsd: '1',
    openai: { apiKey: 'sk-browser-test-openai-key' },
    gemini: { apiKey: 'AIza-browser-test-gemini-key' },
    perplexity: { apiKey: 'pplx-browser-test-secret-key' },
    anthropic: { apiKey: 'sk-ant-browser-test-secret-key' },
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
            modelVersion: 'gemini-3.8-flash',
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
            model: 'perplexity/sonar',
            status: 'completed',
            output: [
              { type: 'search_results', results: [{ id: '1', url: 'https://garten.example/pplx' }] },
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
      google_ai_overview: () => {
        calls.push('google_ai_overview')
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_b_aio',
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
      google_ai_mode: () => {
        calls.push('google_ai_mode')
        return Promise.resolve(
          JSON.stringify({
            status_code: 20000,
            tasks: [
              {
                id: 'dfs_b_aim',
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
  await dialog.getByText('Verbindlicher Höchstbetrag').waitFor()
  await dialog.getByText('Das verfügbare Guthaben reicht für diesen Höchstbetrag nicht aus.').waitFor()
  const confirmBtn = dialog.getByRole('button', { name: /Verbindlich abfragen · max\./u })
  assert.equal(await confirmBtn.isDisabled(), true)
  assert.equal(calls.length, 0)
  await page.keyboard.press('Escape')

  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  try {
    await pg.query('UPDATE billing.wallet SET balance=500 WHERE organization_id=$1', [site.fixture.org])
  } finally {
    await pg.end()
  }

  await click('Preis prüfen')
  await dialog.getByText(/5,00\s*€/).waitFor()
  assert.equal(await confirmBtn.isDisabled(), false)
  await confirmBtn.click()

  await page.getByRole('heading', { name: 'Vergleich der Assistenten', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'ChatGPT · gpt-6-luna', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Gemini · gemini-3.8-flash', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Perplexity · perplexity/sonar', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Claude · claude-sonnet-5-5', exact: true }).waitFor()
  await page
    .getByRole('heading', { name: 'Google AI Overview · google-ai-overview', exact: true })
    .waitFor()
  await page.getByRole('heading', { name: 'Google AI Mode · google-ai-mode', exact: true }).waitFor()
  await page.getByText('https://garten.example/terrasse').waitFor()
  assert.equal(calls.length, 6)

  await click('Als Prompt ins Tracking speichern')
  await click('Im Tracking gespeichert')
  await page.getByText('Welche Möbel passen auf kleine Terrassen?').first().waitFor()
  assert.equal(calls.length, 6)
  p.clean()
})
