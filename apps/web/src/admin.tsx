import './admin.css'
import { useEffect } from 'react'
import { Loading, Notice } from '@crawlfoundry/ui'
import { AdminConnect } from './admin-connect.tsx'
import { AdminDesk } from './admin-desk.tsx'
import { AdminFigures } from './admin-figures.tsx'
import { AdminOrganization } from './admin-organization.tsx'
import { AdminOrganizations } from './admin-organizations.tsx'
import { AdminRegistration } from './admin-registration.tsx'
import { AdminPayments } from './admin-payments.tsx'
import { AdminProviders, ConnectSuppliers } from './admin-providers.tsx'
import { AdminRuns } from './admin-runs.tsx'
import { AdminSales } from './admin-sales.tsx'
import { useAdmin } from './admin-state.ts'
import { AdminSystem } from './admin-system.tsx'
import { AdminUser } from './admin-user.tsx'
import { AdminUsers } from './admin-users.tsx'
import { useSessionPage } from './context.ts'
import { focusTitle } from './page-path.ts'
import { FactorGate, useFactor } from './factor-setup.tsx'
import { operatorEntry } from './operator-places.ts'
import { setupReturn } from './setup-return.ts'
import { SettingsFrame } from './site-settings-frame.tsx'

// Everything that concerns the whole installation, the first group of the settings. The
// server checks the operator again on every request, these pages only show what it returns.
export function AdminArea() {
  const { t, data } = useSessionPage()
  return data.directory?.operator ? <Area /> : <Notice title={t('notAvailable')} />
}

const sections = [
  'figures',
  'runs',
  'sales',
  'providers',
  'connect',
  'payments',
  'system',
  'users',
  'organizations',
  'registration',
] as const

function Area() {
  const { search } = useSessionPage()
  const section = sections.find((item) => item === search.s)
  // One person or one organization, on a page of its own.
  const entry = section === 'users' || section === 'organizations' ? search.entry : undefined
  useEffect(() => {
    focusTitle()
  }, [section, entry])
  return (
    <SettingsFrame point={{ path: '/betreiber', section: operatorEntry(section).section }}>
      <Content section={section} entry={entry} />
    </SettingsFrame>
  )
}

function Content({
  section,
  entry,
}: {
  section: (typeof sections)[number] | undefined
  entry: string | undefined
}) {
  const { t, search, go } = useSessionPage()
  const admin = useAdmin()
  // An own server without the second step answers with an error and stays open.
  const factor = useFactor()
  const gate = factor.data?.required && !factor.data.enabled
  // Whoever left for Crawl Foundry or GitHub during the first setup goes on there.
  const { github } = search
  useEffect(() => {
    const way = section === 'connect' ? section : section === 'providers' && github && 'github'
    const back = way && setupReturn.take(way)
    if (back) go('/einrichtung', { ...back, github }, true)
  }, [section, github, go])
  if (factor.isLoading || (admin.loading && !gate)) return <Loading label={t('loading')} />
  if (gate) return <FactorGate />
  switch (section) {
    case 'figures':
      return <AdminFigures admin={admin} />
    case 'runs':
      return <AdminRuns admin={admin} />
    case 'sales':
      return <AdminSales admin={admin} factor={factor.data?.enabled === true} />
    case 'providers':
      return <AdminProviders admin={admin} />
    case 'connect':
      return admin.providers?.cloudMarket ? (
        <ConnectSuppliers />
      ) : (
        <AdminConnect connect={admin.connect} />
      )
    case 'payments':
      return <AdminPayments />
    case 'system':
      return <AdminSystem admin={admin} />
    case 'users':
      return entry ? <AdminUser key={entry} id={entry} /> : <AdminUsers admin={admin} />
    case 'organizations':
      return entry ? <AdminOrganization key={entry} id={entry} /> : <AdminOrganizations />
    case 'registration':
      return <AdminRegistration />
    case undefined:
      return <AdminDesk admin={admin} />
  }
}
