import { useEffect, useState } from 'react'
import type { AutomationSchedule } from '@crawlfoundry/contracts/automation'
import {
  questionsWithin,
  visibilityRunCents,
  type VisibilityProvider,
  type VisibilityQuote,
} from '@crawlfoundry/contracts/visibility'
import type {
  VisibilityGap,
  VisibilityRun,
  VisibilityRunLine,
  VisibilitySchedulePage,
} from '@crawlfoundry/contracts/visibility-schedule'
import { visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  GhostKpis,
  GhostTable,
  Notice,
  Panel,
  Table,
  type Column,
} from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { formatRhythm, runReason } from './automation-helpers.tsx'
import { displayDate, elapsed, usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'
import { answerCount, answerTone, providerName, RunLines } from './visibility-run-lines.tsx'
import { price, startDraft, visibilityScope, waitingQuestions } from './visibility-schedule-plan.ts'
import { ScheduleSetup, useSaveSchedule } from './visibility-schedule-setup.tsx'
import './visibility-schedule.css'

type Page = VisibilitySchedulePage
const gaps: Record<VisibilityGap, Label> = {
  limit: 'vsGapLimit',
  provider_limit: 'vsGapProviderLimit',
  busy: 'vsGapBusy',
  access: 'vsGapAccess',
  request: 'vsGapRequest',
  closed: 'vsGapClosed',
  sale_closed: 'vsGapSaleClosed',
  module: 'vsGapModule',
  permission: 'vsGapPermission',
  schedule: 'vsGapSchedule',
  prompt: 'vsGapPrompt',
  invalid: 'vsGapInvalid',
  interrupted: 'vsGapInterrupted',
  revoked: 'vsGapRevoked',
  unavailable: 'vsGapUnavailable',
}

// ---------- Before the first schedule ----------
function Empty({ page, setup, open }: { page: Page; setup: () => void; open: () => void }) {
  const { t } = usePage()
  const lock = useLocked(!page.canManage, 'approve')
  const ready = page.questions.length > 0
  return (
    <EmptyState
      state={page.canManage ? 'start' : 'locked'}
      backdrop={
        <>
          <GhostKpis labels={[t('vsLastRun'), t('vsAnswers'), t('vsCost'), t('vsNext')]} />
          <GhostTable
            label={t('vsRuns')}
            columns={[t('vsRun'), t('vsAnswers'), t('vsProvider'), t('vsCost')]}
            rows={6}
          />
        </>
      }
      title={t('vsEmpty')}
      ask={lock.ask}
      action={
        page.canManage && page.offers.length ? (
          ready ? (
            <Button variant="primary" icon="clock" aria-haspopup="dialog" onClick={open}>
              {t('vsSetUp')}
            </Button>
          ) : (
            <Button variant="primary" icon="plus" onClick={setup}>
              {t('vtSetup')}
            </Button>
          )
        ) : undefined
      }
      fine={
        !page.offers.length
          ? t('vsNoOffers')
          : ready
            ? t('vsReady', { count: page.questions.length })
            : t('vsNoQuestions')
      }
    />
  )
}

// Single plans from before keep running until the member agrees to one schedule.
function Merge({ page, open }: { page: Page; open: () => void }) {
  const { t, locale } = usePage()
  const columns: Column<Page['plans'][number]>[] = [
    { id: 'question', title: t('vsQuestion'), mobile: true, display: (p) => <bdi>{p.text}</bdi> },
    {
      id: 'provider',
      title: t('vsProvider'),
      mobile: true,
      display: (p) => providerName(p.provider),
    },
    {
      id: 'rhythm',
      title: t('vsRhythm'),
      display: (p) => t(p.days === 1 ? 'visEveryDay' : 'visEveryWeek'),
    },
    {
      id: 'next',
      title: t('vsNext'),
      sort: (p) => p.nextAt ?? 0,
      display: (p) => displayDate(p.nextAt ?? undefined, locale),
    },
    {
      id: 'left',
      title: t('vsPlanLeft'),
      numeric: true,
      sort: (p) => p.remaining,
      display: (p) => p.remaining,
    },
  ]
  return (
    <Panel
      title={page.plans.length === 1 ? t('vsMergeOne') : t('vsMerge', { count: page.plans.length })}
      tools={
        page.canManage &&
        !!page.offers.length &&
        !!page.questions.length && (
          <Button variant="primary" icon="layers" aria-haspopup="dialog" onClick={open}>
            {t(page.plans.length === 1 ? 'vsSetUp' : 'vsMergeAction')}
          </Button>
        )
      }
    >
      <p className="vs-text">{t('vsMergeText')}</p>
      <DataTable
        caption={t('vsPlans')}
        columns={columns}
        rows={page.plans}
        identify={(p) => p.prompt + p.provider}
        empty={null}
      />
    </Panel>
  )
}

// ---------- The schedule ----------
function Current({
  page,
  schedule,
  open,
}: {
  page: Page
  schedule: AutomationSchedule
  open: () => void
}) {
  const { data, site, t, locale } = usePage()
  const command = useCommand()
  const scope = visibilityScope(schedule)
  const terms = scope?.agreed
  const active = schedule.state === 'active'
  const ended = schedule.state === 'ended'
  const { endDate } = schedule.rhythm
  const lines = terms?.lines ?? []
  const tracked = price(startDraft(page), page).questions
  const questions = Math.min(tracked, questionsWithin(lines, schedule.capPerRunCents ?? 0))
  const month = new Intl.DateTimeFormat(locale, { month: 'long' }).format(Date.now())
  function toggle() {
    if (ended) {
      open()
      return
    }
    const access = siteAccess(data.sites, site.workspaceId)
    command.run(() =>
      automationApi[active ? 'pause' : 'resume'](
        data.identity.session,
        access,
        site.workspaceId,
        schedule.id,
      ),
    )
  }
  return (
    <Panel
      title={t('vsTitle')}
      tools={
        page.canManage && (
          <div className="actions">
            <Button disabled={command.pending || command.retryable} onClick={toggle}>
              {t(active ? 'vsPause' : ended ? 'vsExtend' : 'vsResume')}
            </Button>
            <Button icon="edit" aria-haspopup="dialog" onClick={open}>
              {t('vsEdit')}
            </Button>
          </div>
        )
      }
    >
      {command.problem}
      <dl className="vs-facts">
        <div>
          <dt>{t('vsNext')}</dt>
          <dd className={active ? undefined : 'vs-warn'}>
            {active
              ? displayDate(schedule.nextRunAt ?? undefined, locale)
              : t(ended ? 'vsEnded' : 'vsPaused')}
          </dd>
          <dd className="sub">{formatRhythm(schedule.rhythm, locale)}</dd>
        </div>
        <div>
          <dt>{t('vsScope')}</dt>
          <dd>{t('vsScopeAnswers', { count: questions * (scope?.providers.length ?? 0) })}</dd>
          <dd className="sub">
            {t('vsScopeDetail', {
              count: questions,
              providers: (scope?.providers ?? []).map(providerName).join(', '),
            })}
          </dd>
        </div>
        <div>
          <dt>{t('vsPerRun')}</dt>
          <dd>
            {t('vsAbout', { amount: euro(visibilityRunCents(lines, questions).estimated, locale) })}
          </dd>
          <dd className="sub">
            {t('vsAtMost', { amount: euro(schedule.capPerRunCents ?? 0, locale) })}
          </dd>
        </div>
        <div>
          <dt>{month}</dt>
          <dd>{euro(schedule.monthSpentCents, locale)}</dd>
          <dd className="sub">
            {t('vsOfAtMost', { amount: euro(schedule.capPerMonthCents ?? 0, locale) })}
          </dd>
          {terms?.totalCents && endDate && (
            <dd className="sub">
              {t('vsTotalCap', {
                amount: euro(terms.totalCents, locale),
                date: formatDay(endDate, locale),
              })}
            </dd>
          )}
        </div>
      </dl>
    </Panel>
  )
}

function Waiting({
  page,
  schedule,
  waiting,
}: {
  page: Page
  schedule: AutomationSchedule
  waiting: { within: number; waiting: number }
}) {
  const { t, locale } = usePage()
  const [open, show] = useState(false)
  const { save, pending, retryable, problem } = useSaveSchedule(page, () => show(false))
  const scope = visibilityScope(schedule)
  // Today's prices and the suggested limits for all questions.
  const next = price({ ...startDraft(page), runCap: '', monthCap: '' }, page)
  const before = visibilityRunCents(scope?.agreed?.lines ?? [], waiting.within)
  const total = page.questions.length
  const { endDate } = schedule.rhythm
  const most = visibilityTotal(schedule.rhythm, next.runCents, next.monthCents, Date.now())
  const agreed = scope?.agreed?.totalCents
  const rows = [
    [t('vsQuestions'), waiting.within, total],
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
  function agree() {
    if (!scope) return
    save({
      scope: { kind: 'visibility', prompts: 'tracked', providers: scope.providers },
      capPerRunCents: next.runCents,
      capPerMonthCents: next.monthCents,
    })
  }
  return (
    <>
      <Notice
        tone="amber"
        icon="warning"
        title={waiting.waiting === 1 ? t('vsWaitingOne') : t('vsWaiting', { count: waiting.waiting })}
        description={t('vsWaitingText', {
          count: waiting.within,
          total,
          amount: euro(schedule.capPerRunCents ?? 0, locale),
        })}
        action={
          page.canManage && (
            <Button variant="primary" aria-haspopup="dialog" onClick={() => show(true)}>
              {t('vsRaise')}
            </Button>
          )
        }
      />
      {open && scope && (
        <Dialog
          title={t('vsRaiseTitle')}
          close={() => {
            if (!pending) show(false)
          }}
          closeLabel={t('close')}
          dismissible
        >
          <div className="stack vs-raise">
            <ul className="vs-waiting" tabIndex={0}>
              {page.questions.slice(waiting.within).map((q) => (
                <li key={q.prompt}>
                  <bdi>{q.text}</bdi>
                </li>
              ))}
            </ul>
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
            {next.problem && (
              <p className="vs-bad" role="alert">
                {t(next.problem.label, { amount: euro(next.problem.cents ?? 0, locale) })}
              </p>
            )}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => show(false)}>
                {t('vsKeep')}
              </Button>
              <Button
                variant="primary"
                icon={pending ? 'loading' : 'check'}
                disabled={!!next.problem || pending || retryable}
                onClick={agree}
              >
                {t('vsAgree', { amount: euro(next.monthCents, locale) })}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

// The newest date started nothing. The reason stays until the next run.
function Stopped({
  page,
  schedule,
  open,
}: {
  page: Page
  schedule: AutomationSchedule
  open: () => void
}) {
  const { t, locale } = usePage()
  const last = [...schedule.recentRuns].sort((a, b) => b.slotAt - a.slotAt)[0]
  if (
    !last?.reason ||
    !['blocked_budget', 'failed', 'skipped'].includes(last.status) ||
    last.reason === 'no_answers'
  )
    return null
  return (
    <Notice
      tone="amber"
      icon="warning"
      title={t('vsStopped')}
      description={`${displayDate(last.slotAt, locale)} · ${runReason(last.reason, t)}`}
      action={
        page.canManage && (
          <Button aria-haspopup="dialog" onClick={open}>
            {t('vsReview')}
          </Button>
        )
      }
    />
  )
}

// ---------- Runs ----------
function Retry({ page, provider }: { page: Page; provider: VisibilityProvider }) {
  const { t, client, locale } = usePage()
  const command = useCommand()
  const [quote, show] = useState<VisibilityQuote>()
  const prompts = page.missing
    .filter((m) => m.provider === provider)
    .map(({ prompt, version }) => ({ prompt, version }))
  const offer = page.offers.find((o) => o.provider === provider)
  if (!page.canBuy || !prompts.length || !offer) return null
  const target = { action: 'run-batch' as const, prompts, providers: [provider] }
  const { estimated } = visibilityRunCents([offer], prompts.length)
  const maximum = quote ? quote.totalMaximumCents + quote.approval.externalMaximumCents : 0

  function ask() {
    command.run(async () => {
      const reply = await client.visibilityRuns({ action: 'quote', target })
      if (!reply.quote) throw new RequestError('conflict')
      return reply.quote
    }, show)
  }
  function confirm() {
    if (!quote) return
    command.run(
      () =>
        client.visibilityRuns({
          ...target,
          approval: quote.approval,
          profiles: quote.lines.map((line) => line.profile),
          maximumCents: quote.totalMaximumCents,
          priceVersion: quote.priceVersion,
          confirmed: true,
          request: quote.approval.request,
        }),
      () => show(undefined),
    )
  }
  return (
    <>
      <Button icon="refresh" disabled={command.pending} aria-haspopup="dialog" onClick={ask}>
        {prompts.length === 1 ? t('vsRetryOne') : t('vsRetry', { count: prompts.length })}
      </Button>
      {!quote && command.problem}
      {quote && (
        <Dialog
          title={prompts.length === 1 ? t('vsRetryOne') : t('vsRetry', { count: prompts.length })}
          close={() => {
            if (command.pending) return
            command.clear()
            show(undefined)
          }}
          closeLabel={t('close')}
          dismissible
        >
          <div className="stack">
            <p>{t('vsRetryText', { count: prompts.length, provider: providerName(provider) })}</p>
            <div className="vs-receipt">
              <div className="vs-item">
                <span>{t('vsExpectedCost')}</span>
                <span className="vs-number">{euro(estimated, locale)}</span>
              </div>
              <div className="vs-item vs-large">
                <span>{t('vsAtMostLabel')}</span>
                <strong className="vs-number">{euro(maximum, locale)}</strong>
              </div>
              {(page.payer === 'wallet' || offer.via === 'connect') && (
                <div className="vs-item">
                  <span>{t('vsPayer')}</span>
                  <span>
                    {offer.via === 'connect'
                      ? t('cnFromFoundry')
                      : t('vsWallet', { amount: euro(quote.availableCents, locale) })}
                  </span>
                </div>
              )}
            </div>
            {!quote.affordable && <Notice tone="amber" title={t('visRunBalance')} />}
            {command.problemIn(() => show(undefined))}
            {!command.saleClosed && (
              <div className="actions end">
                <Button
                  variant="primary"
                  icon={command.pending ? 'loading' : 'check'}
                  disabled={!quote.affordable || command.pending || command.retryable}
                  onClick={confirm}
                >
                  {t('vsRetryConfirm', { amount: euro(maximum, locale) })}
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

function RunDetail({ page, run, answers }: { page: Page; run: VisibilityRun; answers: () => void }) {
  const { t, locale } = usePage()
  const newest = page.runs[0]?.id === run.id && run.status !== 'running'
  const missing = run.lines.filter((line) => line.missing > 0)
  const { delivered } = answerCount(run.lines)
  return (
    <div className="vs-detail">
      <RunLines lines={run.lines} running={run.status === 'running'} chargedCents={run.costCents} />
      {missing.map((line: VisibilityRunLine) => (
        <div className="vs-reason" key={line.provider}>
          <p>
            <strong>{providerName(line.provider)}</strong> {t(gaps[line.reason ?? 'unavailable'])}
          </p>
          {newest && <Retry page={page} provider={line.provider} />}
        </div>
      ))}
      <div className="vs-reason">
        <p className="sub">
          {t(missing.length ? 'vsMissingFree' : 'vsOnlyDelivered')}
          {!!run.restCents && ' ' + t('vsRest', { amount: euro(run.restCents, locale) })}
        </p>
        {!!delivered && (
          <Button variant="link" onClick={answers}>
            {t('vsOpenAnswers')}
          </Button>
        )}
      </div>
    </div>
  )
}

function Runs({ page, answers }: { page: Page; answers: (day: string) => void }) {
  const { t, locale } = usePage()
  const { runs, schedule } = page
  const [open, show] = useState(() => {
    const first = runs[0]
    return first && first.status !== 'completed' && first.status !== 'running' ? first.id : undefined
  })
  const costs = runs.some((run) => run.maximumCents !== null)
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  const columns: Column<VisibilityRun>[] = [
    {
      id: 'date',
      title: t('vsRun'),
      mobile: true,
      sort: (run) => run.measuredAt,
      display: (run) => (
        <span>
          <Button
            variant="ghost"
            icon="next"
            className="vs-open"
            aria-expanded={open === run.id}
            onClick={() => show(open === run.id ? undefined : run.id)}
          >
            {run.status === 'running'
              ? t('vsRunning', { time: clock.format(run.measuredAt) })
              : displayDate(run.measuredAt, locale)}
          </Button>
          {run.source === 'manual' && <small className="sub vs-manual">{t('vsManual')}</small>}
        </span>
      ),
    },
    {
      id: 'answers',
      title: t('vsAnswers'),
      numeric: true,
      mobile: true,
      display: (run) => {
        const count = answerCount(run.lines)
        return (
          <span className={`vs-count ${answerTone(count, run.status === 'running')}`}>
            {t('vsOf', { delivered: count.delivered, asked: count.asked })}
          </span>
        )
      },
    },
    {
      id: 'gaps',
      title: t('vsNoticeable'),
      display: (run) =>
        run.lines
          .filter((line) => line.missing + (run.status === 'running' ? 0 : line.unresolved) > 0)
          .map((line) => providerName(line.provider))
          .join(', ') || '–',
    },
    {
      id: 'duration',
      title: t('vsDuration'),
      numeric: true,
      display: (run) => (run.finishedAt ? elapsed(run.measuredAt, run.finishedAt, locale) : '–'),
    },
    ...(costs
      ? [
          {
            id: 'cost',
            title: t('vsBilled'),
            numeric: true,
            mobile: true,
            sort: (run: VisibilityRun) => run.costCents ?? 0,
            display: (run: VisibilityRun) =>
              run.costCents === null ? '–' : euro(run.costCents, locale),
          },
        ]
      : []),
  ]
  return (
    <Panel title={t('vsRuns')}>
      <DataTable
        caption={t('vsRuns')}
        columns={columns}
        rows={runs}
        identify={(run) => run.id}
        detail={(run) =>
          open === run.id && (
            <RunDetail
              page={page}
              run={run}
              answers={() => answers(new Date(run.measuredAt).toISOString().slice(0, 10))}
            />
          )
        }
        marked={(run) => run.status === 'running'}
        empty={
          <p className="vs-text">
            {schedule?.state === 'active' && schedule.nextRunAt
              ? t('vsNoRuns', { date: displayDate(schedule.nextRunAt, locale) })
              : t('vsNoRunsPaused')}
          </p>
        }
      />
    </Panel>
  )
}

function Content({
  page,
  setup,
  answers,
}: {
  page: Page
  setup: () => void
  answers: (day: string) => void
}) {
  const [open, show] = useState(false)
  const { schedule } = page
  const waiting = waitingQuestions(page)
  const edit = () => show(true)
  return (
    <>
      {!schedule &&
        (page.plans.length ? (
          <Merge page={page} open={edit} />
        ) : (
          <Empty page={page} setup={setup} open={edit} />
        ))}
      {schedule && (
        <>
          {waiting && schedule.state !== 'ended' ? (
            <Waiting page={page} schedule={schedule} waiting={waiting} />
          ) : (
            <Stopped page={page} schedule={schedule} open={edit} />
          )}
          <Current page={page} schedule={schedule} open={edit} />
        </>
      )}
      {(schedule || !!page.runs.length) && <Runs page={page} answers={answers} />}
      {open && <ScheduleSetup page={page} close={() => show(false)} />}
    </>
  )
}

export function VisibilitySchedule({
  setup,
  answers,
}: {
  // Opens the list of questions.
  setup: () => void
  // Opens the answers of one day (UTC).
  answers: (day: string) => void
}) {
  const { site, client } = usePage()
  const query = useSiteQuery(['visibility-schedule'], async (signal) => {
    const page = await client.visibilitySchedule(signal)
    if (page.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return page
  })
  const { refetch } = query
  const running = query.data?.runs.some((run) => run.status === 'running') ?? false
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => {
      refetch().catch(() => undefined)
    }, 5000)
    return () => clearInterval(timer)
  }, [running, refetch])
  return (
    <ResultPanel query={query}>
      {(page) => <Content page={page} setup={setup} answers={answers} />}
    </ResultPanel>
  )
}
