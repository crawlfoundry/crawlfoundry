import { createHash } from 'node:crypto'
import { z } from 'zod'
import { Phrase, Statistics } from '@crawlfoundry/contracts/keywords'
import type { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import { type AutocompleteConfig, autocomplete } from './providers/autocomplete.ts'
import { providerHttp, result, type Transport } from './providers/provider-http.ts'
import { ProviderError } from './fault.ts'
import { fold, matchesSeed, tokens } from './keyword-discovery-text.ts'
import type { Found } from './keyword-discovery-text.ts'

// Free autocomplete lookups of keyword discovery. The cache key binds the
// source configuration, never a tenant.
export const cacheDays = 7
export function cacheKey(config: AutocompleteConfig, phrase: string, language: string, market: string) {
  const source =
    'direct' in config ? config.direct : createHash('sha256').update(config.address).digest('hex')
  return createHash('sha256')
    .update(
      JSON.stringify([
        'crawl-foundry/discovery-autocomplete/v1',
        source,
        fold(phrase),
        language,
        market,
      ]),
    )
    .digest('hex')
}

const webResponse = z
  .tuple([z.string().max(512), z.array(z.string().max(512)).max(100)])
  .rest(z.unknown())
// One lookup. Direct web suggestions support every discovery language. A
// gateway receives German and English only, like the existing suggestions.
export async function lookupSuggestions(
  config: AutocompleteConfig,
  phrase: string,
  language: DiscoveryLanguage,
  market: string,
  send?: Transport,
) {
  const transport =
    send ??
    providerHttp(
      'address' in config && config.address.startsWith('http:')
        ? new URL(config.address).origin
        : undefined,
      8000,
    )
  if ('direct' in config) {
    const url = new URL('https://suggestqueries.google.com/complete/search')
    url.search = new URLSearchParams({
      client: 'firefox',
      q: phrase,
      hl: language,
      gl: market.toLowerCase(),
      oe: 'utf-8',
    }).toString()
    const [echo, list] = await result(transport, { url: url.href, method: 'GET' }, webResponse)
    if (fold(echo) !== fold(phrase) || list.some((value) => value.includes('�')))
      throw new ProviderError('invalid')
    return list.flatMap((value) => Phrase.safeParse(value).data ?? [])
  }
  if (language !== 'de' && language !== 'en') throw new ProviderError('setup')
  const reply = await autocomplete(config, transport).suggest({
    phrase,
    language,
    market: market as 'DE',
    vertical: 'web',
  })
  return reply.suggestions
}

// Local phrases that relate to the seeds: Search Console queries, saved
// keywords and page titles of the last site audit.
export function localMatches(
  seeds: readonly string[],
  language: DiscoveryLanguage,
  phrases: readonly string[],
  source: 'search_console' | 'saved' | 'audit',
): Found[] {
  const out: Found[] = []
  for (const phrase of phrases) {
    const seed = seeds.find((s) => matchesSeed(phrase, s, language))
    if (seed) out.push({ phrase, provenance: { source, seed } })
  }
  return out
}
// Title segments between separators, two to six words long.
export function titleSegments(titles: readonly string[]) {
  return titles.flatMap((title) =>
    title
      .split(/\s[|–—:·•]\s|\s-\s/u)
      .map((part) => part.trim())
      .filter((part) => {
        const n = part.split(/\s+/u).length
        return n >= 2 && n <= 6
      }),
  )
}
export function mainToken(seed: string, language: DiscoveryLanguage) {
  return [...tokens(seed, language)].sort((a, b) => b.length - a.length)[0] ?? fold(seed)
}

// Metrics of a saved reading, reused for free inside the freshness window.
export function readingMetrics(value: unknown) {
  const parsed = Statistics.safeParse(value)
  return parsed.success ? parsed.data : null
}
