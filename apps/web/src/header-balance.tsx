import './header-balance.css'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { HeaderBalance as Reply } from '@crawlfoundry/contracts/funds'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { Button, Icon } from '@crawlfoundry/ui'
import { useLiftedBalance } from './balance-lift.ts'
import { useSessionPage } from './context.ts'
import { balanceAmount, balanceLabel } from './header-balance-data.ts'
import { euro } from './order-money-data.ts'
import { orgApi } from './organization-api.ts'

// Whether this organization showed an amount before. Only then does a loading
// header keep room for one. The amount itself is never stored.
const roomKey = (org: Organization) => 'cf.balance.' + org.organizationId

export function HeaderBalance({ org, showName = false }: { org: Organization; showName?: boolean }) {
  const { data, generation, locale, t, go, href } = useSessionPage()
  // Hidden also means hidden from the tooltip, and nothing is asked for.
  const hidden = data.balanceHidden === true
  const query = useQuery({
    enabled: !hidden,
    queryKey: [
      'available',
      generation,
      org.organizationId,
      org.accessRevision,
      org.revision,
      data.sites
        .filter((site) => site.organizationId === org.organizationId)
        .map((site) => [site.workspaceId, site.revision]),
    ],
    queryFn: ({ signal }) => orgApi(data.identity.session, org).balance(signal),
    gcTime: 0,
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  })
  let balance: Reply['balance'] | undefined
  if (hidden) balance = { source: 'unknown', reason: 'none' }
  else if (query.isError) balance = { source: 'unknown', reason: 'unavailable' }
  else if (query.data?.organizationId === org.organizationId) balance = query.data.balance
  const settledAmount = balanceAmount(balance, locale)
  const lift = useLiftedBalance(
    org.organizationId,
    balance?.source === 'wallet' ? balance.availableCents : undefined,
  )
  const amount = lift ? euro(lift.cents, locale) : settledAmount
  const pending = !balance && sessionStorage.getItem(roomKey(org)) !== '0'
  const settled = balance && (amount ? '1' : '0')
  useEffect(() => {
    if (settled) sessionStorage.setItem(roomKey(org), settled)
  }, [org, settled])
  const label = org.name + ' · ' + balanceLabel(balance, t, locale)
  const setup = balance?.source === 'unknown' && balance.reason === 'setup' && data.directory?.operator
  const path = setup ? '/betreiber' : '/org/guthaben'
  const params = setup ? ({ s: 'providers', setup: 'dataforseo' } as const) : { org: org.organizationId }
  const title = setup ? label + ' · ' + t('esProviderSetUp') : label
  return (
    <Button
      className={lift?.rising ? 'header-funds counting' : 'header-funds'}
      variant="ghost"
      title={title}
      href={href(path, params)}
      onClick={() => go(path, params)}
    >
      <span className="sr">{title}</span>
      {showName && (
        <span className="truncate large" aria-hidden="true">
          {org.name}
        </span>
      )}
      <Icon name={setup ? 'plug' : 'wallet'} />
      {(amount ?? pending) && (
        <strong
          aria-hidden="true"
          data-pending={amount ? undefined : ''}
          data-room={lift && settledAmount}
        >
          {amount}
        </strong>
      )}
    </Button>
  )
}
