import './admin.css'
import { useEffect } from 'react'
import { Loading, Notice } from '@crawlfoundry/ui'
import { AdminConnect } from './admin-connect.tsx'
import { AdminFrame } from './admin-frame.tsx'
import { AdminOrganizations } from './admin-organizations.tsx'
import { AdminRegistration } from './admin-registration.tsx'
import { AdminOverview } from './admin-overview.tsx'
import { AdminPayments } from './admin-payments.tsx'
import { AdminProviders } from './admin-providers.tsx'
import { useAdmin } from './admin-state.ts'
import { AdminSystem } from './admin-system.tsx'
import { AdminUser } from './admin-user.tsx'
import { AdminUsers } from './admin-users.tsx'
import { useSessionPage } from './context.ts'
import { FactorGate, useFactor } from './factor-setup.tsx'

// Everything that concerns the whole installation. The server checks the operator
// again on every request, this area only shows what it returns.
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
  const { t, search } = useSessionPage()
  const section = sections.find((item) => item === search.s)
  const person = section === 'users' ? search.entry : undefined
  const admin = useAdmin()
  // An own server without the second step answers with an error and stays open.
  const factor = useFactor()
  const gate = factor.data?.required && !factor.data.enabled
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [section, person])
  return (
    <AdminFrame section={section} count={admin.checks.problems.length}>
      {factor.isLoading || (admin.loading && !gate) ? (
        <Loading label={t('loading')} />
      ) : gate ? (
        <FactorGate />
      ) : section === 'providers' ? (
        <AdminProviders admin={admin} />
      ) : section === 'connect' ? (
        <AdminConnect connect={admin.connect} />
      ) : section === 'payments' ? (
        <AdminPayments />
      ) : section === 'system' ? (
        <AdminSystem admin={admin} />
      ) : section === 'users' && person ? (
        <AdminUser key={person} id={person} />
      ) : section === 'users' ? (
        <AdminUsers admin={admin} />
      ) : section === 'organizations' ? (
        <AdminOrganizations />
      ) : section === 'registration' ? (
        <AdminRegistration />
      ) : (
        <AdminOverview admin={admin} />
      )}
    </AdminFrame>
  )
}
