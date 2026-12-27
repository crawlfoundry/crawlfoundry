import { useEffect, useState } from 'react'
import { ActionMenu, Button, EmptyState, GhostList, Icon, Notice, Panel } from '@crawlfoundry/ui'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { GithubAccounts } from '@crawlfoundry/contracts/repository'
import { AgentProblem } from './agent-problem.tsx'
import { when } from './agents-labels.ts'
import { displayDate, useSessionPage } from './context.ts'
import { useCommand } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { ProviderLink } from './provider-link.tsx'
import { serviceLinks } from './provider-links.ts'
import {
  useAccountCommands,
  useGithubAccounts,
  useRepositoryCommands,
  useRepositoryOf,
  type Account,
  type Place,
} from './repository-api.ts'
import { PreviewKey, RemoveKey, type ConnectedSite } from './repository-key.tsx'
import { Add, Frame, NewLink, RepositoryDialog, SetUp, useOutage } from './repository-dialogs.tsx'
import { RepositoryFailed } from './repository-connect.tsx'

const problems = {
  ready: null,
  all: null,
  ending: ['gkEnding', 'gkRetry'],
  gone: ['gkGone', 'gkReconnect'],
  lost: ['gkLost', 'gkReconnect'],
} as const

function useName() {
  const { t } = useSessionPage()
  return ({ account, installationId }: Account) =>
    account ?? t('gkUnnamed', { id: String(installationId) })
}

// Names every website that loses its project before anything ends.
function Remove({ team, account, close }: { team: Organization; account: Account; close: () => void }) {
  const { t } = useSessionPage()
  const name = useName()
  const { remove } = useAccountCommands(team)
  const command = useCommand('github-remove')
  const { sites } = account
  return (
    <Frame
      title={t('gkRemoveTitle', { name: name(account) })}
      command={command}
      close={close}
      back={close}
      actions={
        <Button
          className="danger"
          icon={command.busy ? 'loading' : 'trash'}
          disabled={command.busy}
          onClick={() => command.run(() => remove(account), close)}
        >
          {t('gkRemove')}
        </Button>
      }
    >
      {sites.length ? (
        <>
          <p>
            <strong>{t('gkAffected', { n: sites.length })}</strong>
          </p>
          <ul className="gk-hit">
            {sites.map((site) => (
              <li key={site.workspaceId}>
                <strong>{site.domain}</strong>
                <span className="sub">
                  {t('gkAffectedProject', { repo: site.repo })}, {t('gkAffectedOpen', { n: site.open })}
                </span>
              </li>
            ))}
          </ul>
          <p>{t('gkRemoveText')}</p>
        </>
      ) : (
        <p>{t('gkRemoveFree')}</p>
      )}
      <p className="sub">{t('gkRemoveGithub')}</p>
      <div className="gp-links">
        <ProviderLink t={t} to={serviceLinks.github} page="grants" />
      </div>
    </Frame>
  )
}

// The website whose window was open on the way to GitHub. It opens again afterwards.
const origin = 'github-site'

// The project of one website. Its own state decides what the window offers. Without the
// service there is nothing to choose, so it shows what is stored and what helps.
function SiteProject({ place, team, close }: { place: Place; team: Organization; close: () => void }) {
  const { t } = useSessionPage()
  const query = useRepositoryOf(place)
  const { workspaceId } = place
  useEffect(() => {
    sessionStorage.setItem(origin, workspaceId)
    // Leaving for GitHub does not run this, closing the window does.
    return () => sessionStorage.removeItem(origin)
  }, [workspaceId])
  if (query.data)
    return (
      <RepositoryDialog
        view={query.data}
        place={place}
        team={team}
        from="settings"
        choosing={query.data.service === 'ready'}
        close={close}
      />
    )
  return (
    <Frame
      title={t('ghPickTitle', { domain: place.domain })}
      command={{ busy: false, error: query.error ?? undefined }}
      close={close}
    >
      {query.isPending && <Notice icon="loading" title={t('loading')} />}
    </Frame>
  )
}

type Open =
  | { kind: 'add' }
  | { kind: 'invite' }
  | { kind: 'setup' }
  | { kind: 'remove'; account: Account }
  | { kind: 'site'; place: Place }
  | { kind: 'link'; place: Place }
  | { kind: 'key' | 'unkey'; place: Place; site: ConnectedSite }

// One website with its project and, once it goes live, the key of its preview.
function SiteRow({
  place,
  row,
  waiting,
  ready,
  open,
}: {
  place: Place
  row: { account: Account; site: ConnectedSite } | undefined
  waiting: boolean
  ready: boolean
  open: (next: Open) => void
}) {
  const { t, locale } = useSessionPage()
  const name = useName()
  const { domain } = place
  const site = row?.site
  const { state, saved = false, checkedAt } = site?.preview ?? {}
  const shut = state === 'refused' ? 'gkKeyBad' : state === 'protected' ? 'gkGuarded' : null
  const change = () => open({ kind: 'site', place })
  const lost = ready && row?.account.state === 'lost'
  const step = !row ? 'ghCardConnect' : lost ? 'gkReconnect' : ready ? 'ghChange' : 'ghCardView'
  return (
    <li>
      <span className="cell-label">
        <strong>{domain}</strong>
        <span className="sub">
          {lost
            ? t('ghLost')
            : row
              ? t(row.site.access === 'merge' ? 'gkSiteMerge' : 'gkSitePull', {
                  repo: row.site.repo,
                  account: name(row.account),
                })
              : t(waiting ? 'gkWaiting' : 'gkSiteOff')}
        </span>
        {shut && (
          <span className="gh-info" data-tone="warn">
            {t(shut)}
          </span>
        )}
        {saved && !shut && (
          <span className="sub">
            {state === 'accepted' && checkedAt
              ? t('gkKeyOk', { time: when(t, locale, checkedAt) })
              : t('gkKeyWaits')}
          </span>
        )}
      </span>
      {shut && site && (
        <span className="gk-fix">
          <Button icon="shield" disabled={!ready} onClick={() => open({ kind: 'key', place, site })}>
            {t(saved ? 'gkKeyReplace' : 'gkKeyEnter')}
          </Button>
        </span>
      )}
      {site && (saved || shut) ? (
        <ActionMenu
          label={t('gkActions', { name: domain })}
          items={[
            { id: 'project', label: t('gkProjectChange'), icon: 'edit', act: change },
            ...(saved && ready
              ? [
                  {
                    id: 'replace',
                    label: t('gkKeyReplace'),
                    icon: 'shield' as const,
                    act: () => open({ kind: 'key', place, site }),
                  },
                  {
                    id: 'remove',
                    label: t('gkKeyRemove'),
                    icon: 'trash' as const,
                    danger: true,
                    act: () => open({ kind: 'unkey', place, site }),
                  },
                ]
              : []),
          ]}
        />
      ) : (
        (ready || row) && (
          <Button variant="link" aria-label={t(step) + ' · ' + domain} onClick={change}>
            {t(step)}
          </Button>
        )
      )}
    </li>
  )
}

function Accounts({
  team,
  view,
  places,
  result,
}: {
  team: Organization
  view: GithubAccounts
  places: [Place, ...Place[]]
  result: OrganizationPage['search']['github']
}) {
  const { t, locale } = useSessionPage()
  const name = useName()
  const placeOf = (id: string) => places.find((row) => row.workspaceId === id)
  const [open, show] = useState<Open | undefined>(() => {
    if (view.service !== 'ready') return undefined
    if (result === 'invite' && view.canManage) return { kind: 'invite' }
    const place = result === 'choose' && placeOf(sessionStorage.getItem(origin) ?? '')
    return place ? { kind: 'site', place } : undefined
  })
  const command = useCommand('github-accounts')
  const { remove, withdraw } = useAccountCommands(team)
  const [first] = places
  const { authorize } = useRepositoryCommands(first, 'settings')
  const close = () => show(undefined)
  const ready = view.service === 'ready'
  const outage = useOutage(view, false)
  const connected = new Map(
    view.accounts.flatMap((account) =>
      account.sites.map((site) => [site.workspaceId, { account, site }]),
    ),
  )
  const free = places.filter(({ workspaceId }) => !connected.has(workspaceId))
  const targets = (free.length ? free : places) as [Place, ...Place[]]
  const atGithub = () => command.run(() => authorize(true))
  const dialog =
    open?.kind === 'add' || open?.kind === 'invite' ? (
      <Add
        places={targets}
        from="settings"
        canInvite={view.canManage}
        inviteOnly={open.kind === 'invite'}
        close={close}
      />
    ) : open?.kind === 'setup' ? (
      <SetUp view={view} place={first} from="settings" close={close} />
    ) : open?.kind === 'remove' ? (
      <Remove team={team} account={open.account} close={close} />
    ) : open?.kind === 'site' ? (
      <SiteProject place={open.place} team={team} close={close} />
    ) : open?.kind === 'key' ? (
      <PreviewKey place={open.place} site={open.site} close={close} />
    ) : open?.kind === 'unkey' ? (
      <RemoveKey place={open.place} site={open.site} close={close} />
    ) : open ? (
      <NewLink place={open.place} close={close} />
    ) : null
  const notices = (
    <>
      <RepositoryFailed />
      {result === 'choose' && view.accounts.some((account) => !problems[account.state]) && (
        <Notice title={t('ghLinked')} />
      )}
      {result === 'taken' && (
        <Notice icon="warning" tone="amber" title={t('ghTaken')} description={t('ghTakenHint')} />
      )}
      <AgentProblem error={command.error} />
    </>
  )
  if (!view.accounts.length && !view.links.length) {
    const off = view.service === 'off'
    const [title, note] = off
      ? (['ghStill', view.canSetUp ? 'ghOffOwn' : 'ghWaitOff'] as const)
      : ready || view.canSetUp
        ? (['gkNone', 'gkNoneHint'] as const)
        : (['ghWaitTitle', 'ghWaitText'] as const)
    return (
      <>
        {notices}
        <EmptyState
          state="connect"
          backdrop={<GhostList label={t('gkAccounts')} rows={6} />}
          title={t(title)}
          note={t(note)}
          action={
            (ready || view.canSetUp) && (
              <Button
                variant="primary"
                {...(!off && { icon: 'plus' as const })}
                onClick={() => show(ready ? { kind: 'add' } : { kind: 'setup' })}
              >
                {t(off ? 'ghStillGo' : 'gkAdd')}
              </Button>
            )
          }
        />
        {dialog}
      </>
    )
  }
  return (
    <>
      {notices}
      {outage && (
        <Notice
          icon="warning"
          tone="amber"
          title={outage.title}
          description={outage.hint}
          action={
            outage.next && (
              <Button variant="primary" onClick={() => show({ kind: 'setup' })}>
                {outage.next}
              </Button>
            )
          }
        />
      )}
      <Panel
        title={t('gkAccounts')}
        tools={
          <Button icon="plus" disabled={!ready} onClick={() => show({ kind: 'add' })}>
            {t('gkAdd')}
          </Button>
        }
      >
        <ul className="gk-rows gk-accounts">
          {view.accounts.map((account) => {
            // During an outage the notice above names the only step that helps.
            const problem = ready || account.state === 'ending' ? problems[account.state] : null
            const retry = () => command.run(() => remove(account))
            return (
              <li key={account.installationId}>
                <span className="tile neutral">
                  <Icon name="link" />
                </span>
                <span className="cell-label">
                  <strong>{name(account)}</strong>
                  {problem ? (
                    <span className="gh-info" data-tone="warn">
                      {t(problem[0])}
                    </span>
                  ) : (
                    <span className="sub">
                      {account.sites.length
                        ? t('gkUsedBy', { sites: account.sites.map((site) => site.domain).join(', ') })
                        : t('gkUnused')}
                    </span>
                  )}
                </span>
                {ready && problem && (account.state !== 'ending' || view.canManage) && (
                  <span className="gk-fix">
                    <Button
                      icon={
                        command.busy ? 'loading' : account.state === 'ending' ? 'refresh' : 'external'
                      }
                      disabled={command.busy}
                      onClick={account.state === 'ending' ? retry : atGithub}
                    >
                      {t(problem[1])}
                    </Button>
                  </span>
                )}
                <ActionMenu
                  label={t('gkActions', { name: name(account) })}
                  items={[
                    ...(ready && !problems[account.state]
                      ? [
                          {
                            id: 'github',
                            label: t('gkProjects'),
                            icon: 'external' as const,
                            act: atGithub,
                          },
                        ]
                      : []),
                    ...(view.canManage && account.state !== 'ending'
                      ? [
                          {
                            id: 'remove',
                            label: t('gkRemove'),
                            icon: 'trash' as const,
                            danger: true,
                            act: () => show({ kind: 'remove', account }),
                          },
                        ]
                      : []),
                  ]}
                />
              </li>
            )
          })}
          {view.links.map(({ workspaceId, expiresAt }) => {
            const place = placeOf(workspaceId)
            if (!place) return null
            const { domain } = place
            return (
              <li key={workspaceId}>
                <span className="tile neutral">
                  <Icon name="clock" />
                </span>
                <span className="cell-label">
                  <strong>{t('gkWaiting')}</strong>
                  <span className="sub">
                    {t('gkWaitingHint', { domain, date: displayDate(expiresAt, locale) })}
                  </span>
                </span>
                <ActionMenu
                  label={t('gkActions', { name: domain })}
                  items={[
                    ...(ready
                      ? [
                          {
                            id: 'new',
                            label: t('gkNewLink'),
                            icon: 'link' as const,
                            act: () => show({ kind: 'link', place }),
                          },
                        ]
                      : []),
                    {
                      id: 'withdraw',
                      label: t('gkWithdraw'),
                      icon: 'trash',
                      danger: true,
                      act: () => command.run(() => withdraw(place)),
                    },
                  ]}
                />
              </li>
            )
          })}
        </ul>
      </Panel>
      <Panel title={t('gkSites')}>
        <ul className="gk-rows">
          {places.map((place) => (
            <SiteRow
              key={place.workspaceId}
              place={place}
              row={connected.get(place.workspaceId)}
              waiting={view.links.some((link) => link.workspaceId === place.workspaceId)}
              ready={ready}
              open={show}
            />
          ))}
        </ul>
      </Panel>
      {dialog}
    </>
  )
}

// All GitHub accounts of the organization and which website uses which project.
export function GithubSettings({ page }: { page: OrganizationPage }) {
  const { t, view, data, search } = page
  const team = view.organization
  const query = useGithubAccounts(team)
  // Changes to a website belong to its agents.
  const [first, ...rest] = data.sites
    .filter(
      (site) =>
        site.organizationId === team.organizationId && (site.modules?.includes('agents') ?? true),
    )
    .sort((a, b) => a.domain.localeCompare(b.domain))
  if (!first) return <Notice title={t('noSites')} />
  return (
    <ResultPanel query={query}>
      {(accounts) =>
        accounts ? (
          <Accounts team={team} view={accounts} places={[first, ...rest]} result={search.github} />
        ) : (
          <Notice title={t('notAvailable')} />
        )
      }
    </ResultPanel>
  )
}
