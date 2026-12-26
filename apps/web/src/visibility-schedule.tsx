import { useEffect, useState } from 'react'
import type { AutomationSchedule } from '@crawlfoundry/contracts/automation'
import {
  isAppProvider,
  questionsWithin,
  visibilityRunCents,
  type VisibilityProvider,
  type VisibilityQuote,
  type VisibilityState,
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
import { useExpired } from './evidence.tsx'
import { euro, usdCeiling } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { issueKey } from './visibility-runs.tsx'
import { answerCount, answerTone, providerName, RunLines } from './visibility-run-lines.tsx'
import {
  missingProviders,
  price,
  startDraft,
  visibilityScope,
  waitingQuestions,
} from './visibility-schedule-plan.ts'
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
  account_changed: 'vsGapAccountChanged',
  module: 'vsGapModule',
  permission: 'vsGapPermission',
  schedule: 'vsGapSchedule',
  cancelled: 'vsGapCancelled',
  prompt: 'vsGapPrompt',
  invalid: 'vsGapInvalid',
  interrupted: 'vsGapInterrupted',
  revoked: 'vsGapRevoked',
  empty: 'vsGapEmpty',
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
          {terms && (
            <dd className="sub">
              {schedule.capTotalCents != null && endDate
                ? t('vsTotalLeft', {
                    left: euro(schedule.totalLeftCents ?? 0, locale),
                    total: euro(schedule.capTotalCents, locale),
                    date: formatDay(endDate, locale),
                  })
                : t('autoNoTotal')}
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
  const next = price({ ...startDraft(page), runCap: '', monthCap: '', totalCap: '' }, page)
  const { paused, dropped } = missingProviders(page)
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
      scope: { kind: 'visibility', prompts: 'tracked', providers: startDraft(page).providers },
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
            {dropped.length > 0 && (
              <p>{t('vsDropped', { providers: dropped.map(providerName).join(', ') })}</p>
            )}
            {paused.length > 0 ? (
              <p className="vs-bad" role="alert">
                {t('vsNoPrice', { providers: paused.map(providerName).join(', ') })}
              </p>
            ) : (
              next.problem && (
                <p className="vs-bad" role="alert">
                  {t(next.problem.label, { amount: euro(next.problem.cents ?? 0, locale) })}
                </p>
              )
            )}
            {problem}
            <div className="actions end">
              <Button disabled={pending} onClick={() => show(false)}>
                {t('vsKeep')}
              </Button>
              <Button
                variant="primary"
                icon={pending ? 'loading' : 'check'}
                disabled={paused.length > 0 || !!next.problem || pending || retryable}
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

// Answers from the apps rest until a member agrees to the account that sends them now.
function Reconfirm({ page, open }: { page: Page; open: () => void }) {
  const { t } = usePage()
  return (
    <Notice
      tone="amber"
      icon="warning"
      title={t('vsReconfirmTitle')}
      description={t('vsReconfirmText')}
      action={
        page.canManage && (
          <Button variant="primary" aria-haspopup="dialog" onClick={open}>
            {t('vsReconfirm')}
          </Button>
        )
      }
    />
  )
}

// ---------- Runs ----------
function Retry({ page, line }: { page: Page; line: VisibilityRunLine }) {
  const { provider } = line
  const { t, client, locale } = usePage()
  const command = useCommand()
  const [quote, show] = useState<VisibilityQuote>()
  const [issue, report] = useState<VisibilityState['issue']>()
  const prompts = page.missing
    .filter((m) => m.provider === provider)
    .map(({ prompt, version }) => ({ prompt, version }))
  const offer = page.offers.find((o) => o.provider === provider)
  const app = isAppProvider(provider)
  const locked = page.locked.some((p) => p === provider)
  if (!page.canBuy || !prompts.length || !offer || locked) return null
  const target = { action: 'run-batch' as const, prompts, providers: [provider] }
  const { estimated } = visibilityRunCents([offer], prompts.length)
  const maximum = quote ? quote.totalMaximumCents + quote.approval.externalMaximumCents : 0
  const title = prompts.length === 1 ? t('vsRetryOne') : t('vsRetry', { count: prompts.length })

  function ask() {
    report(undefined)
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
      // Refused by the balance or a limit: nothing was ordered, so the window stays with the reason.
      (reply) => (reply.issue ? report(reply.issue) : show(undefined)),
    )
  }
  return (
    <>
      <Button icon="refresh" disabled={command.pending} aria-haspopup="dialog" onClick={ask}>
        {title}
      </Button>
      {!quote && command.problem}
      {quote && (
        <Dialog
          title={title}
          close={() => {
            if (command.pending) return
            command.clear()
            show(undefined)
          }}
          closeLabel={t('close')}
          dismissible
        >
          <div className="stack">
            <p>
              {t(app ? 'vsRetryApp' : 'vsRetryText', {
                count: prompts.length,
                provider: providerName(provider),
              })}
              {app && ' ' + t('vsRetryDouble') + ' ' + t('vsAppsPaid')}
              {line.empty > 0 && ' ' + t('vsRetryEmpty')}
            </p>
            <RetryPrice
              quote={quote}
              title={title}
              provider={provider}
              // An app has one fixed price, and this order uses the faster queue.
              expected={app ? maximum : estimated}
              maximum={maximum}
            />
            {(issue || !quote.affordable) && (
              <OwnLimit needed={maximum} available={room(quote)}>
                <Notice tone="amber" title={t(issue ? issueKey(issue) : shortOf(quote, maximum))} />
              </OwnLimit>
            )}
            {command.problemIn(() => show(undefined))}
            {!command.saleClosed && (
              <div className="actions end">
                <RetryButton
                  expiresAt={quote.approval.expiresAt}
                  busy={command.pending}
                  // An uncertain confirmation may only be repeated for the same order.
                  blocked={!quote.affordable || command.retryable}
                  // A refused price may be stale. The next click only asks for a new one.
                  stale={!!issue}
                  label={t('vsRetryConfirm', { amount: euro(maximum, locale) })}
                  confirm={confirm}
                  renew={ask}
                />
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

const payerOf = (quote: VisibilityQuote) =>
  quote.lines.some((line) => line.via === 'connect')
    ? 'connect'
    : quote.lines.some((line) => line.payer === 'operator')
      ? 'own'
      : 'wallet'
// What is left for this purchase. Only a balance of this installation is known here.
const room = (quote: VisibilityQuote) => {
  const limit = quote.limitRemainingCents ?? Infinity
  return payerOf(quote) === 'wallet' ? Math.min(quote.availableCents, limit) : limit
}
function shortOf(quote: VisibilityQuote, maximum: number) {
  const payer = payerOf(quote)
  const limit = quote.limitRemainingCents !== null && quote.limitRemainingCents < maximum
  if (payer === 'connect') return limit ? 'visRunBudgetLimit' : 'visRunBalance'
  return payer === 'wallet' && quote.availableCents < maximum ? 'visRunBalance' : 'visRunBudgetLimit'
}

// Every amount comes from the server's quote. Two payers never meet here, because one provider is asked.
function RetryPrice({
  quote,
  title,
  provider,
  expected,
  maximum,
}: {
  quote: VisibilityQuote
  title: string
  provider: VisibilityProvider
  expected: number
  maximum: number
}) {
  const { t, locale, site } = usePage()
  const payer = payerOf(quote)
  // An app has a fixed price in USD. The amount in EUR binds an order from a model, a second maximum
  // in USD would only contradict it.
  const fixed = isAppProvider(provider)
  const usd = payer === 'own' && fixed ? quote.totalMaximumUsd : null
  const micros = quote.answerMicros?.[0]
  const unit = usd === null ? micros && (micros / 1_000_000).toFixed(6) : quote.lines[0]?.maximumUsd
  return (
    <PurchasePreview
      icon="refresh"
      title={title}
      detail={providerName(provider)}
      total={euro(maximum, locale)}
      totalLabel={t('ppAtMost')}
      currency={usd === null ? 'EUR' : 'USD'}
      lines={[
        {
          label: providerName(provider),
          quantity: quote.quantity,
          ...(unit && { unit }),
          upTo: !fixed,
          amount: usd === null ? euro(maximum, locale) : usdCeiling(usd, locale),
        },
      ]}
      payer={
        payer === 'connect'
          ? t('cnBalanceAt')
          : payer === 'own'
            ? t('ppOwnAccess')
            : t('ppBalanceOf', { name: site.organization })
      }
      available={payer === 'wallet' ? room(quote) : undefined}
      supplier={
        usd === null
          ? undefined
          : {
              maximumUsd: usd,
              ...(quote.eurPerUsd && {
                budget: { eurPerUsd: quote.eurPerUsd, maximumCents: maximum },
              }),
            }
      }
      expiresAt={quote.approval.expiresAt}
      blocked={!quote.affordable}
    >
      <dl className="rk-add-facts">
        <div>
          <dt>{t('vsExpectedCost')}</dt>
          <dd className="rk-num">{euro(expected, locale)}</dd>
        </div>
        {payer !== 'wallet' && quote.limitRemainingCents !== null && (
          <div>
            <dt>{t('vsLimitLeft')}</dt>
            <dd className="rk-num">{euro(quote.limitRemainingCents, locale)}</dd>
          </div>
        )}
      </dl>
    </PurchasePreview>
  )
}

function RetryButton({
  expiresAt,
  busy,
  blocked,
  stale,
  label,
  confirm,
  renew,
}: {
  expiresAt: number
  busy: boolean
  blocked: boolean
  stale: boolean
  label: string
  confirm: () => void
  renew: () => void
}) {
  const { t } = usePage()
  const expired = useExpired(expiresAt) || stale
  return (
    <Button
      variant="primary"
      icon={busy ? 'loading' : expired ? 'refresh' : 'check'}
      disabled={busy || blocked}
      onClick={expired ? renew : confirm}
    >
      {expired ? t('ppRenew') : label}
    </Button>
  )
}

function RunDetail({ page, run, answers }: { page: Page; run: VisibilityRun; answers: () => void }) {
  const { t, locale } = usePage()
  const newest = page.runs[0]?.id === run.id && run.status !== 'running'
  const missing = run.lines.filter((line) => line.missing > 0)
  const { delivered } = answerCount(run.lines)
  const apps = run.lines.filter((line) => isAppProvider(line.provider))
  return (
    <div className="vs-detail">
      <RunLines lines={run.lines} running={run.status === 'running'} chargedCents={run.costCents} />
      {apps
        .filter((line) => line.ordered + line.waiting > 0)
        .map((line) => (
          <div className="vs-reason" key={line.provider + 'open'}>
            <p>
              <strong>{providerName(line.provider)}</strong>{' '}
              {t(line.ordered ? 'vsOrderedHint' : 'vsQueuedHint')}
            </p>
          </div>
        ))}
      {missing.map((line: VisibilityRunLine) => (
        <div className="vs-reason" key={line.provider}>
          <p>
            <strong>{providerName(line.provider)}</strong> {t(gaps[line.reason ?? 'unavailable'])}
          </p>
          {newest && <Retry page={page} line={line} />}
        </div>
      ))}
      <div className="vs-reason">
        <p className="sub">
          {t(apps.length ? 'vsAppsPaid' : missing.length ? 'vsMissingFree' : 'vsOnlyDelivered')}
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
          {page.reconfirm && schedule.state !== 'ended' ? (
            <Reconfirm page={page} open={edit} />
          ) : waiting && schedule.state !== 'ended' ? (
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
