import { useState } from 'react'
import { Button } from '@crawlfoundry/ui'
import { useDecision } from './admin-board-parts.tsx'
import type { Admin } from './admin-state.ts'
import { useSessionPage } from './context.ts'
import { MailSetUp } from './mail-guide.tsx'
import { useBoardActions, type useBoard } from './operator-board-api.ts'

// The report of the day before by email. The server names who gets it.
export function DailyMail({ admin, board }: { admin: Admin; board: ReturnType<typeof useBoard> }) {
  const { t } = useSessionPage()
  const { daily } = useBoardActions()
  const { busy, failure, decide } = useDecision(() => undefined)
  const [settingUp, setUp] = useState(false)
  const attention = board.data?.attention
  const { mail } = admin
  const known = attention && mail
  const on = !!known && mail.configured && attention.dailyMail
  const to = attention?.dailyTo ?? '–'
  const state = !known
    ? t(admin.loading ? 'loading' : 'obDailyUnread')
    : !mail.configured
      ? t('obDailyNoMail')
      : t(on ? 'obDailyOn' : 'obDailyOff', { to })
  const press = () => {
    if (!known) Promise.all([board.refetch(), admin.refresh()]).catch(() => undefined)
    else if (mail.configured) decide(() => daily(!on))
    else setUp(true)
  }
  return (
    <>
      <Button
        variant="ghost"
        icon={failure ? 'warning' : 'mail'}
        className="icon-only ob-daily"
        data-state={failure ? 'failed' : known && !mail.configured ? 'missing' : undefined}
        aria-label={t('obDaily')}
        aria-pressed={on}
        aria-busy={busy}
        // A tip that opens while the answer is on its way would keep the old state.
        title={busy ? undefined : failure ? t(failure) + ' ' + state : state}
        onClick={press}
      />
      {failure && (
        <span role="alert" className="sr">
          {t(failure)}
        </span>
      )}
      {settingUp && <MailSetUp close={() => setUp(false)} />}
    </>
  )
}
