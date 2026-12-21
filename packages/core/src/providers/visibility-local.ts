import { z } from 'zod'
import { Answer, type Prompt } from '@crawlfoundry/contracts/documents'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { type VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import { asJson, providerHttp } from './provider-http.ts'
import { ProviderError } from '../sources.ts'
import { buildProviderOffer } from './visibility-models.ts'

// No arbitrary endpoint, credentials, tool calls, redirects, retries or paid fallback.
export const LocalVisibility = z.strictObject({
  local: z.literal(true),
  maximumCents: z.literal(0),
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/),
  port: z.int().min(1024).max(65535),
})
export type LocalVisibility = z.infer<typeof LocalVisibility>

const annotation = z.object({
  type: z.literal('url_citation'),
  url_citation: z.object({
    url: PublicPage,
    start_index: z.int().nonnegative(),
    end_index: z.int().positive(),
  }),
})
const reply = z.object({
  model: Answer.shape.model,
  choices: z.tuple([
    z.object({
      finish_reason: z.literal('stop'),
      message: z.object({
        role: z.literal('assistant'),
        content: Answer.shape.response,
        refusal: z.null().optional(),
        tool_calls: z.array(z.never()).max(0).nullish(),
        function_call: z.null().optional(),
        annotations: z.array(annotation).max(50).optional(),
      }),
    }),
  ]),
  sources: Answer.shape.sources.optional(),
  usage: z.object({ completion_tokens: z.int().positive().max(512) }).optional(),
})

export function localVisibility(input: LocalVisibility) {
  const config = LocalVisibility.parse(input)
  const origin = 'http://127.0.0.1:' + config.port
  const offer: VisibilityOffer = buildProviderOffer({
    provider: 'local',
    model: config.model,
    outputTokens: 512,
    webSearch: false,
    profileInput: ['local-visibility/v1', config],
  })
  async function ask(prompt: Prompt, authorize: () => Promise<boolean>) {
    const send = providerHttp(origin, 30000, true, authorize)
    const raw = await send({
      url: origin + '/v1/chat/completions',
      ...asJson({
        model: offer.model,
        max_tokens: offer.outputTokens,
        stream: false,
        n: 1,
        messages: [
          { role: 'system', content: `Answer in ${prompt.language} for the ${prompt.market} market.` },
          { role: 'user', content: prompt.text },
        ],
      }),
    })
    try {
      if (Buffer.byteLength(raw) > 256 * 1024 || raw.includes('\uFFFD'))
        throw new Error('Unreadable model answer')
      const answer = reply.parse(JSON.parse(raw))
      const { content, annotations } = answer.choices[0].message
      if (answer.model !== offer.model) throw new Error('Unexpected model')
      // Only top-level retrieval evidence and structured citation annotations
      // count. A URL in the generated prose is just part of the untrusted text.
      const citations = (annotations ?? []).map(({ url_citation: c }) => {
        if (c.start_index >= c.end_index || c.end_index > content.length)
          throw new Error('Invalid citation range')
        return c.url
      })
      return { response: content, citations, sources: answer.sources ?? [] }
    } catch {
      throw new ProviderError('invalid')
    }
  }
  return { offer, ask }
}
