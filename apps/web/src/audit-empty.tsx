import type { ReactNode } from 'react'
import {
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostList,
  GhostRing,
  GhostTable,
} from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCrawlPrice, useLocked } from './empty-state-owner.tsx'

// Before the first audit every tab of the Site Audit shows the same state and
// start button before the shape of its own content.
export function AuditEmpty({ tab, action }: { tab: string; action: ReactNode }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart)
  // Offline sites start in the dialog with every source, which renders when needed.
  const price = useCrawlPrice(site.offline ? 'auto' : 'off')
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      height={420}
      backdrop={<AuditBackdrop tab={tab} />}
      title={t(site.canStart ? 'auEsStart' : 'auEsLocked')}
      ask={lock.ask}
      action={site.canStart ? action : undefined}
      fine={site.canStart ? price : undefined}
    />
  )
}

function AuditBackdrop({ tab }: { tab: string }) {
  const { t } = usePage()
  const finding = t('findings')
  const pages = t('auditPages')
  switch (tab) {
    case 'findings':
      return (
        <GhostGrid columns="1fr 3fr">
          <GhostList label={t('auGhostCategories')} rows={6} />
          <GhostTable
            label={finding}
            columns={[finding, t('auGhostCategory'), pages, t('auGhostImpact')]}
            rows={8}
          />
        </GhostGrid>
      )
    case 'urls':
      return (
        <GhostTable
          label={pages}
          columns={['URL', t('auGhostStatus'), t('auGhostDepth'), t('auGhostWords'), t('auGhostLoad')]}
          rows={10}
          marks
        />
      )
    case 'statistik':
      return (
        <>
          <GhostKpis labels={[pages, t('auGhostErrors'), t('auGhostWarnings'), t('auGhostNotices')]} />
          <GhostChart label={t('asTabStatistics')} kind="bars" />
        </>
      )
    case 'leistung':
      return (
        <>
          <GhostKpis labels={['LCP', 'INP', 'CLS', 'TTFB']} />
          <GhostChart label={t('auGhostVitals')} />
        </>
      )
    case 'daten':
      return (
        <GhostTable
          label={t('auStructured')}
          columns={[t('auGhostType'), pages, t('auGhostErrors'), t('auGhostWarnings')]}
          rows={8}
        />
      )
    case 'links':
      return (
        <>
          <GhostKpis labels={[t('auGhostInternal'), t('auGhostExternal'), t('auGhostBroken')]} />
          <GhostTable
            label={t('auLinks')}
            columns={['URL', t('auGhostTarget'), t('auGhostStatus')]}
            rows={6}
          />
        </>
      )
    case 'vergleich':
      return (
        <GhostGrid columns="1fr 1fr">
          <GhostChart label={t('asTabCompare')} kind="bars" />
          <GhostChart label={t('auGhostTrend')} />
        </GhostGrid>
      )
    case 'history':
      return (
        <GhostTable
          label={t('auCrawls')}
          columns={[t('auCrawls'), t('auGhostDate'), pages, t('asHealth')]}
          rows={8}
          marks
        />
      )
    default:
      return (
        <>
          <GhostKpis labels={[pages, t('auGhostErrors'), t('auGhostWarnings'), t('auGhostNotices')]} />
          <GhostGrid columns="1fr 2.4fr">
            <GhostRing label={t('asHealth')} />
            <GhostTable label={finding} columns={[finding, pages, t('auGhostImpact')]} rows={5} />
          </GhostGrid>
        </>
      )
  }
}
