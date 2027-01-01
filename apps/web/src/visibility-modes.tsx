import { Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

type Mode = 'watched' | 'find'

// The questions of the website and new ones, one tab with two sides.
export function QuestionModes({ mode, count }: { mode: Mode; count: number }) {
  const { t, locale, site, openSite } = usePage()
  return (
    <Segments<Mode>
      label={t('kvTabQuestions')}
      value={mode}
      options={[
        { value: 'watched', label: t('kfWatchedMode', { count: count.toLocaleString(locale) }) },
        { value: 'find', label: t('kfFindMode') },
      ]}
      change={(value) => openSite(site, '/ki/prompts', value === 'find' ? { kfView: 'find' } : {})}
    />
  )
}
