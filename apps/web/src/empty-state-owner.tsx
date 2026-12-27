import { useState } from 'react'
import type { Blocked } from '@crawlfoundry/contracts/cancellation'
import { Button } from '@crawlfoundry/ui'
import { AccessRequestDialog } from './access-request-dialog.tsx'
import { actionLevel, useAccessRequest, type AccessScope, type LockedAction } from './access-request.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ProviderSetUp } from './instance-providers.tsx'

// The locked empty state names who can unlock it and asks that person in
// place. The server names the responsible person, merges repeated requests and
// notifies them. Pass the result as `ask` of the EmptyState; it only renders,
// and only asks the server, while the state is locked.
export function useLocked(locked: boolean, action: LockedAction = 'start', scope?: AccessScope) {
  const { site } = usePage()
  return {
    ask: locked ? (
      <LockedAsk scope={scope ?? { workspaceId: site.workspaceId }} action={action} />
    ) : undefined,
  }
}

function LockedAsk({ scope, action }: { scope: AccessScope; action: LockedAction }) {
  const { t, site } = usePage()
  const minimum = actionLevel[action]
  const request = useAccessRequest(scope, minimum)
  const [open, setOpen] = useState(false)
  const name = request.contact?.name
  if (request.role === 'owner' || request.role === 'admin') {
    // An archived website is closed for everybody.
    if (!site.canStart) return <p className="es-note">{t('arcReadOnly')}</p>
    return request.role === 'admin' ? <p className="es-note">{t('esAskOwner')}</p> : null
  }
  return (
    <>
      <p className="es-note">{name ? t('esAskName', { name }) : t('esAskAdmin')}</p>
      {name && request.status !== 'unavailable' && (
        <Button icon="bell" disabled={request.status === 'loading'} onClick={() => setOpen(true)}>
          {t(request.status === 'pending' ? 'rqAsked' : 'rqAsk', { name })}
        </Button>
      )}
      {open && <AccessRequestDialog request={request} minimum={minimum} close={() => setOpen(false)} />}
    </>
  )
}

// The line under a crawl start: its price per 1,000 pages for the chosen
// rendering, or free. auto renders only pages that need it, so it names both.
// conflict without a reason on a crawl start: the crawl price version changed.
export const crawlPriceChanged = (e: unknown) =>
  e instanceof RequestError && e.code === 'conflict' && !e.reason

// Without a page limit the text is about the first audit.
export function useCrawlPrice(rendering: 'auto' | 'all' | 'off' = 'off', pageLimit = 0) {
  const { t, site, locale } = usePage()
  const plain = site.crawlCentsPer1000Pages
  if (plain == null) return t('esFree')
  if (site.freeAuditPages && pageLimit <= site.freeAuditPages)
    return t('osFreeAudit', { count: site.freeAuditPages.toLocaleString(locale) })
  const format = (cents: number) =>
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2,
    }).format(cents / 100)
  const rendered = site.renderedCentsPer1000Pages
  if (rendering === 'off' || rendered == null) return t('esCrawlPrice', { price: format(plain) })
  if (rendering === 'all') return t('esCrawlPrice', { price: format(rendered) })
  return t('esCrawlPriceAuto', { price: format(plain), rendered: format(rendered) })
}

// A fetch without a data provider. The operator sets it up here in a modal,
// everyone else sees who can. Without the right to buy, the locked state asks a
// manager as usual (useLocked).
export function useProviderBlock(blocked: Blocked | null | undefined, done: () => void) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  if (blocked?.reason !== 'provider') return undefined
  const name = blocked.contact?.name
  return {
    title: t('esProviderTitle'),
    action: blocked.canSetUp ? (
      <>
        <Button variant="primary" icon="plug" onClick={() => setOpen(true)}>
          {t('esProviderSetUp')}
        </Button>
        {open && (
          <ProviderSetUp
            kind="dataforseo"
            close={() => {
              setOpen(false)
              done()
            }}
          />
        )}
      </>
    ) : undefined,
    ask: blocked.canSetUp ? undefined : (
      <p className="es-note">{name ? t('esProviderContact', { name }) : t('esProviderOperator')}</p>
    ),
  }
}
