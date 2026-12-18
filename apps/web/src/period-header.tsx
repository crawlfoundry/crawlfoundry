import type { ReactNode } from 'react'
import { PeriodPicker } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { periodKind, periodStep, periodSteps, type PeriodKind, type PeriodStep } from './period.ts'
import { rangeOptions } from './period-range.ts'

// Stored source reports are saved by calendar month. Their pages say so until the
// stored spans know 28 and 84 days.
const months = [
  undefined,
  { label: 'dbShort1m', title: 'dbLong1m' },
  { label: 'dbShort3m', title: 'dbLong3m' },
] as const

// The one period choice of a page head: six steps, the value stays in the address
// (?period=28). `kind` says whether the page reads fixed days or stored months.
export function SpanPicker({
  t,
  kind,
  value,
  change,
  label = 'prLabel',
}: {
  t: Translate
  kind: PeriodKind
  value: string
  change: (span: PeriodStep) => void
  label?: Label
}) {
  const options = rangeOptions(t).map((option, index) => {
    const month = kind === 'months' ? months[index] : undefined
    return {
      value: periodSteps[kind][index] ?? '7',
      label: month ? t(month.label) : option.label,
      title: month ? t(month.title) : option.title,
    }
  })
  return (
    <PeriodPicker<string>
      label={t(label)}
      value={value}
      options={options}
      shortFold
      change={(next) => {
        const span = options.find((option) => option.value === next)?.value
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
  const kind = periodKind(path, search)
  return (
    <SpanPicker
      t={t}
      kind={kind}
      value={periodStep(kind, search.zeit) ?? '30'}
      change={(zeit) => go(path, { ...search, zeit })}
    />
  )
}
