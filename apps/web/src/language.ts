import { useEffect, useMemo, useState } from 'react'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import type { Theme } from '@crawlfoundry/contracts/session'
import type { Supply } from './balance-wording.ts'
import type { Locale, Translate } from './messages.ts'
import { loadTexts } from './texts.ts'
import { translate } from './translator.ts'

// The shell loads the one language it shows. Whoever changes the language loads it first,
// so nothing ever renders without its text.
const ready = new Map<Locale, { own: Translate; linked: Translate; cloud: Translate }>()

export async function loadLanguage(locale: Locale) {
  if (ready.has(locale)) return
  const texts = await loadTexts(locale)
  // Two callers may wait for the same file. The first one stays, so no text changes hands.
  if (!ready.has(locale))
    ready.set(locale, {
      own: translate(texts, locale),
      linked: translate(texts, locale, true),
      cloud: translate(texts, locale, 'cloud'),
    })
}
// Another tab may have stored a choice this one never loaded.
export const available = (locale: Locale): Locale =>
  ready.has(locale) ? locale : ([...ready.keys()][0] ?? locale)
// The other language still beats an empty page. Whoever gets neither shows LanguageMissing.
export async function loadAnyLanguage(locale: Locale) {
  await loadLanguage(locale).catch(() => loadLanguage(locale === 'de' ? 'en' : 'de'))
  return available(locale)
}
export function language(locale: Locale, linked: Supply = false) {
  const t = ready.get(locale)
  if (!t) throw new Error('Language not loaded')
  return linked === 'cloud' ? t.cloud : linked ? t.linked : t.own
}

export function useAppearance(data?: Dashboard) {
  const supply: Supply = data?.directory?.linked ?? false
  const appearance = data?.appearance?.choice
  const suffix = data ? '.' + data.identity.subject : ''
  const scope = (data?.identity.session ?? 'login') + ':' + (data?.appearance?.version ?? 'local')
  const [preview, setPreview] = useState<{ scope: string; locale: Locale; theme: Theme }>()
  const defaults = useMemo(
    () => ({
      locale: available(chosenLocale(data)),
      theme: themeChoice(data),
    }),
    [data],
  )
  const { locale, theme } = preview?.scope === scope ? preview : defaults
  return { supply, appearance, suffix, scope, preview, setPreview, locale, theme }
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
// Until the session says which look and language the person chose, the last page decides, so only
// one language is loaded. first-look.mjs reads the same entry before the first picture.
export const themeChoice = (data?: Dashboard): Theme => {
  const choice = data
    ? (data.appearance?.choice?.theme ?? localStorage.getItem('cf.theme.' + data.identity.subject))
    : (localStorage.getItem('cf.look') ?? stored('cf.theme'))
  return choice === 'light' || choice === 'dark' ? choice : 'system'
}
export const shownTheme = (data?: Dashboard) => {
  const theme = themeChoice(data)
  if (theme !== 'system') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
// Of the two languages the one the browser asks for first. Everybody else reads English.
export const firstLocale = (wanted: readonly string[]): Locale =>
  wanted
    .map((entry) => entry.slice(0, 2).toLowerCase())
    .find((entry): entry is Locale => entry === 'de' || entry === 'en') ?? 'en'
export const chosenLocale = (data?: Dashboard): Locale => {
  const kept = data
    ? (data.appearance?.choice?.locale ?? stored('cf.lang', data))
    : (localStorage.getItem('cf.words') ?? stored('cf.lang'))
  return kept === 'de' || kept === 'en' ? kept : firstLocale(navigator.languages)
}
