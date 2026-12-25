import { Button } from '@crawlfoundry/ui'
import type { Shell } from './context.ts'

export function Appearance({ t, dark, toggleLocale, toggleTheme, locale }: Shell) {
  return (
    <>
      <Button
        className="lang"
        variant="ghost"
        aria-label={t('language') + ' · ' + (locale === 'de' ? 'EN' : 'DE')}
        title={t('language')}
        onClick={toggleLocale}
      >
        {locale === 'de' ? 'EN' : 'DE'}
      </Button>
      <Button
        variant="ghost"
        icon={dark ? 'sun' : 'moon'}
        aria-label={t(dark ? 'light' : 'dark')}
        onClick={toggleTheme}
      />
    </>
  )
}
