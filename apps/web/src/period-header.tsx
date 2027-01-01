import type { ReactNode } from 'react'
import { HeadRoom, PeriodPicker, type Compare } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { defaultStep, periodStep, periodSteps, type PeriodStep } from './period.ts'
import { rangeOptions } from './period-range.ts'

// The one period choice of a page head: the six steps of every page, the value stays
// in the address (?period=90).
export function SpanPicker({
  t,
  value,
  change,
  label = 'prLabel',
  compare,
}: {
  t: Translate
  value: Search['zeit']
  change: (span: PeriodStep) => void
  label?: Label
  // Only where the figures of the page know earlier ones.
  compare?: Compare
}) {
  const options = rangeOptions(t).map((option, index) => ({
    ...option,
    value: periodSteps[index] ?? defaultStep,
  }))
  return (
    <PeriodPicker<string>
      label={t(label)}
      value={periodStep(value) ?? defaultStep}
      options={options}
      shortFold
      compare={compare}
      change={(next) => {
        const span = periodSteps.find((step) => step === next)
        if (span) change(span)
      }}
    />
  )
}

// The pages whose figures follow the day span. Overview, rankings, dashboard and
// the Site Audit carry their own period in the same place of their head.
export function useSitePeriod(): ReactNode {
  const { path, search, site, go, t } = usePage()
  const google = site.indicators?.search?.history
  // Checked domains, business profiles and one local measurement are the same in every period.
  if (path === '/domain' && search.doTab === 'checks') return null
  if (path === '/gebiet' && (search.arSurface === 'profiles' || search.areaDoc)) return null
  // The deep analysis shows the day of its run.
  if (path === '/domains' && search.cpView === 'studies') return null
  if (path === '/content') {
    // Only the queries of one page follow a period. The other tabs keep its place free.
    if (!search.url || !google) return null
    return (
      <HeadRoom on={search.ansicht === 'leistung'}>
        <SpanPicker t={t} value={search.zeit} change={(zeit) => go(path, { ...search, zeit })} />
      </HeadRoom>
    )
  }
  if (path === '/audit') {
    if (!search.url || (!google && !site.indicators?.traffic?.history)) return null
  } else if (path === '/berichte') {
    if (search.entry !== 'new' && search.entry !== 'messung') return null
  } else if (!['/domain', '/gebiet', '/backlinks', '/domains'].includes(path)) return null
  return <SpanPicker t={t} value={search.zeit} change={(zeit) => go(path, { ...search, zeit })} />
}
