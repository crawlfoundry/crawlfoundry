import { BlockList, isIP } from 'node:net'
import { z } from 'zod'
import {
  DirectAutocomplete,
  normalize,
  Phrase,
  SuggestionQuery,
  Suggestions,
} from '@crawlfoundry/contracts/keywords'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { ProviderError } from '../sources.ts'
import { asJson, result, type Transport } from './provider-http.ts'

const { AllowedOrigin } = outboundPolicy({ BlockList, isIP })
const gateway = z.strictObject({
  address: z
    .string()
    .max(512)
    .refine((value) => {
      const url = URL.parse(value)
      if (!url || (value !== url.origin && value !== url.origin + url.pathname)) return false
      if (!/^\/(?:[\w.-]+\/)*[\w.-]*$/.test(url.pathname)) return false
      return url.protocol === 'http:'
        ? url.hostname === '127.0.0.1' && url.port !== '0'
        : url.protocol === 'https:' && AllowedOrigin.safeParse(url.origin).success
    }),
  token: z
    .string()
    .min(32)
    .max(4096)
    .regex(/^[!-~]+$/),
})
export const AutocompleteConfig = z.union([gateway, z.strictObject({ direct: DirectAutocomplete })])
export type AutocompleteConfig = z.infer<typeof AutocompleteConfig>
const gatewayResponse = z.object({
  ok: z.literal(true),
  upstreamSource: z.enum(['http', 'browserless', 'empty']),
  suggestions: Suggestions.shape.suggestions,
})
const webResponse = z.tuple([Phrase, Suggestions.shape.suggestions]).rest(z.unknown())

async function lookup(config: AutocompleteConfig, send: Transport, query: SuggestionQuery) {
  const { phrase, language, market, vertical } = query
  const country = market.toLowerCase()
  if ('direct' in config) {
    if (query.direct !== config.direct) throw new ProviderError('invalid')
    // The client parameter selects the JSON format. No browser session or credentials.
    const url = new URL('https://suggestqueries.google.com/complete/search')
    url.search = new URLSearchParams({
      client: 'firefox',
      q: phrase,
      hl: language,
      gl: country,
      oe: 'utf-8',
    }).toString()
    const [echo, suggestions] = await result(send, { url: url.href, method: 'GET' }, webResponse)
    if (normalize(echo) !== normalize(phrase) || suggestions.some((value) => value.includes('\ufffd')))
      throw new ProviderError('invalid')
    return suggestions
  }
  if (query.direct) throw new ProviderError('invalid')
  const request = asJson({ query: phrase, locale: language, country, vertical })
  const data = await result(
    send,
    {
      url: config.address.replace(/\/$/, '') + '/v1/suggest',
      method: 'POST',
      headers: { ...request.headers, authorization: 'Bearer ' + config.token },
      body: request.body,
    },
    gatewayResponse,
  )
  // A valid search with zero matches has a real source. "empty" means upstream failure.
  if (data.upstreamSource === 'empty') throw new ProviderError('unavailable')
  if (data.suggestions.some((value) => value.includes(config.token))) throw new ProviderError('invalid')
  return data.suggestions
}

// The operator chooses one source. A failed lookup must never forward the query elsewhere.
export function autocomplete(options: AutocompleteConfig, send: Transport) {
  const parsed = AutocompleteConfig.safeParse(options)
  if (!parsed.success) throw new ProviderError('setup')
  const config = parsed.data

  async function suggest(input: SuggestionQuery): Promise<Suggestions> {
    const query = SuggestionQuery.safeParse(input)
    if (!query.success) throw new ProviderError('invalid')
    try {
      const suggestions = await lookup(config, send, query.data)
      const unique = new Map<string, string>()
      for (const phrase of suggestions) {
        const key = normalize(phrase)
        if (!unique.has(key)) unique.set(key, phrase)
      }
      return { source: 'autocomplete', suggestions: [...unique.values()] }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      throw new ProviderError('unavailable')
    }
  }
  return { suggest }
}
