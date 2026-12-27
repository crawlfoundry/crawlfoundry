import { OverviewArea } from '@crawlfoundry/contracts/modules'
import { Button, Dialog } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem, useCommand } from './evidence.tsx'
import type { Area } from './overview-data.ts'

// Rankings measure the saved keywords, so both areas share one module.
const moduleOf = (area: Area) => (area === 'rankings' ? 'keywords' : area)

// Which areas the overview may offer while they have no data, and which ones are hidden.
export function useOverviewAreas() {
  const { site } = usePage()
  const offered = OverviewArea.options.filter((area) => {
    const name = moduleOf(area)
    return name === 'audit' || site.modules?.includes(name)
  })
  return { offered, hidden: offered.filter((area) => site.overviewHidden?.includes(area)) }
}

// Hiding many areas at once names the consequence and the way back first.
export function HideAllDialog({
  hide,
  done,
  close,
}: {
  hide: Area[]
  done: () => void
  close: () => void
}) {
  const { t, client } = usePage()
  const { run, busy, error } = useCommand()
  const save = () =>
    run(
      () => client.arrangeOverview({ hide, show: [] }),
      () => {
        done()
        close()
      },
    )
  return (
    <Dialog title={t('ovHideAll')} close={() => !busy && close()} closeLabel={t('close')}>
      <div className="stack">
        <p>{t('ovHideAllHelp')}</p>
        {error !== undefined && <LoadProblem error={error} retry={save} />}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t('ovHideAll')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
