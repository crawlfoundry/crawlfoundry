import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Select } from '@crawlfoundry/ui'
import { showsOverviewPeriod } from './period.ts'
import { usePage } from './context.ts'
import { periodOptions } from './dashboard-periods.tsx'

// The page owns its allowed ranges. The shell keeps the control in one place.
export function PeriodHeader({ children }: { children: ReactNode }) {
  const [slot, mount] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => mount(document.getElementById('period-header')), [])
  return slot && createPortal(children, slot)
}

export function SitePeriod() {
  const { path, search, site, go, t } = usePage()
  const overview = path === '/uebersicht'
  const google = site.indicators?.search?.history
  if (overview) {
    if (!showsOverviewPeriod({ search, site })) return null
  } else if (path === '/content') {
    if (
      !google &&
      !(search.url && site.modules?.includes('keywords') && site.latest?.source !== 'sample')
    )
      return null
  } else if (path === '/audit' && search.url) {
    if (!google && !site.indicators?.traffic?.history) return null
  } else if (path === '/berichte') {
    if (search.entry !== 'new' && search.entry !== 'messung') return null
  } else if (path === '/keywords') {
    if (!google && !site.modules?.includes('competition')) return null
  } else if (!['/domain', '/rankings', '/gebiet', '/keyword', '/backlinks', '/domains'].includes(path))
    return null
  return (
    <Select
      label={t(overview && search.tab ? 'gpWindow' : 'dbRange')}
      value={search.zeit ?? '30'}
      options={periodOptions(t)}
      change={(zeit) => go(path, { ...search, zeit })}
    />
  )
}
