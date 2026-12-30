import './admin.css'
import { useEffect } from 'react'
import { Loading, Notice } from '@crawlfoundry/ui'
import { AdminConnect } from './admin-connect.tsx'
import { AdminOrganizations } from './admin-organizations.tsx'
import { AdminRegistration } from './admin-registration.tsx'
import { AdminOverview } from './admin-overview.tsx'
import { AdminPayments } from './admin-payments.tsx'
import { AdminProviders, ConnectSuppliers } from './admin-providers.tsx'
import { useAdmin } from './admin-state.ts'
import { AdminSystem } from './admin-system.tsx'
import { AdminUser } from './admin-user.tsx'
import { AdminUsers } from './admin-users.tsx'
import { useSessionPage } from './context.ts'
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
  const person = section === 'users' ? search.entry : undefined
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [section, person])
  return (
    <SettingsFrame point={{ path: '/betreiber', section: operatorEntry(section).section }}>
      <Content section={section} person={person} />
    </SettingsFrame>
  )
}

function Content({
  section,
  person,
}: {
  section: (typeof sections)[number] | undefined
  person: string | undefined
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
      return person ? <AdminUser key={person} id={person} /> : <AdminUsers admin={admin} />
    case 'organizations':
      return <AdminOrganizations />
    case 'registration':
      return <AdminRegistration />
    case undefined:
      return <AdminOverview admin={admin} />
  }
}
