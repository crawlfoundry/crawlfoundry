import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import type { FedSchedules } from '@crawlfoundry/contracts/visibility-export'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { LeftOut, type LeftReason } from './left-out.tsx'
import { Paged } from './paged.tsx'
import { euro } from './order-money.tsx'

// Changes of the watched questions. A schedule whose limit covers no more names its room and the
// way to it, instead of a bare refusal. within: the change starts in a window of its own.
export function useWatchCommand(scope: string, within = false) {
  const { t, site, openSite } = usePage()
  const command = useCommand(scope)
  const { error, clear } = command
  const full = error instanceof RequestError ? error.watching : undefined
  if (full?.room === undefined) return { ...command, full: false }
  const content = (
    <>
      <Notice
        tone="amber"
        title={t('kfPlanFull', { name: full.schedule ?? t('kfPlan'), count: full.room })}
        description={t('kfPlanFullHint')}
      />
      <div className="actions end">
        {!within && <Button onClick={clear}>{t('close')}</Button>}
        <Button
          variant={within ? 'plain' : 'primary'}
          icon="sliders"
          onClick={() => openSite(site, '/ki/tracking', { ansicht: 'automation' })}
        >
          {t('kfToPlan')}
        </Button>
      </div>
    </>
  )
  const problem = within ? (
    content
  ) : (
    <Dialog title={t('kfWatchInAi')} close={clear} closeLabel={t('close')} settled>
      <div className="stack">{content}</div>
    </Dialog>
  )
  return { ...command, problem, full: true }
}

type Schedule = FedSchedules[number]
function useRunCosts() {
  const { t, locale } = usePage()
  return ({ perRunCents: { before, after } }: Schedule) =>
    t(after > before ? 'kfPlanCostsMore' : 'kfPlanCosts', {
      ...{ after: euro(after, locale), before: euro(before, locale) },
    })
}
// One schedule in a message: what it measures now and what a run costs at most.
export function usePlanLine() {
  const { t } = usePage()
  const costs = useRunCosts()
  return (schedule: Schedule) =>
    t('kfPlanNow', { name: schedule.name, count: schedule.questions }) + '. ' + costs(schedule)
}

export type Watched = {
  // Questions that are watched now.
  count: number
  // The places they take.
  watched: number
  limit: number
  schedules: FedSchedules
  left: LeftReason[]
}
// What watching more questions means: the places taken, the running schedules and what stayed.
export function WatchedWindow({
  count,
  watched,
  limit,
  schedules,
  left,
  close,
}: Watched & { close: () => void }) {
  const { t, locale, site } = usePage()
  const costs = useRunCosts()
  const payers = {
    supplier: t('ppOwnAccess'),
    wallet: t('ppBalanceOf', { name: site.organization }),
    connect: t('koConnectedPayer'),
  }
  return (
    <Dialog title={t('kfWatchInAi')} close={close} closeLabel={t('close')} settled>
      <div className="stack">
        <p>
          <strong>{t('kfWatched', { count })}</strong>{' '}
          <span className="sub">{t('kfRoom', { count: watched, limit })}</span>
        </p>
        <Paged items={schedules}>
          {(shown) => (
            <div className="stack compact">
              {shown.map((schedule) => (
                <Notice
                  key={schedule.name}
                  tone="blue"
                  icon="clock"
                  title={t('kfPlanNow', { name: schedule.name, count: schedule.questions })}
                  description={[
                    costs(schedule),
                    schedule.limitCents !== null &&
                      t('kfPlanLimit', { price: euro(schedule.limitCents, locale) }),
                    t('kfPlanPayer', { payer: payers[schedule.payer] }),
                  ]
                    .filter(Boolean)
                    .join(' ')}
                />
              ))}
            </div>
          )}
        </Paged>
        {left.length > 0 && <LeftOut groups={left} />}
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>
    </Dialog>
  )
}
