import type { ReactNode } from 'react'
import { EmptyState, GhostChart, GhostGrid, GhostKpis, GhostTable } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'

// Before the first tracked keyword every tab of Rankings shows the same state
// before the shape of its own content.
// Without market data the same state names the provider set-up instead: the
// operator gets the modal, everyone else reads who can (useProviderBlock).
export function RankingsEmpty({
  tab,
  action,
  title,
  note,
  ask,
}: {
  tab: string
  action: ReactNode
  title?: string
  note?: string
  ask?: ReactNode
}) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart && title === undefined)
  const keyword = t('esColKeyword')
  const position = t('esColPosition')
  const backdrop =
    tab === 'keywords' ? (
      <GhostTable
        label={t('rkTabKeywords')}
        columns={[keyword, position, t('esColChange'), t('esColVolume'), t('esColUrl')]}
        rows={10}
      />
    ) : tab === 'pages' ? (
      <GhostTable
        label={t('rkTabPages')}
        columns={[t('esColUrl'), t('rkTabKeywords'), position]}
        rows={10}
      />
    ) : tab === 'rivals' ? (
      <GhostGrid columns="2fr 1fr">
        <GhostChart label={t('rkCompetitors')} />
        <GhostTable label={t('rkCompetitors')} columns={[t('esColDomain'), t('esColShared')]} rows={7} />
      </GhostGrid>
    ) : tab === 'serp' ? (
      <GhostTable
        label={t('rkTabSerp')}
        columns={[position, t('esColTitle'), t('esColUrl')]}
        rows={10}
      />
    ) : (
      <>
        <GhostKpis labels={[t('rkTabKeywords'), position, t('rkTop10')]} />
        <GhostGrid columns="2fr 1fr">
          <GhostChart label={t('esTrend')} />
          <GhostChart label={t('esDistribution')} kind="bars" />
        </GhostGrid>
      </>
    )
  return (
    <EmptyState
      state={title !== undefined ? (action ? 'connect' : 'locked') : site.canStart ? 'start' : 'locked'}
      height={440}
      backdrop={backdrop}
      title={title ?? t('rkEmptyTitle')}
      note={note}
      ask={ask ?? lock.ask}
      action={title !== undefined || site.canStart ? action : undefined}
    />
  )
}
