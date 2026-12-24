import { IntlMessageFormat } from 'intl-messageformat'
import { balanceWording } from './balance-wording.ts'
import type { Label, Locale, Translate } from './messages.ts'

export type Texts = Record<Label, string>
// Text without ICU syntax needs no parser.
const plain = /^[^{}<>']*$/
const linkedWording: Partial<Record<Label, Label>> = balanceWording

// `linked`: this installation pays for SEO data from its balance at Crawl Foundry.
export function translate(texts: Texts, locale: Locale, linked = false): Translate {
  const cache = new Map<Label, IntlMessageFormat>()
  return (key, args) => {
    const text = texts[(linked && linkedWording[key]) || key]
    if (plain.test(text)) return text
    let message = cache.get(key)
    if (!message) {
      message = new IntlMessageFormat(text, locale)
      cache.set(key, message)
    }
    return String(message.format(args))
  }
}
