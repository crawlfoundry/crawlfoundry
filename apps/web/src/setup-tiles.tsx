import '@crawlfoundry/ui/setup-scenes.css'
import '@crawlfoundry/ui/setup-board.css'
import './setup-tiles.css'
import { Button, Panel } from '@crawlfoundry/ui'
import { SetupBoard } from '@crawlfoundry/ui/setup-board'
import { useSessionPage } from './context.ts'
import { useTiles } from './first-setup-tiles.ts'
import { modes } from './setup-modes.ts'
import { useSetupData, useSetupProgress } from './setup-state.ts'

// The tiles of the first setup stay in the overview of the operator. Each opens its one page.
export function SetupTiles() {
  const { t, go } = useSessionPage()
  const { query } = useSetupProgress()
  const progress = query.data
  const tiles = useTiles(useSetupData(progress?.mode))
  // An installation without the setup has nothing to show here.
  if (query.isError) return null
  const mode = modes.find(({ value }) => value === progress?.mode)
  return (
    <Panel
      title={
        <>
          {t('fsTitle')}
          <small>{t('fsCardText')}</small>
        </>
      }
      className="setup-tiles operator-blue"
      tools={
        <Button
          icon={mode?.icon ?? 'org'}
          title={t('fsModeChange')}
          onClick={() => go('/einrichtung', { s: 'mode', from: 'overview' })}
        >
          {t(mode?.title ?? 'fsMode')}
        </Button>
      }
    >
      <SetupBoard compact tiles={tiles} open={(id) => go('/einrichtung', { s: id, from: 'overview' })} />
    </Panel>
  )
}
