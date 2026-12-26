import type { ReactNode } from 'react'
import { Button, Icon } from '@crawlfoundry/ui'
import { impactDays } from '@crawlfoundry/contracts/agents'
import type { ChangedPage, ChangeReport } from '@crawlfoundry/contracts/change-reports'
import { usePage } from './context.ts'
import { shortDay } from './index-monitor-text.tsx'

export type StepActions = {
  // Paths Google is asked about at this moment.
  busy: readonly string[]
  // Whether a Search Console property is connected at all.
  connected: boolean
  report?: (() => void) | undefined
  check?: (() => void) | undefined
}
// done: a filled point. todo: somebody can act. now: it runs by itself. bad: it went wrong.
type State = 'done' | 'todo' | 'now' | 'bad' | 'wait'
function Step({ state, name, note }: { state: State; name: ReactNode; note?: ReactNode }) {
  return (
    <li data-state={state}>
      <i aria-hidden="true" />
      <span className="cw-step">{name}</span>
      <small>{note}</small>
    </li>
  )
}

// The way of one change: live, reported, at Google, measured. Every step keeps its place and size,
// whether it shows a date, a reason or a button.
export function ChangeSteps({ change, act }: { change: ChangeReport; act: StepActions }) {
  const { t, locale } = usePage()
  const day = (at: number) => shortDay(at, locale)
  const { report, google, counts, impact, pages } = change
  const part = (count: number) =>
    counts.pages > 1 && count < counts.pages ? t('cwPart', { count, of: counts.pages }) : undefined

  function reportStep() {
    if (report === 'reported')
      return (
        <Step
          state="done"
          name={t('cwReported')}
          note={change.reportedAt ? day(change.reportedAt) : undefined}
        />
      )
    if (report === 'late') return <Step state="wait" name={t('cwLate')} note={t('cwLateNote')} />
    const failed = report === 'failed'
    return (
      <Step
        state={failed ? 'bad' : 'todo'}
        name={
          act.report ? (
            <Button onClick={act.report}>{t(failed ? 'cwReportAgain' : 'cwReport')}</Button>
          ) : (
            t('cwOpen')
          )
        }
        note={failed ? t('cwFailed') : counts.open < counts.pages ? part(counts.open) : undefined}
      />
    )
  }
  function googleStep() {
    const checkedAt = Math.max(0, ...pages.map((page) => page.google?.checkedAt ?? 0))
    const checked = checkedAt ? t('cwCheckedOn', { date: day(checkedAt) }) : undefined
    if (pages.some(({ path }) => act.busy.includes(path)))
      return (
        <Step
          state="now"
          name={
            <span role="status">
              <Icon name="loading" /> {t('cwChecking')}
            </span>
          }
          note={checked}
        />
      )
    if (google === 'indexed')
      return (
        <Step
          state="done"
          name={t('cwIndexed')}
          note={change.arrivedAt ? day(change.arrivedAt) : undefined}
        />
      )
    if (google === 'unchecked')
      return act.check ? (
        <Step
          state="todo"
          name={
            <Button title={t('cwCheckLong')} onClick={act.check}>
              {t('cwCheck')}
            </Button>
          }
          note={t('ixStatus_unchecked')}
        />
      ) : (
        <Step
          state="wait"
          name={t('cwGoogle')}
          note={t(act.connected ? 'ixStatus_unchecked' : 'cwNotConnected')}
        />
      )
    const [only] = pages
    const missing = google === 'not_indexed'
    const reason = pages.length === 1 && only?.google ? t(`ixStatus_${only.google.status}`) : undefined
    return (
      <Step
        state={missing ? 'bad' : 'now'}
        name={t(missing ? 'cwNotIndexed' : 'cwWaiting')}
        note={
          <>
            <span>
              {missing
                ? (reason ?? part(counts.notIndexed) ?? checked)
                : counts.fetched
                  ? t('cwPart', { count: counts.fetched, of: counts.pages })
                  : checked}
            </span>
            {act.check && (
              <Button
                variant="ghost"
                className="icon-only"
                icon="refresh"
                aria-label={t('cwCheckAgain')}
                title={t('cwCheckAgain')}
                onClick={act.check}
              />
            )}
          </>
        }
      />
    )
  }
  function measured() {
    if (impact.state === 'done')
      return (
        <Step
          state="done"
          name={t('cwDone')}
          note={t('cwDays', { days: impact.days, of: impactDays })}
        />
      )
    if (impact.state === 'measuring')
      return (
        <Step
          state="now"
          name={t('cwMeasuring')}
          note={t('cwDays', { days: impact.days, of: impactDays })}
        />
      )
    return <Step state="wait" name={t('cwNone')} note={t('cwNoneNote')} />
  }
  return (
    <ol className="cw-steps">
      <Step state="done" name={t('cwStepLive')} note={day(change.liveAt)} />
      {reportStep()}
      {googleStep()}
      {measured()}
    </ol>
  )
}

// What Google said about one page: in the index or not, with the reason and the days.
export function PageAtGoogle({
  page: { google, checkable },
  busy,
  connected,
}: {
  page: ChangedPage
  busy: boolean
  connected: boolean
}) {
  const { t, locale } = usePage()
  const day = (at: number) => shortDay(at, locale)
  if (busy)
    return (
      <span className="cw-google" role="status">
        <span>
          <Icon name="loading" /> {t('cwChecking')}
        </span>
        <small />
      </span>
    )
  if (!google)
    return (
      <span className="cw-google">
        <span className="ix-status">
          <i className="ix-mark" data-state="unchecked" />
          {t(!connected ? 'cwNotConnected' : checkable ? 'ixStatus_unchecked' : 'cwNotCovered')}
        </span>
        <small />
      </span>
    )
  const { status, checkedAt, crawledAt, fetched } = google
  const indexed = status === 'indexed'
  const dates = { date: crawledAt ? day(crawledAt) : '', date2: day(checkedAt) }
  return (
    <span className="cw-google">
      <span className="ix-status">
        <i className="ix-mark" data-state={indexed && !fetched ? 'discovered' : status} />
        {t(indexed ? 'cwIndexed' : 'cwNotIndexed')}
      </span>
      <small>
        {!indexed
          ? t('cwReason', { reason: t(`ixStatus_${status}`), date: day(checkedAt) })
          : crawledAt
            ? t(fetched ? 'cwFetchedOn' : 'cwOldOn', dates)
            : t('cwCheckedOn', { date: day(checkedAt) })}
      </small>
    </span>
  )
}
