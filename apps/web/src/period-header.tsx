import type { ReactNode } from 'react'
import { PeriodPicker } from '@crawlfoundry/ui'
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
}: {
  t: Translate
  value: Search['zeit']
  change: (span: PeriodStep) => void
  label?: Label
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
  // Checked domains and business profiles show their newest figures, whatever the period is.
  if (path === '/domain' && search.doTab === 'checks') return null
  if (path === '/gebiet' && search.arSurface === 'profiles') return null
  if (path === '/content') {
    if (
      !google &&
      !(search.url && site.modules?.includes('keywords') && site.latest?.source !== 'sample')
    )
      return null
  } else if (path === '/audit') {
    if (!search.url || (!google && !site.indicators?.traffic?.history)) return null
  } else if (path === '/berichte') {
    if (search.entry !== 'new' && search.entry !== 'messung') return null
  } else if (!['/domain', '/gebiet', '/backlinks', '/domains'].includes(path)) return null
  return <SpanPicker t={t} value={search.zeit} change={(zeit) => go(path, { ...search, zeit })} />
}
