import { useEffect, useState } from 'react'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Locale, Translate } from './messages.ts'
import { loadTexts } from './texts.ts'
import { translate } from './translator.ts'

// The shell loads the one language it shows. Whoever changes the language loads it first,
// so nothing ever renders without its text. Each language has both wordings of a payment.
const ready = new Map<Locale, { own: Translate; linked: Translate }>()

export async function loadLanguage(locale: Locale) {
  if (ready.has(locale)) return
  const texts = await loadTexts(locale)
  // Two callers may wait for the same file. The first one stays, so no text changes hands.
  if (!ready.has(locale))
    ready.set(locale, { own: translate(texts, locale), linked: translate(texts, locale, true) })
}
// Another tab may have stored a choice this one never loaded.
export const available = (locale: Locale): Locale =>
  ready.has(locale) ? locale : ([...ready.keys()][0] ?? locale)
// The other language still beats an empty page. Whoever gets neither shows LanguageMissing.
export async function loadAnyLanguage(locale: Locale) {
  await loadLanguage(locale).catch(() => loadLanguage(locale === 'de' ? 'en' : 'de'))
  return available(locale)
}
export function language(locale: Locale, linked = false) {
  const t = ready.get(locale)
  if (!t) throw new Error('Language not loaded')
  return linked ? t.linked : t.own
}

// A second language beside the shown one, once it has arrived.
export function useLanguage(locale: Locale | undefined) {
  const [, arrived] = useState<Locale>()
  useEffect(() => {
    if (locale && !ready.has(locale))
      loadLanguage(locale)
        .then(() => arrived(locale))
        .catch(() => undefined)
  }, [locale])
  return locale && ready.get(locale)?.own
}

export const stored = (name: string, data?: Dashboard) =>
  (data && localStorage.getItem(name + '.' + data.identity.subject)) ?? localStorage.getItem(name)
// Until the session says which look the person chose, the last page decides. first-look.mjs
// reads the same entry before the first picture.
export const shownTheme = (data?: Dashboard) =>
  data
    ? (data.appearance?.choice?.theme ?? stored('cf.theme', data))
    : (localStorage.getItem('cf.look') ??
      stored('cf.theme') ??
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
// Of the two languages the one the browser asks for first. Everybody else reads English.
export const firstLocale = (wanted: readonly string[]): Locale =>
  wanted
    .map((entry) => entry.slice(0, 2).toLowerCase())
    .find((entry): entry is Locale => entry === 'de' || entry === 'en') ?? 'en'
export const chosenLocale = (data?: Dashboard): Locale => {
  const kept = data?.appearance?.choice?.locale ?? stored('cf.lang', data)
  return kept === 'de' || kept === 'en' ? kept : firstLocale(navigator.languages)
}
