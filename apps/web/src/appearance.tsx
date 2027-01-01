import { useEffect, useRef, useState } from 'react'
import type { Appearance } from '@crawlfoundry/contracts/account'
import { Segments } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { useSessionPage, type Shell } from './context.ts'
import { loadLanguage } from './language.ts'
import type { Label, Locale } from './messages.ts'

export function Languages({
  t,
  locale,
  pick,
}: Pick<Shell, 't' | 'locale'> & { pick: (locale: Locale) => void }) {
  return (
    <Segments
      label={t('acLanguage')}
      value={locale}
      options={[
        { value: 'de', label: 'Deutsch' },
        { value: 'en', label: 'English' },
      ]}
      change={(next) => {
        if (next !== locale) pick(next)
      }}
    />
  )
}
// Without an account only the language is a choice. Light or dark follows the device.
export const EntryLanguage = ({ t, locale, setLocale }: Shell) => (
  <Languages t={t} locale={locale} pick={setLocale} />
)

// The page changes with the click, the account follows and brings the choice to every device.
export function useAppearance() {
  const { locale, theme, data, feed, setLocale, setTheme } = useSessionPage()
  const { session } = data.identity
  const [failed, setFailed] = useState<{ part: keyof Appearance; message: Label }>()
  const shown = useRef<Appearance>({ locale, theme })
  const wish = useRef<Appearance>(undefined)
  const saving = useRef(false)
  useEffect(() => {
    if (!saving.current) shown.current = { locale, theme }
  }, [locale, theme])
  async function store() {
    const before = data.appearance?.version ?? null
    let expected = before
    // Another device may have changed the choice meanwhile. The last click counts.
    let again = true
    while (wish.current) {
      const next = wish.current
      const result = await api.changeAccount(session, {
        action: 'appearance',
        appearance: next,
        expected,
      })
      if (!result.ok) {
        if (!again) throw new RequestError('conflict')
        again = false
        expected = (await api.account(session, AbortSignal.timeout(15_000))).appearance?.version ?? null
        continue
      }
      expected = result.account.appearance?.version ?? null
      // A quick answer must not overtake the texts of the new language.
      await loadLanguage(next.locale).catch(() => undefined)
      if (wish.current !== next) continue
      wish.current = undefined
      feed.applyAppearance(session, before, result.account.appearance)
    }
  }
  function choose(part: Partial<Appearance>) {
    const next = { ...shown.current, ...part }
    shown.current = next
    wish.current = next
    setFailed(undefined)
    if (part.locale) setLocale(part.locale)
    if (part.theme) setTheme(part.theme)
    if (saving.current) return
    saving.current = true
    store()
      .catch((error: unknown) => {
        wish.current = undefined
        // This page keeps the choice, the account does not know it.
        if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
        else setFailed({ part: part.locale ? 'locale' : 'theme', message: errorLabel(error) })
      })
      .finally(() => {
        saving.current = false
      })
  }
  return { choose, failed }
}
