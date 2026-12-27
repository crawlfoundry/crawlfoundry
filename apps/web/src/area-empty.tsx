import { Button, EmptyState, GhostGrid, GhostMap, GhostTable } from '@crawlfoundry/ui'
import type { LocalSurface } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'

// Nothing planned or measured yet: the map and its keywords as shape.
export function LocalEmpty({
  surface,
  add,
}: {
  surface: LocalSurface
  // Only for people who plan measurements.
  add: (() => void) | undefined
}) {
  const { t, site } = usePage()
  const lock = useLocked(!add)
  const maps = surface === 'maps'
  return (
    <EmptyState
      state={add ? 'start' : 'locked'}
      backdrop={
        <GhostGrid columns="1fr 1.3fr">
          <GhostMap label={t('lrMap')} />
          <GhostTable
            label={t('lrKeywords')}
            columns={[t('lrKeyword'), t('lrAverage'), t(maps ? 'lrFound' : 'lrFront')]}
            rows={8}
          />
        </GhostGrid>
      }
      title={t(maps ? 'lrStartMaps' : 'lrStartWeb')}
      note={t(maps ? 'lrStartMapsNote' : 'lrStartWebNote', { domain: site.domain })}
      ask={lock.ask}
      action={
        add && (
          <Button variant="primary" icon="plus" onClick={add}>
            {t(maps ? 'lrChooseBusiness' : 'lrNewPlace')}
          </Button>
        )
      }
    />
  )
}
