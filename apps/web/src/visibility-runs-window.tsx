import { useState } from 'react'
import { Button, DataTable, Dialog, Segments, type Column } from '@crawlfoundry/ui'
import { isAppProvider } from '@crawlfoundry/contracts/visibility'
import type {
  VisibilityGap,
  VisibilityRun,
  VisibilitySchedulePage,
} from '@crawlfoundry/contracts/visibility-schedule'
import { displayDate, elapsed, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { euro } from './order-money.tsx'
import { useRetry } from './visibility-buy.tsx'
import { runningRun } from './visibility-measured.ts'
import { gaps, nameOf } from './visibility-parts.tsx'
import { answerCount, answerTone, RunLines } from './visibility-run-lines.tsx'
import { needsDecision, RaiseLimits, SchedulePane } from './visibility-schedule.tsx'
import { useStop } from './visibility-start.tsx'
import { AnswerLink } from './provider-link.tsx'
import { settledOutside } from './provider-links.ts'

export type RunsTab = 'runs' | 'schedule'
type Page = VisibilitySchedulePage

// Everything that was measured and when the next one is due. A run opens in the same window and
// goes back to the list.
export function RunsWindow({
  page,
  tab,
  change,
  close,
  setup,
  add,
}: {
  page: Page
  tab: RunsTab
  change: (tab: RunsTab) => void
  close: () => void
  setup: () => void
  add: () => void
}) {
  const { t, locale } = usePage()
  const [open, show] = useState<string>()
  const [raising, raise] = useState(false)
  const run = tab === 'runs' ? page.runs.find((row) => row.id === open) : undefined
  const back = () => {
    show(undefined)
    raise(false)
  }
  const deep = !!run || raising
  return (
    <Dialog
      title={
        run
          ? t('kvMeasurementAt', { date: displayDate(run.measuredAt, locale) })
          : t(raising ? 'vsRaiseTitle' : 'kvMeasurements')
      }
      closeLabel={t('close')}
      close={close}
      dismissible
      settled
      actions={
        deep ? (
          <Button variant="link" icon="left" onClick={back}>
            {t('kvBack')}
          </Button>
        ) : (
          <Segments<RunsTab>
            label={t('kvMeasurements')}
            value={tab}
            options={[
              { value: 'runs', label: t('kvMeasurements') },
              { value: 'schedule', label: t('vsTitle') },
            ]}
            change={change}
          />
        )
      }
    >
      <div className="kv-window">
        {run ? (
          <RunDetail page={page} run={run} close={close} />
        ) : raising ? (
          <RaiseLimits page={page} close={back} />
        ) : tab === 'runs' ? (
          <Runs page={page} open={show} plan={() => change('schedule')} />
        ) : (
          <SchedulePane page={page} setup={setup} raise={() => raise(true)} add={add} />
        )}
      </div>
    </Dialog>
  )
}

const perPage = 6
function Runs({ page, open, plan }: { page: Page; open: (run: string) => void; plan: () => void }) {
  const { t, locale } = usePage()
  const [at, turn] = useState(1)
  const { runs, schedule } = page
  const running = runningRun(page)
  const stop = useStop(running?.id)
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  const columns: Column<VisibilityRun>[] = [
    {
      id: 'date',
      title: t('kvWhenRun'),
      mobile: true,
      display: (run) => {
        const missing = run.lines.filter((line) => line.missing > 0)
        return (
          <span className="kv-run">
            <Button variant="link" onClick={() => open(run.id)}>
              {run.status === 'running'
                ? t('vsRunning', { time: clock.format(run.measuredAt) })
                : displayDate(run.measuredAt, locale)}
            </Button>
            {missing.length > 0 && (
              <small
                className="kv-warn"
                title={missing
                  .map((line) => nameOf(line.provider) + ': ' + t(gaps[line.reason ?? 'unavailable']))
                  .join(' ')}
              >
                {t('kvWithoutAnswer', {
                  names: missing.map((line) => nameOf(line.provider)).join(', '),
                })}
              </small>
            )}
          </span>
        )
      },
    },
    {
      id: 'source',
      title: t('kvStarted'),
      display: (run) => (
        <span className="sub">{t(run.source === 'manual' ? 'kvByHand' : 'vsTitle')}</span>
      ),
    },
    {
      id: 'answers',
      title: t('kvAnswers'),
      numeric: true,
      mobile: true,
      display: (run) => {
        const count = answerCount(run.lines)
        return (
          <span className={answerTone(count, run.status === 'running')}>
            {t('kvOf', { part: count.delivered, whole: count.asked })}
          </span>
        )
      },
    },
    {
      id: 'cost',
      title: t('vsCost'),
      numeric: true,
      mobile: true,
      display: (run) => (run.costCents === null ? '–' : euro(run.costCents, locale)),
    },
  ]
  if (!runs.length)
    return (
      <div className="kv-none kv-pane">
        <strong>{t('kvNoRuns')}</strong>
        <p className="sub">{t('kvNoRunsNote')}</p>
        {page.canManage && !schedule && page.questions.length > 0 && (
          <Button onClick={plan}>{t('kvWeekly')}</Button>
        )}
      </div>
    )
  return (
    <>
      <DataTable
        caption={t('kvMeasurements')}
        columns={columns}
        rows={runs.slice((at - 1) * perPage, at * perPage)}
        identify={(run) => run.id}
        pick={(run) => open(run.id)}
        marked={(run) => run.status === 'running'}
        empty={null}
      />
      <Pages page={at} total={runs.length} limit={perPage} change={turn} />
      {stop.problem}
      <div className="kv-pane-foot">
        <span className={needsDecision(page) ? 'kv-warn' : 'sub'}>
          {stop.stopping
            ? t('kvStopped')
            : needsDecision(page)
              ? t('kvPlanWaits')
              : schedule?.state === 'active' && schedule.nextRunAt
                ? t('kvNextRun', {
                    date: displayDate(schedule.nextRunAt, locale),
                    amount: euro(schedule.capPerRunCents ?? 0, locale),
                  })
                : t('kvNoPlan')}
        </span>
        {stop.can ? (
          <Button disabled={stop.pending} onClick={stop.stop}>
            {t('kvStopRun')}
          </Button>
        ) : (
          page.canManage && <Button onClick={plan}>{t(schedule ? 'vsChange' : 'kvWeekly')}</Button>
        )}
      </div>
    </>
  )
}

function RunDetail({ page, run, close }: { page: Page; run: VisibilityRun; close: () => void }) {
  const { t, locale, site, openSite } = usePage()
  const running = run.status === 'running'
  // Only the newest run can be completed, older questions may have changed since.
  const newest = page.runs[0]?.id === run.id && !running
  const missing = run.lines.filter((line) => line.missing > 0)
  const apps = run.lines.filter((line) => isAppProvider(line.provider))
  const names = new Intl.ListFormat(locale)
  const reasons = [...Map.groupBy(missing, (line) => line.reason ?? 'unavailable')]
  const outside = reasons
    .map(([reason]) => reason)
    .filter(settledOutside)
    .slice(0, 2) as VisibilityGap[]
  const retry = useRetry({ page, inWindow: true })
  const stop = useStop(running ? run.id : undefined)
  if (retry.trouble) return <div className="kv-pane">{retry.trouble}</div>
  return (
    <div className="kv-pane">
      <RunLines lines={run.lines} running={running} chargedCents={run.costCents} />
      <ul className="kv-reasons">
        {apps
          .filter((line) => line.ordered + line.waiting > 0)
          .map((line) => (
            <li key={line.provider + ' open'}>
              <strong>{nameOf(line.provider)}</strong>{' '}
              {t(line.ordered ? 'vsOrderedHint' : 'vsQueuedHint')}
            </li>
          ))}
        {/* Assistants with the same reason share one line. */}
        {reasons.map(([reason, lines]) => (
          <li key={reason}>
            <strong>{names.format(lines.map((line) => nameOf(line.provider)))}</strong> {t(gaps[reason])}
            {outside.includes(reason) && (
              <>
                {' '}
                <AnswerLink providers={lines.map((line) => line.provider)} reason={reason} />
              </>
            )}
          </li>
        ))}
      </ul>
      {stop.problem}
      <div className="kv-pane-foot">
        <span className="sub">
          {stop.stopping
            ? t('kvStopped')
            : t(apps.length ? 'vsAppsPaid' : missing.length ? 'vsMissingFree' : 'vsOnlyDelivered')}
          {!!run.restCents && ' ' + t('vsRest', { amount: euro(run.restCents, locale) })}
          {!!run.finishedAt && (
            <small>
              {t('vsDuration')} {elapsed(run.measuredAt, run.finishedAt, locale)}
            </small>
          )}
        </span>
        <span className="actions end">
          {answerCount(run.lines).delivered > 0 && (
            <Button
              variant="link"
              onClick={() => {
                close()
                openSite(site, '/ki/prompts')
              }}
            >
              {t('vsOpenAnswers')}
            </Button>
          )}
          {newest && retry.button}
          {stop.can && (
            <Button disabled={stop.pending} onClick={stop.stop}>
              {t('kvStopRun')}
            </Button>
          )}
        </span>
      </div>
    </div>
  )
}
