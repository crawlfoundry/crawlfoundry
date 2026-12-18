import { PeriodPicker as HeadPeriod } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { periodWindow, type PeriodStep } from '@crawlfoundry/contracts/monitoring'
import { rangeOptions, type Range } from './period-range.ts'

type Span = NonNullable<Search['auditSpan']>
const spans: Record<Span, PeriodStep> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '6m': 180,
  '12m': 365,
  '16m': 480,
}
// The address keeps its values behind the six steps of every page head.
const steps = {
  '7d': '7d',
  '1m': '30d',
  '3m': '90d',
  '6m': '6m',
  '12m': '12m',
  '16m': '16m',
} as const satisfies Record<Range, Span>

// Earliest run time shown in trend charts. Figures and changes keep all runs.
export function useSince() {
  const { search } = usePage()
  return Date.parse(periodWindow(spans[search.auditSpan ?? '16m'], Date.now()).current.from)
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
