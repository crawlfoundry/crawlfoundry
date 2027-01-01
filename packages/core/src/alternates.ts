import type { TechnicalFacts } from '@crawlfoundry/contracts/evidence'
import {
  comparisonPath,
  exactPageLink,
  withinCrawl,
  type CrawlScope,
} from '@crawlfoundry/contracts/fetch'
import { alternateProofLimit } from '@crawlfoundry/contracts/page-relations'
import { hostKey } from '@crawlfoundry/contracts/site-hosts'
import { digest } from './digest.ts'
import type { PageSignals } from './page-relations.ts'

const names = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' })
const regions = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })
const scripts = new Intl.DisplayNames('en', { type: 'script', fallback: 'none' })

// HTML allows longer BCP 47 tags. Only the public language, script and region are kept.
export function language(value: string, alternate = false) {
  if (!value || value.length > 255) return null
  if (alternate && !/^[a-z]{2}(?:-[a-z]{4})?(?:-[a-z]{2})?$/i.test(value)) return null
  try {
    const { language, region, script } = new Intl.Locale(value)
    if (!language || !/^[a-z]{2,3}$/.test(language) || !names.of(language)) return null
    if (script && (!scripts.of(script) || script === 'Zzzz')) return null
    if (region && (!regions.of(region) || region === 'ZZ')) return null
    if (alternate && region && /^(?:EU|UN|EZ|UK|XK|XA|XB)$/.test(value.slice(-2).toUpperCase()))
      return null
    return [language, script, region].filter(Boolean).join('-')
  } catch {
    return null
  }
}

// No admission here. Only a key already present in the measured run can match.
export function alternatePair(code: string, href: string, origin: string, scope?: CrawlScope) {
  const lang = code.toLowerCase() === 'x-default' ? 'x-default' : language(code, true)
  if (!lang || href.length > 900 || !/^https?:\/\/[^/]/i.test(href) || /[\p{Cc}\\\s]/u.test(href)) return
  const url = URL.parse(href)
  if (!url || url.username || url.password) return
  const path = exactPageLink(href, url.origin, '/')
  if (path && path.length <= 600 && withinCrawl(scope, path)) {
    if (url.origin === origin) return { lang, target: path }
    if (url.protocol === 'https:' && !url.port)
      return { lang, target: alternateKey(hostKey(url.hostname, path)) }
  }
  url.hash = ''
  const compared = path ?? comparisonPath(url)
  return { lang, target: '!' + digest(compared ? url.origin + compared : url.href) }
}

// A foreign address never enters the journal. Only measured keys can restore it.
export function alternateKey(key: string) {
  return key.startsWith('//') ? '@' + digest(key) : key
}

export function addPair(signals: PageSignals, lang: string, target: string) {
  const list = signals.alternates
  if (!list) return
  const previous = list.get(target)
  if (previous?.has(lang)) return
  if (++signals.pairs > alternateProofLimit) {
    signals.alternates = null
    return
  }
  if (target.startsWith('!')) signals.outside = true
  if (previous) previous.add(lang)
  else list.set(target, new Set([lang]))
}

export function summarizeLanguages(t: TechnicalFacts, signals: PageSignals, path: string) {
  if (!signals.alternates) {
    t.incompleteAlternates = true
    return
  }
  const self = alternateKey(path)
  const codes = new Set<string>()
  const duplicates = new Set<string>()
  for (const [target, languages] of signals.alternates) {
    for (const code of languages) {
      if (codes.has(code)) duplicates.add(code)
      codes.add(code)
      if (code === 'x-default') t.defaultAlternate = true
      else if (target === self) t.selfAlternate = true
    }
  }
  t.alternates = codes.size - Number(t.defaultAlternate)
  if (duplicates.size) t.duplicateAlternates = duplicates.size
}
