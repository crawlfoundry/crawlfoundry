import { PeriodPicker as HeadPeriod } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { rangeOptions, type Range } from './period-range.ts'

type Span = NonNullable<Search['auditSpan']>
const day = 86_400_000
const spans: Record<Span, number> = {
  '7d': 7,
  '30d': 28,
  '90d': 84,
  '6m': 183,
  '12m': 365,
  '16m': 487,
}
// The address keeps its values behind the six steps of every page head.
const steps = {
  '7d': '7d',
  '4w': '30d',
  '12w': '90d',
  '6m': '6m',
  '12m': '12m',
  '16m': '16m',
} as const satisfies Record<Range, Span>

// Earliest run time shown in trend charts. Figures and changes keep all runs.
export function useSince() {
  const { search } = usePage()
  return Date.now() - spans[search.auditSpan ?? '16m'] * day
}

// Period of the trend charts, in the head of the card whose trend it cuts. The page
// head stays the same on every tab.
export function PeriodPicker() {
  const { t, search, site, openSite } = usePage()
  const options = rangeOptions(t).map((option) => ({ ...option, value: steps[option.value] }))
  return (
    <HeadPeriod
      label={t('auSpan')}
      value={search.auditSpan ?? '16m'}
      options={options}
      shortFold
      change={(value) =>
        openSite(site, '/audit', { ...search, auditSpan: value === '16m' ? undefined : value })
      }
    />
  )
}
