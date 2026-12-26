import type { Reader } from '@crawlfoundry/contracts/settings'
import { deadline } from '@crawlfoundry/contracts/task-work'
import { Button } from '@crawlfoundry/ui'
import { visibleWork } from './action-data.ts'
import { RequestError } from './api.ts'
import { usePackages } from './use-packages.ts'
import { displayDate, jobCount, usePage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { SettingsSection } from './site-settings-form.tsx'

function PendingDecisions() {
  const { t, openSite, site } = usePage()
  const query = usePackages()
  const expiredThrough = useDeadlines(query.data?.map(deadline) ?? [])
  return (
    <ResultPanel query={query}>
      {(tasks) => {
        const open = visibleWork(tasks, expiredThrough).filter((task) => task.state === 'open')
        return (
          <div className="setting-item">
            <div>
              <strong>{t('ssPending')}</strong>
              <p className="sub">{t('ssPendingCount', { n: open.length })}</p>
            </div>
            <Button onClick={() => openSite(site, '/action', { action: 'plan' })}>{t('acTitle')}</Button>
          </div>
        )
      }}
    </ResultPanel>
  )
}

export function WebsiteNotifications() {
  const { t, site, go, openSite, locale } = usePage()
  const sources = [
    ['traffic', 'monitoring', 'besucher'],
    ['search', 'googleSearch', 'google'],
  ] as const
  return (
    <SettingsSection title={t('ssUpdates')} subtitle={t('ssDelivery')}>
      <PendingDecisions />
      <div className="setting-item">
        <div>
          <strong>{t('ssFailedRuns')}</strong>
          <p className="sub">
            {t('ssFailedCount', { n: jobCount(site, (state) => state === 'failed') })}
          </p>
        </div>
        <Button
          onClick={() =>
            go('/dashboard', {
              ansicht: 'jobs',
              org: site.organizationId,
              filter: site.workspaceId,
              status: 'failed',
            })
          }
        >
          {t('ssOpenJobs')}
        </Button>
      </div>
      {sources.map(([id, feature, tab]) => {
        const indicator = site.indicators?.[id]
        if (!indicator?.stale || !site.modules?.includes(feature)) return null
        return (
          <div className="setting-item" key={id}>
            <div>
              <strong>{t('ssSources')}</strong>
              <p className="sub">
                {indicator.fetchedAt === null
                  ? t('ssNoData', { source: t(feature) })
                  : t('ssOutdated', {
                      source: t(feature),
                      date: displayDate(indicator.fetchedAt, locale),
                    })}
              </p>
            </div>
            <Button onClick={() => openSite(site, '/uebersicht', { tab })}>{t(feature)}</Button>
          </div>
        )
      })}
    </SettingsSection>
  )
}

function ActiveKeys({ readers }: { readers: Reader[] }) {
  const { t, site, openSite } = usePage()
  const through = useDeadlines(readers.flatMap((key) => (key.expires === null ? [] : [key.expires])))
  const active = readers.filter((key) => key.expires === null || key.expires > through)
  return (
    <div className="setting-item">
      <div>
        <strong>{t('ssActiveKeys')}</strong>
        <p className="sub">
          {active.length
            ? ['mcp', 'api']
                .map(
                  (kind) => kind.toUpperCase() + ' ' + active.filter((key) => key.kind === kind).length,
                )
                .join(' · ')
            : t('noReaders')}
        </p>
      </div>
      <Button onClick={() => openSite(site, '/einstellungen', { s: 'access' })}>{t('ssManage')}</Button>
    </div>
  )
}

export function AgentPermissions({ owner }: { owner: boolean }) {
  const { t, site, client, go, href } = usePage()
  const agents = { org: site.organizationId, s: 'agents' as const }
  const query = useSiteQuery(
    ['readers'],
    async (signal) => {
      const result = await client.readers(signal)
      if (
        result.workspaceId !== site.workspaceId ||
        result.readers.some((key) => key.workspaceId !== site.workspaceId)
      )
        throw new RequestError('proxy')
      return result.readers
    },
    owner,
  )
  return (
    <>
      <SettingsSection
        title={t('ssApprovals')}
        subtitle={t(site.canStart ? 'ssApprovalHelp' : 'readOnly')}
      >
        <PendingDecisions />
      </SettingsSection>
      <SettingsSection title={t('ssPermissions')} subtitle={t('readerHelp')}>
        <p className="site-setting-note">{t('ssNoActions')}</p>
        {owner && (
          <ResultPanel query={query}>{(readers) => <ActiveKeys readers={readers} />}</ResultPanel>
        )}
        {owner && (
          <div className="setting-item">
            <div>
              <strong>{t('vaTitle')}</strong>
              <p className="sub">{t('vaElsewhere')}</p>
            </div>
            <Button
              href={href('/org/einstellungen', agents)}
              onClick={() => go('/org/einstellungen', agents)}
            >
              {t('ssManage')}
            </Button>
          </div>
        )}
      </SettingsSection>
    </>
  )
}
