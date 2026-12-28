import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ProviderRequest } from '../packages/core/src/providers/provider-http.ts'

// Two AI providers that only exist in memory. No request leaves the computer.
export type Reply = (request: ProviderRequest) => Promise<string>
export const chatGpt: Reply = () =>
  Promise.resolve(
    JSON.stringify({
      id: 'resp_1',
      model: 'gpt-6-luna',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: 'GartenHaus baut Hochbeete.', annotations: [] }],
        },
      ],
      usage: { input_tokens: 5000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 } },
    }),
  )
export const gemini: Reply = () =>
  Promise.resolve(
    JSON.stringify({
      responseId: 'gem_1',
      modelVersion: 'gemini-2.5-flash-lite',
      candidates: [
        {
          finishReason: 'STOP',
          content: { parts: [{ text: 'GartenHaus ist bekannt.' }] },
          groundingMetadata: { webSearchQueries: ['hochbeete'], groundingChunks: [] },
        },
      ],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 400 },
    }),
  )

export function visibilityChat(model: string, count: number) {
  return Promise.resolve(
    JSON.stringify({
      id: 'gen-' + String(count),
      object: 'chat.completion',
      created: 1795430642,
      model,
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'GartenHaus baut Hochbeete.', annotations: [] },
        },
      ],
      usage: {
        prompt_tokens: 900,
        completion_tokens: 80,
        total_tokens: 980,
        cost: 0.0041,
        is_byok: false,
      },
    }),
  )
}

const Live = z.array(z.looseObject({ keyword: z.string(), tag: z.string() })).length(1)

export function visibilityOverview(body: unknown, paid: string[]) {
  const [data] = Live.parse(body)
  paid.push('google ' + data!.keyword)
  return Promise.resolve(
    JSON.stringify({
      status_code: 20000,
      cost: 0.004,
      tasks: [
        {
          id: randomUUID(),
          data,
          status_code: 20000,
          cost: 0.004,
          result: [
            {
              items: [
                {
                  type: 'ai_overview',
                  markdown: 'Beliebt ist **GartenHaus**.',
                  references: [{ url: 'https://garten.example/ratgeber' }],
                },
              ],
            },
          ],
        },
      ],
    }),
  )
}

export function simulatedSuppliers() {
  const calls: string[] = []
  const reply = { openai: chatGpt, gemini }
  const send = (provider: 'openai' | 'gemini') => (request: ProviderRequest) => {
    calls.push(provider)
    return reply[provider](request)
  }
  const config = {
    openai: { apiKey: 'simulated-key-for-test' },
    gemini: { apiKey: 'simulated-key-for-test', model: 'gemini-2.5-flash-lite' },
    transports: { openai: send('openai'), gemini: send('gemini') },
  }
  return { calls, reply, config }
}

// Keep the regular slot outside the last hour used by simulated runs. Database tests
// use Berlin time (UTC+1 or +2). The browser supplies its own local hour.
export const distantTime = (hour = new Date().getUTCHours() + 1) =>
  `${String((hour + 12) % 24).padStart(2, '0')}:00`
