import { useState } from 'react'
import type { RepositoryView } from '@crawlfoundry/contracts/repository'
import { Button, Icon, Notice, Panel } from '@crawlfoundry/ui'
import { usePage, useSessionPage } from './context.ts'
import { useRepository } from './repository-api.ts'
import { RepositoryDialog, useOutage } from './repository-dialogs.tsx'
import { SiteWait } from './site-parts.tsx'

// The organization of the open website, for its GitHub accounts.
function useTeam() {
  const { data, site } = usePage()
  return data.directory?.organizations.find((row) => row.organizationId === site.organizationId)
}

// Opens by itself after the return from GitHub, on every tab of the Action Center.
export function RepositoryReturn() {
  const { site, search, openSite } = usePage()
  const back = ['choose', 'ready', 'taken'].includes(search.github ?? '')
  const team = useTeam()
  const view = useRepository(back).data
  if (!back) return <RepositoryFailed />
  if (!view) return null
  return (
    <RepositoryDialog
      view={view}
      place={site}
      team={team}
      choosing
      taken={search.github === 'taken'}
      close={() => openSite(site, '/action', { action: 'agenten' })}
    />
  )
}

// The same window from a page that lists several websites.
export function RepositoryWindow({ close }: { close: () => void }) {
  const { site } = usePage()
  const team = useTeam()
  const query = useRepository()
  if (!query.data) return <SiteWait name="GitHub" icon="layers" query={query} close={close} />
  return <RepositoryDialog view={query.data} place={site} team={team} close={close} />
}

// One button for places that need the connection, such as an empty column of the
// plan. Nothing for people who may not connect and once a project is connected.
export function RepositoryConnect() {
  const { t, site } = usePage()
  const team = useTeam()
  const view = useRepository().data
  const [open, show] = useState(false)
  if (!view || (view.connection && !open)) return null
  return (
    <>
      <Button icon="plug" onClick={() => show(true)}>
        {t('ghConnect')}
      </Button>
      {open && <RepositoryDialog view={view} place={site} team={team} close={() => show(false)} />}
    </>
  )
}

// Website changes on the agents tab. Hidden from people who may not connect and
// on a server without this part.
export function RepositoryCard() {
  const view = useRepository().data
  return view ? <Card view={view} /> : null
}

function Card({ view }: { view: RepositoryView }) {
  const { t, site } = usePage()
  const team = useTeam()
  const [open, show] = useState(false)
  const { connection } = view
  const outage = useOutage(view, view.lost === true)
  return (
    <>
      <Panel
        title={t('ghCard')}
        tools={
          <Button variant="link" icon="right" onClick={() => show(true)}>
            {t(connection ? 'ghCardView' : 'ghCardConnect')}
          </Button>
        }
      >
        <div className="feature-pad stack compact">
          <div className="ac-card-main">
            <span className="tile neutral">
              <Icon name={connection ? 'link' : 'plug'} />
            </span>
            <span className="cell-label">
              <strong>{connection ? connection.repo : t('ghCardOff')}</strong>
              {connection && outage ? (
                <span className="gh-info" data-tone="warn">
                  {outage.title}
                </span>
              ) : (
                <span className="sub">
                  {connection ? t('gkUnnamed', { id: connection.owner }) : t('ghCardOffHint')}
                </span>
              )}
            </span>
          </div>
        </div>
      </Panel>
      {open && <RepositoryDialog view={view} place={site} team={team} close={() => show(false)} />}
    </>
  )
}

// The original page, or the dashboard when the session no longer has a destination.
export function RepositoryFailed() {
  const { t, search } = useSessionPage()
  if (search.github === 'ready') return <Notice title={t('ghAppReady')} />
  if (search.github === 'cancelled')
    return <Notice tone="amber" icon="warning" title={t('ghCancelled')} />
  if (search.github === 'empty') return <Notice tone="amber" icon="warning" title={t('ghNoAccess')} />
  if (search.github === 'requested')
    return <Notice title={t('ghRequested')} description={t('ghRequestedHint')} />
  if (search.github === 'saved') return <Notice title={t('ghSaved')} description={t('ghSavedHint')} />
  if (search.github !== 'failed') return null
  return <Notice tone="amber" icon="warning" title={t('ghFailed')} description={t('ghFailedHint')} />
}
