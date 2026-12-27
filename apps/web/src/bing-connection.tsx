import { useLayoutEffect, useState } from 'react'
import { Button, Check, Dialog, Notice } from '@crawlfoundry/ui'
import type { BingConnection as Connection } from '@crawlfoundry/contracts/bing'
import { ProviderRow, ServiceMark } from './agents-connections.tsx'
import { displayDate, usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'

const failures = {
  quota: 'biQuota',
  mismatch: 'biMissing',
  setup: 'biRefused',
} as const
const failureText = (reason: string) =>
  reason in failures ? failures[reason as keyof typeof failures] : 'biUnavailable'
// Why no new values arrive. biAccess: only a new sign-in helps.
export function bingIssue(connection: Connection['connection']) {
  if (!connection) return null
  if (!connection.signedIn || connection.failure === 'access') return 'biAccess'
  return connection.failure && failureText(connection.failure)
}
// The search view this sign-in started from. Bing always comes back to the connections.
const origin = 'bing-sign-in'

// One row of the website connections. The figures stand next to Google in the search view.
export function BingConnection() {
  const { t, client, locale } = usePage()
  const query = useSiteQuery(
    ['bing'],
    (signal) => client.bing(signal),
    true,
    ({ connection }) => connection?.loading === true,
  )
  const [open, show] = useState<'connect' | 'disconnect'>()
  const { run, pending, problem } = useCommand()
  const { data } = query
  if (!data) return null
  const { configured, connection } = data
  const issue = bingIssue(connection)
  const expired = issue === 'biAccess'
  const refresh = () =>
    run(
      () => client.refreshBing(),
      () => undefined,
    )
  return (
    <ProviderRow
      mark={<ServiceMark icon="globe" />}
      name={t('biTitle')}
      by={issue ? t(issue) : connection ? connection.address : t(configured ? 'biHint' : 'biSetup')}
      state={t(connection && !expired ? 'gcLinked' : 'agNotConnected')}
      note={
        !issue && connection?.fetchedAt
          ? t('biFetched', { date: displayDate(connection.fetchedAt, locale) })
          : undefined
      }
      tone={connection && !expired ? 'good' : 'quiet'}
      action={
        <span className="actions">
          {connection && (
            <Button
              variant="ghost"
              className="icon-only"
              icon="offline"
              aria-label={t('scDrop')}
              title={t('scDrop')}
              onClick={() => show('disconnect')}
            />
          )}
          {configured &&
            (connection && !expired ? (
              <Button
                icon={pending || connection.loading ? 'loading' : 'refresh'}
                disabled={pending || connection.loading || !connection.usable}
                onClick={refresh}
              >
                {t(pending || connection.loading ? 'csLoading' : 'csLoad')}
              </Button>
            ) : (
              <Button
                aria-label={connection ? undefined : t('biConnect')}
                onClick={() => show('connect')}
              >
                {t(connection ? 'biAgain' : 'vbConnect')}
              </Button>
            ))}
          {problem}
          {open === 'connect' && <ConnectDialog data={data} close={() => show(undefined)} />}
          {open === 'disconnect' && <DisconnectDialog close={() => show(undefined)} />}
        </span>
      }
    />
  )
}

export function ConnectDialog({
  data,
  back = false,
  close,
}: {
  data: Connection
  // Return to the search view instead of the connections.
  back?: boolean
  close: () => void
}) {
  const { t, client, site } = usePage()
  const [shared, share] = useState(false)
  const { run, pending, problem } = useCommand()
  // A sign-in of the organization may already cover this website. Otherwise Bing asks for one.
  const connect = () =>
    run(
      async () => {
        const found = data.connection ? null : await client.connectBing()
        return found?.connection ? null : client.beginBing({ shared })
      },
      (start) => {
        if (!start) return close()
        if (back) sessionStorage.setItem(origin, site.workspaceId)
        else sessionStorage.removeItem(origin)
        window.location.assign(start.url)
      },
    )
  return (
    <Dialog title={t('biTitle')} closeLabel={t('close')} close={() => !pending && close()}>
      <div className="stack">
        <p>{t('biAbout', { domain: site.domain })}</p>
        {!data.connection && (
          <Check
            checked={shared}
            disabled={pending}
            change={share}
            label={t('gcShare', { name: site.organization })}
          />
        )}
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'link'}
            disabled={pending}
            onClick={connect}
          >
            {t('biSignIn')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function DisconnectDialog({ close }: { close: () => void }) {
  const { t, client, site } = usePage()
  const { run, pending, problem } = useCommand()
  return (
    <Dialog title={t('scDrop')} closeLabel={t('close')} close={() => !pending && close()}>
      <div className="stack">
        <p>{t('scDropHint', { domain: site.domain })}</p>
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            icon={pending ? 'loading' : 'trash'}
            disabled={pending}
            onClick={() => run(() => client.disconnectBing(), close)}
          >
            {t('scDrop')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// What came of the sign-in at Bing, above the connections or in the search view it began in.
export function BingReturn() {
  const { t, search, site, path, go } = usePage()
  const { workspaceId } = site
  const { bing } = search
  useLayoutEffect(() => {
    if (!bing || path === '/uebersicht' || sessionStorage.getItem(origin) !== workspaceId) return
    sessionStorage.removeItem(origin)
    go('/uebersicht', { site: workspaceId, tab: 'google', bing }, true)
  }, [bing, path, workspaceId, go])
  const outcomes = { cancelled: 'biCancelled', failed: 'biFailed', missing: 'biMissing' } as const
  if (!search.bing || search.bing === 'connected') return null
  return <Notice tone="amber" icon="warning" title={t(outcomes[search.bing])} />
}
