import { Select } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'

type Span = NonNullable<Search['auditSpan']>
const day = 86_400_000
const spans: Record<Span, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 91,
  '6m': 183,
  '12m': 365,
  '16m': 487,
}

// Earliest run time shown in trend charts. Figures and changes keep all runs.
export function useSince() {
  const { search } = usePage()
  return Date.now() - spans[search.auditSpan ?? '16m'] * day
}

// Period of the trend charts, shown next to the run picker where charts run over time.
export function PeriodPicker() {
  const { t, search, site, openSite } = usePage()
  return (
    <Select
      label={t('auSpan')}
      value={search.auditSpan ?? '16m'}
      options={(Object.keys(spans) as Span[]).map((value) => ({ value, label: t(`auSpan_${value}`) }))}
      change={(value) =>
        openSite(site, '/audit', { ...search, auditSpan: value === '16m' ? undefined : (value as Span) })
      }
    />
  )
}
