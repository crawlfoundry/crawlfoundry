import type { Payer } from '@crawlfoundry/contracts/order-money'
import type { Supply } from './balance-wording.ts'
import { organizationCatalog } from './organization-catalog.ts'
import { shellMessages } from './shell-messages.ts'
import { translate, type Texts } from './translator.ts'
import { websiteCatalog } from './website-catalog.ts'

export type Locale = 'de' | 'en'
export type Label =
  keyof typeof organizationCatalog | keyof typeof shellMessages | keyof typeof websiteCatalog
// The type is written out. Inferred for the whole catalog it is longer than TypeScript
// writes into a declaration, so a new dictionary belongs into one of the parts.
export const messages: Readonly<Record<Label, readonly [string, string]>> = {
  ...organizationCatalog,
  ...shellMessages,
  ...websiteCatalog,
}
export type Translate = (key: Label, args?: Record<string, string | number>, payer?: Payer) => string
const pick = (side: 0 | 1) =>
  Object.fromEntries(Object.entries(messages).map(([key, pair]) => [key, pair[side]])) as Texts
const loaded: Partial<Record<Locale, Texts>> = {}
export const texts = (locale: Locale) => (loaded[locale] ??= pick(locale === 'de' ? 0 : 1))
export const translator = (locale: Locale, linked: Supply = false) =>
  translate(texts(locale), locale, linked)
