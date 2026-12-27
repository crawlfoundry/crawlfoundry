import type { AutomationSchedule } from '@crawlfoundry/contracts/automation'
import { questionsWithin, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import {
  visibilityTotal,
  type VisibilitySchedulePage,
} from '@crawlfoundry/contracts/visibility-schedule'
import { useState } from 'react'
import { Button, DataTable, Notice, Table, type Column } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { formatRhythm, runReason } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { nameOf } from './visibility-run-lines.tsx'
import {
  missingProviders,
  price,
  priceChanged,
  scheduledLines,
  startDraft,
  visibilityScope,
  waitingQuestions,
} from './visibility-schedule-plan.ts'
import { useSaveSchedule } from './visibility-schedule-setup.tsx'

type Page = VisibilitySchedulePage
type Props = {
  page: Page
  // The window that sets everything up.
  setup: () => void
  // More questions than agreed: the new limits stand on their own page of the window.
  raise: () => void
  add: () => void
}

// When this website is measured by itself, what that costs at most and what needs a decision.
export function SchedulePane(props: Props) {
  const { page } = props
  const { schedule } = page
  if (schedule) return <Current {...props} schedule={schedule} />
  return page.plans.length ? <Merge {...props} /> : <None {...props} />
}

function None({ page, setup, add }: Props) {
  const { t } = usePage()
  const ready = page.questions.length > 0
  return (
    <div className="kv-none kv-pane">
      <strong>{t('vsEmpty')}</strong>
      <p className="sub">
        {!page.canManage
          ? t('kvNoPlan')
          : !page.offers.length
            ? t('vsNoOffers')
            : ready
              ? t('vsReady', { count: page.questions.length })
              : t('vsNoQuestions')}
      </p>
      {page.canManage &&
        page.offers.length > 0 &&
        (ready ? (
          <Button variant="primary" icon="clock" aria-haspopup="dialog" onClick={setup}>
            {t('vsSetUp')}
          </Button>
        ) : (
          <Button variant="primary" icon="plus" aria-haspopup="dialog" onClick={add}>
            {t('kvNew')}
          </Button>
        ))}
    </div>
  )
}

const plansPerPage = 5
// Single plans from before keep running until the member agrees to one schedule.
function Merge({ page, setup }: Props) {
  const { client, t, locale } = usePage()
  const command = useCommand('visibility-plan-end')
  const [at, turn] = useState(1)
  const end = ({ prompt, provider }: Page['plans'][number]) =>
    command.run(async () => {
      const { plans, version } = await client.visibilityRuns({ action: 'status', prompt })
      const plan = plans.find((one) => one.provider === provider && one.active)
      if (plan)
        await client.visibilityRuns({
          action: 'pause',
          ...{ prompt, version, provider, previous: plan.version },
        })
    })
  const columns: Column<Page['plans'][number]>[] = [
    { id: 'question', title: t('kvQuestion'), mobile: true, display: (p) => <bdi>{p.text}</bdi> },
    {
      id: 'provider',
      title: t('kvAssistant'),
      mobile: true,
      display: (p) => nameOf(p.provider),
    },
    {
      id: 'rhythm',
      title: t('vsRhythm'),
      display: (p) => t(p.days === 1 ? 'visEveryDay' : 'visEveryWeek'),
    },
    {
      id: 'next',
      title: t('vsNext'),
      mobile: true,
      display: (p) =>
        p.reason
          ? t(p.reason === 'price_changed' ? 'vsPriceChanged' : 'vsPlanUnavailable')
          : displayDate(p.nextAt ?? undefined, locale),
    },
    { id: 'left', title: t('vsPlanLeft'), numeric: true, display: (p) => p.remaining },
    ...(page.canManage
      ? [
          {
            id: 'end',
            title: t('vsPlanEnd'),
            header: <span className="sr">{t('vsPlanEnd')}</span>,
            mobile: true,
            display: (p: Page['plans'][number]) => (
              <Button
                variant="ghost"
                icon="close"
                className="icon-only"
                aria-label={t('vsPlanEndOf', { question: p.text, name: nameOf(p.provider) })}
                title={t('vsPlanEnd')}
                disabled={command.pending || command.retryable}
                onClick={() => end(p)}
              />
            ),
          },
        ]
      : []),
  ]
  const open = page.canManage && page.offers.length > 0 && page.questions.length > 0
  return (
    <div className="kv-pane">
      <p>
        <strong>
          {page.plans.length === 1 ? t('vsMergeOne') : t('vsMerge', { count: page.plans.length })}
        </strong>{' '}
        <span className="sub">{t('vsMergeText')}</span>
      </p>
      <DataTable
        caption={t('vsPlans')}
        columns={columns}
        rows={page.plans.slice((at - 1) * plansPerPage, at * plansPerPage)}
        identify={(p) => p.prompt + p.provider}
        empty={null}
      />
      <Pages page={at} total={page.plans.length} limit={plansPerPage} change={turn} />
      {command.problem}
      {open && (
        <div className="actions end">
          <Button variant="primary" icon="layers" aria-haspopup="dialog" onClick={setup}>
            {t(page.plans.length === 1 ? 'vsSetUp' : 'vsMergeAction')}
          </Button>
        </div>
      )}
    </div>
  )
}

function Current({ page, schedule, setup, raise }: Props & { schedule: AutomationSchedule }) {
  const { data, site, t, locale } = usePage()
  const command = useCommand('visibility-plan')
  const scope = visibilityScope(schedule)
  const active = schedule.state === 'active'
  const ended = schedule.state === 'ended'
  const { endDate } = schedule.rhythm
  const lines = scheduledLines(page)
  const tracked = price(startDraft(page), page).questions
  const questions = Math.min(tracked, questionsWithin(lines, schedule.capPerRunCents ?? 0))
  const month = new Intl.DateTimeFormat(locale, { month: 'long' }).format(Date.now())
  const names = (scope?.providers ?? []).map(nameOf)
  function toggle() {
    if (ended || (!active && priceChanged(page))) {
      setup()
      return
    }
    command.run(() =>
      automationApi[active ? 'pause' : 'resume'](
        data.identity.session,
        siteAccess(data.sites, site.workspaceId),
        site.workspaceId,
        schedule.id,
      ),
    )
  }
  return (
    <div className="kv-pane">
      <Attention page={page} schedule={schedule} setup={setup} raise={raise} />
      <dl className="kv-caps">
        <div>
          <dt>{t('vsPerRun')}</dt>
          <dd>{euro(schedule.capPerRunCents ?? 0, locale)}</dd>
          <dd className="sub">
            {t('vsAbout', { amount: euro(visibilityRunCents(lines, questions).estimated, locale) })}
          </dd>
        </div>
        <div>
          <dt>{t('kvPerMonth')}</dt>
          <dd>{euro(schedule.capPerMonthCents ?? 0, locale)}</dd>
          <dd className="sub">
            {t('kvMonthSpent', { month, amount: euro(schedule.monthSpentCents, locale) })}
          </dd>
        </div>
        <div>
          <dt>{endDate ? t('kvUntil', { date: formatDay(endDate, locale) }) : t('kvNoEnd')}</dt>
          <dd>{schedule.capTotalCents == null ? '–' : euro(schedule.capTotalCents, locale)}</dd>
          <dd className="sub">
            {schedule.capTotalCents == null
              ? scope?.agreed && t('autoNoTotal')
              : t('kvTotalLeft', { amount: euro(schedule.totalLeftCents ?? 0, locale) })}
          </dd>
        </div>
      </dl>
      <p className="sub">
        {t('kvPlanCaps')} {t('kvPlanScope', { count: questions, names: names.join(', ') })}
      </p>
      {command.problem}
      <div className="kv-pane-foot">
        <span className={active ? 'sub' : 'kv-warn'}>
          {active
            ? t('kvPlanRuns', { date: displayDate(schedule.nextRunAt ?? undefined, locale) })
            : t(ended ? 'vsEnded' : 'vsPaused')}
          {active && <small>{formatRhythm(schedule.rhythm, locale)}</small>}
        </span>
        {page.canManage && (
          <span className="actions end">
            <Button disabled={command.pending || command.retryable} onClick={toggle}>
              {t(
                active
                  ? 'vsPause'
                  : ended
                    ? 'vsExtend'
                    : priceChanged(page)
                      ? 'vsReconfirm'
                      : 'vsResume',
              )}
            </Button>
            <Button icon="edit" aria-haspopup="dialog" onClick={setup}>
              {t('vsEdit')}
            </Button>
          </span>
        )}
      </div>
    </div>
  )
}

// At most one thing at a time: the agreement that rests, questions beyond it, or a date that
// started nothing. The reason stays until the next run.
function Attention({
  page,
  schedule,
  setup,
  raise,
}: Omit<Props, 'add'> & { schedule: AutomationSchedule }) {
  const { t, locale } = usePage()
  const on = schedule.state !== 'ended'
  const last = stopped(schedule)
  const waiting = waitingQuestions(page)
  if (on && priceChanged(page)) {
    const next = price(startDraft(page), page)
    const complete = next.lines.length === visibilityScope(schedule)?.providers.length
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={t('vsPriceChanged')}
        description={
          complete
            ? t('vsNewMaximum', {
                models: next.lines
                  .map((line) =>
                    t('vsAnswerMaximum', {
                      model: line.model,
                      amount: (line.maximumMicros / 1_000_000).toLocaleString(locale, {
                        style: 'currency',
                        currency: 'EUR',
                        maximumFractionDigits: 6,
                      }),
                    }),
                  )
                  .join(', '),
                amount: euro(next.whole, locale),
              })
            : t('vsNeedPrice')
        }
        action={
          page.canManage && (
            <Button variant="primary" aria-haspopup="dialog" onClick={setup}>
              {t('vsReconfirm')}
            </Button>
          )
        }
      />
    )
  }
  if (page.reconfirm && on)
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={t('vsReconfirmTitle')}
        description={t('vsReconfirmText')}
        action={
          page.canManage && (
            <Button variant="primary" aria-haspopup="dialog" onClick={setup}>
              {t('vsReconfirm')}
            </Button>
          )
        }
      />
    )
  if (waiting && on && !last)
    return (
      <Notice
        tone="amber"
        icon="warning"
        title={waiting.waiting === 1 ? t('vsWaitingOne') : t('vsWaiting', { count: waiting.waiting })}
        description={t('vsWaitingText', {
          count: waiting.within,
          total: page.questions.length,
          amount: euro(schedule.capPerRunCents ?? 0, locale),
        })}
        action={
          page.canManage && (
            <Button variant="primary" onClick={raise}>
              {t('vsRaise')}
            </Button>
          )
        }
      />
    )
  if (!last) return null
  return (
    <Notice
      tone="amber"
      icon="warning"
      title={t('vsStopped')}
      description={`${displayDate(last.slotAt, locale)} · ${runReason(last.reason, t)}`}
      action={
        page.canManage &&
        last.reason !== 'prices_unavailable' && (
          <Button aria-haspopup="dialog" onClick={setup}>
            {t('vsReview')}
          </Button>
        )
      }
    />
  )
}

function stopped(schedule: AutomationSchedule) {
  const last = [...schedule.recentRuns].sort((a, b) => b.slotAt - a.slotAt)[0]
  const { reason } = last ?? {}
  if (
    reason === 'price_changed' &&
    last &&
    last.createdAt < (visibilityScope(schedule)?.agreed?.agreedAt ?? 0)
  )
    return undefined
  return last &&
    reason &&
    ['blocked_budget', 'failed', 'skipped'].includes(last.status) &&
    reason !== 'no_answers'
    ? { slotAt: last.slotAt, reason }
    : undefined
}

// Whether the schedule waits for a decision, so its icon can say so on every tab.
export function needsDecision(page: Page) {
  const { schedule } = page
  if (!schedule) return page.plans.length > 0 && page.canManage
  const last = stopped(schedule)
  return (
    (schedule.state !== 'ended' && (priceChanged(page) || page.reconfirm || !!waitingQuestions(page))) ||
    (!!last && last.reason !== 'prices_unavailable')
  )
}

const named = 4
// The questions beyond the limit, with the limits before and after.
export function RaiseLimits({ page, close }: { page: Page; close: () => void }) {
  const { t, locale } = usePage()
  const { save, pending, retryable, problem } = useSaveSchedule(page, close)
  const { schedule } = page
  const scope = visibilityScope(schedule)
  const waiting = waitingQuestions(page)
  if (!schedule || !scope || !waiting) return <p className="kv-pane sub">{t('kvNothingWaits')}</p>
  // Today's prices and the suggested limits for all questions.
  const next = price({ ...startDraft(page), runCap: '', monthCap: '', totalCap: '' }, page)
  const { paused, dropped } = missingProviders(page)
  const before = visibilityRunCents(scheduledLines(page), waiting.within)
  const { endDate } = schedule.rhythm
  const most = visibilityTotal(schedule.rhythm, next.runCents, next.monthCents, Date.now())
  const agreed = scope.agreed?.totalCents
  const rows = [
    [t('vsQuestions'), waiting.within, page.questions.length],
    [t('vsExpected'), euro(before.estimated, locale), euro(next.estimated, locale)],
    [t('vsRunCap'), euro(schedule.capPerRunCents ?? 0, locale), euro(next.runCents, locale)],
    [t('vsMonthCap'), euro(schedule.capPerMonthCents ?? 0, locale), euro(next.monthCents, locale)],
    ...(most && agreed && endDate
      ? [
          [
            t('vsTotalUntil', { date: formatDay(endDate, locale) }),
            euro(agreed, locale),
            euro(most.cents, locale),
          ] as const,
        ]
      : []),
  ] as const
  const waits = page.questions.slice(waiting.within)
  return (
    <div className="kv-pane">
      <p className="kv-waits">
        {waits.slice(0, named).map((row) => (
          <bdi key={row.prompt}>{row.text}</bdi>
        ))}
        {waits.length > named && (
          <span className="sub">{t('kvMoreQuestions', { count: waits.length - named })}</span>
        )}
      </p>
      <div className="vs-lines">
        <Table caption={t('vsRaiseTitle')}>
          <thead>
            <tr>
              <td />
              <th scope="col">{t('vsBefore')}</th>
              <th scope="col">{t('vsAfter')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, old, now]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{old}</td>
                <td>
                  <strong>{now}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {dropped.length > 0 && <p>{t('vsDropped', { providers: dropped.map(nameOf).join(', ') })}</p>}
      {paused.length > 0 ? (
        <p className="kv-bad" role="alert">
          {t('vsNoPrice', { providers: paused.map(nameOf).join(', ') })}
        </p>
      ) : (
        next.problem && (
          <p className="kv-bad" role="alert">
            {t(next.problem.label, { amount: euro(next.problem.cents ?? 0, locale) })}
          </p>
        )
      )}
      {problem}
      <div className="actions end">
        <Button disabled={pending} onClick={close}>
          {t('vsKeep')}
        </Button>
        <Button
          variant="primary"
          icon={pending ? 'loading' : 'check'}
          disabled={paused.length > 0 || !!next.problem || pending || retryable}
          onClick={() =>
            save({
              scope: { kind: 'visibility', prompts: 'tracked', providers: startDraft(page).providers },
              capPerRunCents: next.runCents,
              capPerMonthCents: next.monthCents,
            })
          }
        >
          {t('vsAgree', { amount: euro(next.monthCents, locale) })}
        </Button>
      </div>
    </div>
  )
}
