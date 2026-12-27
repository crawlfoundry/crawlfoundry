import { Button, Icon } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { useFailureLabel } from './failure-reasons.ts'
import type { TargetLine } from './domain-view-model.ts'
import type { TargetAim, TargetLists } from './target-lists.ts'

// Why a list of a folder or page failed and, only when the server says so, that it was free.
export function useAimText() {
  const { t } = usePage()
  const failure = useFailureLabel()
  return ({ status, chargedCents }: TargetAim) =>
    [
      t(failure(status.reason ?? 'unknown')),
      // This reason already says that nothing was charged.
      chargedCents === 0 && status.reason !== 'declined' && t('esNothingCharged'),
    ]
      .filter(Boolean)
      .join(' · ')
}

// The state of a list beside its rows: running, failed, closed or to be fetched. The price
// comes with the offer in the dialog.
export function AimState({ aim, buy }: { aim: TargetAim; buy: (lines: TargetLine[]) => void }) {
  const { t } = usePage()
  const text = useAimText()
  const { status, withheld, line } = aim
  if (status.state === 'running')
    return (
      <span className="dv-state-text dv-renew" title={t('dvRunningInfo')}>
        <Icon name="loading" />
        {t('dvRunningShort')}
      </span>
    )
  const failed = status.state === 'failed'
  const title = failed ? text(aim) : withheld ? t('tgWithheld') : t('tgFetchHint')
  if (!line)
    return failed || withheld ? (
      <span className={'dv-state-text dv-renew' + (failed ? ' bad' : '')} title={title}>
        <Icon name={failed ? 'warning' : 'info'} />
        {t(failed ? 'dvFailed' : 'tgClosed')} <MarketLink issue={status} />
      </span>
    ) : null
  return (
    <>
      <Button
        variant="ghost"
        className={'dv-renew' + (failed ? ' bad' : '')}
        icon={failed ? 'warning' : status.state === 'stale' ? 'refresh' : 'download'}
        title={title}
        onClick={() => buy([line])}
      >
        {t(failed ? 'dvRetry' : 'dvFetch')}
      </Button>
      <MarketLink issue={status} />
    </>
  )
}

// The button in the head while a folder or page is chosen: it orders lists of that part only.
export function TargetFetch({ lists, buy }: { lists: TargetLists; buy: (lines: TargetLine[]) => void }) {
  const { t } = usePage()
  if (!lists.running && !lists.due.length) return null
  return (
    <Button
      variant="primary"
      icon={lists.running ? 'loading' : 'download'}
      disabled={lists.running}
      title={t(lists.running ? 'dvRunningInfo' : 'tgFetchHint')}
      onClick={() => buy(lists.due)}
    >
      {t(lists.running ? 'dvRunning' : 'dvFetch')}
    </Button>
  )
}
