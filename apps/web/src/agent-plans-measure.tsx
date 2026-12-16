import { useState } from 'react'
import type { SearchWorkPackage } from '@crawlfoundry/contracts/evidence'
import { Button, Dialog } from '@crawlfoundry/ui'
import { range } from './analytics-labels.ts'
import { usePage } from './context.ts'

export function ApproveMeasurement({
  task,
  busy,
  measure,
}: {
  task: SearchWorkPackage
  busy: boolean
  measure: () => void
}) {
  const { t, site, locale } = usePage()
  const [open, show] = useState(false)
  if (!site.canStart || task.before.state !== 'retained' || task.workspaceId !== site.workspaceId)
    return null
  const { snapshot } = task.before
  return (
    <>
      <Button
        variant={open ? 'plain' : 'primary'}
        icon="chart"
        disabled={busy}
        onClick={() => show(true)}
      >
        {t('acMeasure')}
      </Button>
      {open && (
        <Dialog title={t('acMeasure')} closeLabel={t('close')} close={() => show(false)}>
          <div className="stack">
            <div className="stack compact">
              <strong>
                <bdi>{site.organization}</bdi> · <bdi>{site.domain}</bdi>
              </strong>
              <bdi className="url-path">{snapshot.url}</bdi>
              {snapshot.query && <bdi className="url-path">{snapshot.query}</bdi>}
            </div>
            <dl className="confirmation">
              <dt>{t('before')}</dt>
              <dd>{range(t, locale, snapshot.period)}</dd>
              <dt>{t('acSearch')}</dt>
              <dd>{t(snapshot.criterion === 'clicks' ? 'msClicks' : 'msPosition')}</dd>
              <dt>{t('amount')}</dt>
              <dd>{t('cost')}</dd>
            </dl>
            <p>{t('apOneMeasurement')}</p>
            <div className="actions end">
              <Button onClick={() => show(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                icon="check"
                disabled={busy}
                onClick={() => {
                  show(false)
                  measure()
                }}
              >
                {t('apOnce')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
