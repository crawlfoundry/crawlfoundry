import { IntlMessageFormat } from 'intl-messageformat'
import { paymentLabel, type Supply } from './balance-wording.ts'
import type { Label, Locale, Translate } from './messages.ts'

export type Texts = Record<Label, string>
// Text without ICU syntax needs no parser.
const plain = /^[^{}<>']*$/

export function translate(texts: Texts, locale: Locale, linked: Supply = false): Translate {
  const cache = new Map<Label, IntlMessageFormat>()
  return (label, args, payer) => {
    const key = paymentLabel(label, linked, payer)
    const text = texts[key]
    if (plain.test(text)) return text
    let message = cache.get(key)
    if (!message) {
      message = new IntlMessageFormat(text, locale)
      cache.set(key, message)
    }
    return String(message.format(args))
  }
}
