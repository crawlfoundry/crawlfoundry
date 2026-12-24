import { useState } from 'react'
import { Badge, Button, Dialog, Notice, Panel, Select } from '@crawlfoundry/ui'
import type {
  Question,
  VisibilityAction,
  VisibilityOffer,
  VisibilityProvider,
  VisibilityQuote,
  VisibilityState,
} from '@crawlfoundry/contracts/visibility'
import { isLive } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { RequestError } from './api.ts'
import { useExpired } from './evidence.tsx'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { decimal, euro, unitPrice, usd } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { ReadAnswer } from './visibility-editor.tsx'
import { ScheduleSetup } from './visibility-schedule-setup.tsx'
import { directPayer } from './visibility-payer.ts'

const outcomes = {
  completed: 'visRunCompleted',
  running: 'visRunRunning',
  removed: 'visRunRemoved',
  unavailable: 'visRunUnavailable',
  invalid: 'visRunInvalid',
  interrupted: 'visRunInterrupted',
  revoked: 'visRunRevoked',
  unresolved: 'visRunUnresolved',
  empty: 'vsGapEmpty',
} as const

type Attempt = VisibilityState['runs'][number]

export function issueKey(issue: VisibilityState['issue']) {
  switch (issue) {
    case 'quota':
      return 'visRunQuota' as const
    case 'balance':
      return 'visRunBalance' as const
    case 'limit':
      return 'visRunBudgetLimit' as const
    case 'unresolved':
      return 'visRunUnresolved' as const
    case 'busy':
    case undefined:
      return 'visRunBusy' as const
  }
}

function Attempts({
  runs,
  question,
  busy,
  onReconcile,
}: {
  runs: Attempt[]
  question: Question
  busy: boolean
  onReconcile: (runId: Attempt['id']) => void
}) {
  const { t, locale } = usePage()
  const [detail, inspect] = useState<Attempt>()
  const latest = runs[0]
  if (!latest) return null
  function amount(row: Attempt) {
    // Historical receipts carry the original USD cost, not today's exchange rate.
    if (row.provider !== 'local' && row.maximumCents === 0)
      return row.actualUsd === null ? t('odNoAmount') : usd(row.actualUsd, locale)
    return row.chargedCents !== null
      ? euro(row.chargedCents, locale)
      : t('visPendingAmount', { amount: euro(row.maximumCents, locale) })
  }
  return (
    <>
      <details className="vis-attempts">
        <summary>
          {t('visAttempts')} · {displayDate(latest.at, locale)} · {t(outcomes[latest.state])}
        </summary>
        <p className="sub">{t('visSkipFailed')}</p>
        {runs.map((row) => (
          <div className="feature-row split" key={row.id}>
            <div>
              <bdi>{row.model}</bdi> · {t(row.scheduled ? 'visRunPlanned' : 'visRunOnce')} ·{' '}
              {amount(row)}
              <div className="sub">{displayDate(row.at, locale)}</div>
            </div>
            <div className="feature-row">
              {row.reconcilable && (
                <Button disabled={busy} onClick={() => onReconcile(row.id)}>
                  {t('visReconcile')}
                </Button>
              )}
              {row.answer ? (
                <Button variant="link" onClick={() => inspect(row)}>
                  {t('visRunRead')}
                </Button>
              ) : (
                <Badge tone={row.state === 'running' ? 'blue' : 'amber'}>{t(outcomes[row.state])}</Badge>
              )}
            </div>
          </div>
        ))}
      </details>
      {detail?.answer && (
        <ReadAnswer
          id={detail.answer}
          localRun={detail.scheduled ? 'scheduled' : 'once'}
          question={question}
          close={() => inspect(undefined)}
        />
      )}
    </>
  )
}

function offerLabel(offer: VisibilityOffer, locale: 'de' | 'en') {
  const price = euro(offer.externalMaximumCents ?? offer.maximumCents, locale)
  return `${offer.label} · ${offer.model} · ${offer.paid ? 'max. ' : ''}${price}`
}

function useRunQuote(offer: VisibilityOffer | null) {
  const [quote, price] = useState<VisibilityQuote>()
  const expired = useExpired(quote?.approval.expiresAt ?? 0)
  const affordable = !offer?.paid || quote?.affordable === true
  const stale = offer?.paid && (expired || quote?.lines[0]?.profile !== offer.profile)
  return { quote, price, expired, affordable, stale }
}

function RunPanel({ state, question }: { state: VisibilityState; question: Question }) {
  const { t, client, locale } = usePage()
  const { wallet, quotas } = state
  const offers = state.offers.filter(isLive)
  // Single plans from before. An ended one says nothing about the schedule of the website.
  const plans = state.plans.filter((plan) => plan.remaining > 0)
  const [selectedProvider, setProvider] = useState<VisibilityProvider | ''>('')
  const offer = offers.find((o) => o.provider === selectedProvider) ?? offers[0] ?? null
  const command = useCommand()
  const [asking, confirming] = useState(false)
  const [schedulePage, setup] = useState<VisibilitySchedulePage>()
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const { quote, price, expired, affordable, stale } = useRunQuote(offer)
  const [issue, report] = useState<VisibilityState['issue']>()
  const busy = command.pending || command.retryable
  const runningSameProvider = state.runs.some(
    (r) =>
      (r.state === 'running' || r.state === 'unresolved') && (!offer || r.provider === offer.provider),
  )
  const close = () => confirming(false)

  if (!offers.length && !plans.length && !state.runs.length)
    return state.canBuy ? <span className="sub">{t('visLocalOff')}</span> : null

  const send = (input: VisibilityAction) => {
    report(undefined)
    command.run(
      async () => {
        const reply = await client.visibilityRuns(input)
        if (reply.workspaceId !== state.workspaceId || reply.prompt !== question.id)
          throw new RequestError('proxy')
        return reply
      },
      (reply) => {
        report(reply.issue)
        setRequestId(crypto.randomUUID())
        close()
      },
    )
  }

  const target = { prompt: question.id, version: question.version }
  const direct = offer?.payer === 'operator'
  const perRunCents = offer?.externalMaximumCents ?? offer?.maximumCents ?? 0

  function ask() {
    if (!offer) return
    price(undefined)
    if (!offer.paid) {
      setRequestId(crypto.randomUUID())
      confirming(true)
      return
    }
    command.run(
      async () => {
        const reply = await client.visibilityRuns({
          action: 'quote',
          target: { ...target, provider: offer.provider, action: 'run' },
        })
        if (
          reply.workspaceId !== state.workspaceId ||
          reply.prompt !== question.id ||
          reply.version !== question.version ||
          !reply.quote ||
          reply.quote.lines[0]?.profile !== offer.profile
        )
          throw new RequestError('conflict')
        return reply.quote
      },
      (preview) => {
        price(preview)
        confirming(true)
      },
    )
  }

  // One schedule covers the whole website. The window opens with this question chosen.
  function plan() {
    command.run(async () => {
      const page = await client.visibilitySchedule()
      if (page.workspaceId !== state.workspaceId) throw new RequestError('proxy')
      return page
    }, setup)
  }

  function confirm() {
    if (!offer || !asking || stale || !affordable) return
    send({
      ...target,
      action: 'run',
      provider: offer.provider,
      profile: offer.profile,
      maximumCents: offer.maximumCents,
      priceVersion: quote?.priceVersion ?? offer.priceVersion,
      approval: quote?.approval,
      confirmed: true,
      request: quote?.approval.request ?? requestId,
    })
  }

  function renderConfirmation() {
    return (
      asking &&
      offer &&
      state.canBuy && (
        <Dialog
          title={t('visRunNow')}
          closeLabel={t('close')}
          close={() => {
            if (!command.pending) {
              command.clear()
              close()
            }
          }}
        >
          <div className="stack">
            <strong className="data-heading">{question.body.text}</strong>
            <span>
              {new Intl.DisplayNames(locale, { type: 'region' }).of(question.body.market)} ·{' '}
              {new Intl.DisplayNames(locale, { type: 'language' }).of(question.body.language)} ·{' '}
              <bdi>{offer.model}</bdi>{' '}
              <Badge tone={offer.webSearch ? 'teal' : 'amber'}>
                {t(offer.webSearch ? 'visWebSearchOn' : 'visWebSearchOff')}
              </Badge>
            </span>
            {offer.paid && (
              <dl className="details">
                <dt>{t('visProviderLabel')}</dt>
                <dd>1 × {offer.label}</dd>
                {quote && (
                  <>
                    <dt>{t('validUntil')}</dt>
                    <dd>{displayDate(quote.approval.expiresAt, locale)}</dd>
                  </>
                )}
                {offer.unitFeeUsd && (
                  <>
                    <dt>{t('visUnitFee')}</dt>
                    <dd>{unitPrice(offer.unitFeeUsd, locale)}</dd>
                  </>
                )}
                {offer.estimatedUsd && (
                  <>
                    <dt>{t('visEstimateUsd')}</dt>
                    <dd>{usd(offer.estimatedUsd, locale)}</dd>
                  </>
                )}
                {offer.eurPerUsd && (
                  <>
                    <dt>{t('visFxRate')}</dt>
                    <dd>1 USD = {decimal(offer.eurPerUsd, locale)} EUR</dd>
                  </>
                )}
                <dt>{t('visMaxTotal')}</dt>
                <dd>
                  <strong>{euro(perRunCents, locale)}</strong>
                </dd>
                {direct ? (
                  <>
                    <dt>{t('odBilling')}</dt>
                    <dd>{t(directPayer([offer]))}</dd>
                  </>
                ) : (
                  <>
                    <dt>{t('visAvailableBalance')}</dt>
                    <dd>{euro(quote?.availableCents ?? wallet.availableCents, locale)}</dd>
                    {wallet.limitRemainingCents !== null && (
                      <>
                        <dt>{t('visLimitRemaining')}</dt>
                        <dd>{euro(wallet.limitRemainingCents, locale)}</dd>
                      </>
                    )}
                  </>
                )}
              </dl>
            )}
            <span>{t('visRunConsent', { tokens: offer.outputTokens })}</span>
            <span className="sub">
              {t(offer.via === 'connect' ? 'cnBudgetNote' : direct ? 'odBudgetNote' : 'visRunLimits')}
            </span>
            {quote && expired && <Notice tone="amber" title={t('visQuoteExpired')} />}
            {quote && !affordable && (
              <OwnLimit
                needed={perRunCents}
                available={Math.min(quote.availableCents, quote.limitRemainingCents ?? Infinity)}
              >
                <Notice
                  tone="amber"
                  title={t(
                    quote.availableCents < quote.totalMaximumCents
                      ? 'visRunBalance'
                      : 'visRunBudgetLimit',
                  )}
                />
              </OwnLimit>
            )}
            {command.problemIn(close)}
            {!command.saleClosed && (
              <div className="actions end">
                <Button
                  variant="primary"
                  icon={command.pending ? 'loading' : 'check'}
                  disabled={busy || !affordable || stale}
                  onClick={confirm}
                >
                  {offer.paid
                    ? t('visRunConfirmPaid', { amount: euro(perRunCents, locale) })
                    : t('visRunConfirm')}
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )
    )
  }

  return (
    <Panel
      title={offer?.provider === 'local' && offers.length === 1 ? t('visLocalModel') : t('visProviders')}
    >
      <div className="feature-pad stack compact">
        {offer ? (
          <div className="feature-row split">
            <div className="stack compact">
              {offers.length > 1 ? (
                <Select
                  label={t('visProviderLabel')}
                  value={offer.provider}
                  disabled={busy}
                  change={setProvider}
                  options={offers.map((item) => ({
                    value: item.provider,
                    label: offerLabel(item, locale),
                  }))}
                />
              ) : (
                <strong>
                  <bdi>{offer.model}</bdi>
                </strong>
              )}
              <div className="sub">
                {t('visQuotaSummary', {
                  used: quotas.trackedPromptsUsed,
                  limit: quotas.trackedPromptsLimit,
                  answers: quotas.answersPerRunLimit,
                })}
                {offer.paid &&
                  (direct
                    ? ` · ${t(directPayer([offer]))}`
                    : ` · ${t('visAvailableBalance')}: ${euro(wallet.availableCents, locale)}`)}
              </div>
            </div>
            {state.canBuy && (
              <div className="feature-row">
                <Button icon="bot" disabled={busy || runningSameProvider} onClick={ask}>
                  {t('visRunNow')}
                </Button>
                {state.canManage && question.body.tracked && (
                  <Button disabled={busy} aria-haspopup="dialog" onClick={plan}>
                    {t('visRunSchedule')}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          <span className="sub">{t('visLocalOff')}</span>
        )}
        {state.canManage && offer && !question.body.tracked && (
          <span className="sub">{t('visTrackToPlan')}</span>
        )}
        {plans.map((plan) => (
          <div className="feature-row split" key={plan.provider}>
            {plan.active && plan.nextAt ? (
              <div>
                <strong>
                  <bdi>{plan.model}</bdi> · {t(plan.days === 1 ? 'visEveryDay' : 'visEveryWeek')}
                </strong>{' '}
                · {t('visPlanLeft', { count: plan.remaining })}
                {plan.maximumCents > 0 && ` · max. ${euro(plan.maximumCents, locale)}`}
                <div className="sub">{t('visNextRun', { date: displayDate(plan.nextAt, locale) })}</div>
              </div>
            ) : (
              <span className="sub">{t('visConsentExpired', { model: plan.model })}</span>
            )}
            {state.canManage && (
              <Button
                disabled={busy}
                onClick={() =>
                  send({
                    ...target,
                    action: 'pause',
                    previous: plan.version,
                    provider: plan.provider,
                  })
                }
              >
                {t('visPausePlan')}
              </Button>
            )}
          </div>
        ))}
        {issue && <Notice tone="amber" title={t(issueKey(issue))} />}
        {!asking && command.problem}
        <Attempts
          runs={state.runs}
          question={question}
          busy={busy}
          onReconcile={(runId) => send({ action: 'reconcile', prompt: question.id, runId })}
        />
      </div>
      {renderConfirmation()}
      {schedulePage && (
        <ScheduleSetup page={schedulePage} prompt={question.id} close={() => setup(undefined)} />
      )}
    </Panel>
  )
}

export function VisibilityRuns({ question }: { question: Question }) {
  const { site, client } = usePage()
  const result = useSiteQuery(['visibility-runs', question.id], async (signal) => {
    const state = await client.visibilityRuns({ action: 'status', prompt: question.id }, signal)
    if (
      state.workspaceId !== site.workspaceId ||
      state.prompt !== question.id ||
      state.version !== question.version
    )
      throw new RequestError('proxy')
    return state
  })
  return (
    <ResultPanel query={result}>{(state) => <RunPanel state={state} question={question} />}</ResultPanel>
  )
}
