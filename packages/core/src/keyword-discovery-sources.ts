import { createHash } from 'node:crypto'
import { z } from 'zod'
import { Phrase, Statistics } from '@crawlfoundry/contracts/keywords'
import type { DiscoveryLanguage, Rejections } from '@crawlfoundry/contracts/keyword-discovery'
import { type AutocompleteConfig, autocomplete } from './providers/autocomplete.ts'
import { providerHttp, result, type Transport } from './providers/provider-http.ts'
import { ProviderError } from './fault.ts'
import {
  clean,
  fold,
  questionOf,
  relatesToSeed,
  stem,
  tokens,
  type Expansion,
} from './keyword-discovery-text.ts'
import type { Found } from './keyword-discovery-text.ts'

// Free autocomplete lookups of keyword discovery. The cache key binds the
// source configuration, never a tenant.
export const cacheDays = 7

const count = z.int().nonnegative()
const bucket = z.object({ done: count, total: count, found: count, failed: count })
const collected = z.object({ autocomplete: bucket, questions: bucket })
export function collectedSources(previous: unknown, items: Expansion[]) {
  if (previous !== undefined) return collected.parse(previous)
  const empty = { done: 0, total: 0, found: 0, failed: 0 }
  const state = { autocomplete: { ...empty }, questions: { ...empty } }
  for (const item of items) state[item.group === 'questions' ? 'questions' : 'autocomplete'].total++
  return state
}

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
  rejected?: Rejections,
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
    return list.flatMap((value) => {
      const phrase = Phrase.safeParse(value).data
      if (phrase) return [phrase]
      const reason = value.trim().length > 180 ? 'length' : 'empty'
      if (rejected) rejected[reason] = (rejected[reason] ?? 0) + 1
      return []
    })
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

export function suggestionsFor(
  list: string[],
  item: Expansion,
  language: DiscoveryLanguage,
  rejected: Rejections,
) {
  const source = item.group === 'questions' ? 'questions' : 'autocomplete'
  return list.flatMap((phrase): Found[] => {
    const candidate = clean(phrase, language)
    const question = questionOf(phrase, language)
    const reason =
      'rejected' in candidate
        ? candidate.rejected
        : question
          ? null
          : source === 'questions'
            ? 'not_question'
            : relatesToSeed(phrase, item.seed, language)
              ? null
              : 'unrelated'
    if (reason) {
      rejected[reason] = (rejected[reason] ?? 0) + 1
      return []
    }
    return [{ phrase, provenance: { source, seed: item.seed, group: item.group, prompt: item.phrase } }]
  })
}

// A Search Console query belongs to a seed when every seed token occurs in it
// by stem or as a word prefix of at least five letters ("fotograf" in
// "fotografie", "fotografie" for "fotograf" but not "kaffee" for
// "kaffeemaschine"), or when it contains the seed written as one word
// ("autofotograf" in "beste orte fuer autofotografie"). Quality before
// quantity: a query that shares one word only ("auto filmen") stays out.
export function matchesQuery(query: string, seed: string, language: DiscoveryLanguage) {
  const needed = tokens(seed, language)
  if (!needed.length) return false
  const words = tokens(query, language)
  const stems = new Set(words.map(stem))
  const covered = needed.every(
    (t) =>
      stems.has(stem(t)) ||
      (t.length >= 5 &&
        words.some(
          (w) => w.startsWith(t) || (w.length >= 5 && t.startsWith(w) && t.length - w.length <= 3),
        )),
  )
  if (covered) return true
  const whole = needed.join('')
  return needed.length > 1 && whole.length >= 8 && fold(query).replaceAll(' ', '').includes(whole)
}

// The starting list and the provenance on a candidate show the same reading.
type SearchReading = {
  clicks: number
  impressions: number
  position: number | null
  page: string | null
}
export function searchFigures(row: SearchReading) {
  return {
    clicks: Math.max(0, Math.round(row.clicks)),
    impressions: Math.max(0, Math.round(row.impressions)),
    position:
      row.position !== null && row.position >= 1
        ? Math.min(1000, Math.round(row.position * 10) / 10)
        : null,
    page: row.page ? row.page.slice(0, 1100) : null,
  }
}

export function searchProvenance(row: SearchReading, seed: string): Found['provenance'] {
  const { clicks, impressions, position, page } = searchFigures(row)
  return {
    source: 'search_console',
    seed,
    clicks,
    impressions,
    ...(position !== null ? { position } : {}),
    ...(page ? { page } : {}),
  }
}

// Words of calls to action and site furniture. A title part with one of them
// is copy, not a search.
const copyWords = new Set(
  (
    'jetzt hier mehr kontakt anfragen anfrage buchen termin impressum datenschutz startseite home ' +
    'willkommen ueber uns blog news aktuelles galerie portfolio shop warenkorb login ' +
    'now here more contact book booking about us welcome gallery cart privacy imprint'
  ).split(' '),
)
// Page titles and headings are no keywords. A title only yields parts that
// read like a search: split at every separator and list sign, two to four
// words, letters and digits only, no calls to action. A part on more than a
// fifth of the pages (brand, slogan) stays out.
export function titlePhrases(titles: readonly string[]) {
  const parts = titles.map((title) => [
    ...new Set(
      title
        .split(/\s[|–—·•-]\s|[|–—:·•,;!?&()[\]"“”„/+]/u)
        .map((part) => part.replace(/\s+/gu, ' ').trim())
        .filter((part) => {
          const words = part.split(' ')
          return (
            words.length >= 2 &&
            words.length <= 4 &&
            words.every((w) => /^[\p{L}\p{N}][\p{L}\p{N}'.-]*$/u.test(w)) &&
            !words.some((w) => copyWords.has(fold(w)))
          )
        })
        .map((part) => part.toLowerCase()),
    ),
  ])
  const seen = new Map<string, number>()
  for (const list of parts)
    for (const part of list) seen.set(fold(part), (seen.get(fold(part)) ?? 0) + 1)
  const common = Math.max(2, Math.ceil(titles.length / 5))
  return [...new Set(parts.flat())].filter((part) => (seen.get(fold(part)) ?? 0) < common)
}

// Metrics of a saved reading, reused for free inside the freshness window.
export function readingMetrics(value: unknown) {
  const parsed = Statistics.safeParse(value)
  return parsed.success ? parsed.data : null
}
