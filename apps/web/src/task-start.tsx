import { useState, type ReactNode } from 'react'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { StartQuote } from '@crawlfoundry/contracts/agents'
import { Button, Dialog, Notice, SourcedValue } from '@crawlfoundry/ui'
import { useAgentCommands, useAgentModels, useAgents } from './action-api.ts'
import { modelName } from './agent-models.tsx'
import { AgentProblem } from './agent-problem.tsx'
import { refusedState, stateText, type AgentState } from './agent-reasons.ts'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { agentName, euro, when } from './agents-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ProblemReference, useCommand, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { decimal, euroOf, unitPrice } from './order-money.tsx'

// A value may carry a detail for its tooltip.
type Row = [label: Label, value: ReactNode, detail?: string]
function Rows({ rows }: { rows: Row[] }) {
  const { t } = usePage()
  return (
    <dl className="ac-rows">
      {rows.map(([label, value, detail]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>
            <span title={detail}>{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

// The answer to the confirmation got lost, so the start may have arrived.
const unclear = (error: unknown) =>
  error instanceof RequestError && ['network', 'proxy', 'unavailable'].includes(error.code)

function startRefusal(error: unknown): AgentState | undefined {
  if (error instanceof RequestError) {
    if (error.reason === 'sale_closed') return { reason: 'cloud_unreleased' }
    if (error.reason === 'insufficient_funds') return { reason: 'wallet_balance' }
    if (error.code === 'forbidden' && !error.reason) return { reason: 'start_forbidden' }
  }
  return refusedState(error)
}

// The price is asked once per opened window and never starts anything. The key belongs to the
// shown price: a repeated confirmation keeps it, a new price gets a new one.
function useOffer(packageId: PackageId) {
  const commands = useAgentCommands()
  const quote = useSiteQuery(['start-quote', packageId], () => commands.quote(packageId))
  const start = useCommand('start')
  const [key, renew] = useState(() => crypto.randomUUID())
  const offer: StartQuote | undefined = quote.isError ? undefined : quote.data
  const terms = offer?.wallet ?? offer?.direct ?? offer?.connect
  const expired = useExpired(terms?.expiresAt ?? Number.MAX_SAFE_INTEGER)
  const team = useAgentState()
  const lost = unclear(start.error)
  const error = quote.error ?? start.error
  const refusal = startRefusal(error)
  const daily = error instanceof RequestError && error.reason === 'ai_day'
  // The first of them keeps the start back, and it is known before anybody confirms.
  const state: AgentState | undefined =
    (refusal?.reason === 'cloud_unreleased' && team.state?.reason.startsWith('service_')
      ? team.state
      : refusal) ??
    (offer?.reason ? { reason: offer.reason, agentId: offer.agentId } : undefined) ??
    // A repeated confirmation asks for the start of before, whose price was still valid.
    (expired && !start.busy && !lost ? { reason: 'preview_expired' } : undefined) ??
    // The preview answers for its own agent. Of the team only what stops everybody counts.
    (offer && team.state?.agentId ? undefined : team.state)
  return {
    offer,
    start,
    state,
    lost,
    waiting: team.waiting,
    loading: quote.isFetching || team.checking,
    error,
    daily,
    refused: !!refusal,
    price: () => {
      start.dismiss()
      renew(crypto.randomUUID())
      quote.refetch().catch(() => undefined)
    },
    confirm: (done: () => void) => offer && start.run(() => commands.start(packageId, key, offer), done),
  }
}

export function StartNow({
  packageId,
  title,
  close,
  done,
}: {
  packageId: PackageId
  title: string
  close: () => void
  // After the start, where the page behind does not show the run itself.
  done?: () => void
}) {
  const { t, locale } = usePage()
  const [returned, setReturned] = useState(false)
  const { offer, start, state, lost, waiting, loading, error, daily, refused, price, confirm } =
    useOffer(packageId)
  const renewing = state && 'fix' in stateText(state.reason) && loading
  const topUp = {
    open: !returned,
    back: () => {
      setReturned(true)
      price()
    },
  }
  return (
    <Dialog title={t('acStartTitle')} closeLabel={t('close')} close={() => !start.busy && close()}>
      <div className="stack ac-start">
        <p className="sub">{title}</p>
        {/* What stands in the way comes before the price it would cost. */}
        {daily ? (
          <Notice
            tone="amber"
            alert
            title={t('awDayLimit')}
            description={<ProblemReference error={error} />}
          />
        ) : state ? (
          !renewing && (
            <AgentStateNotice
              state={state}
              {...(refused && { error })}
              task={{ packageId, title }}
              act={{ price, start: price }}
              {...(state.reason === 'wallet_balance' && { topUp })}
            />
          )
        ) : lost ? (
          <Notice
            tone="amber"
            alert
            title={t('awUnclear')}
            description={t('awUnclearHint')}
            action={
              <Button icon="refresh" disabled={start.busy} onClick={start.retry}>
                {t('retry')}
              </Button>
            }
          />
        ) : error ? (
          <AgentProblem error={error} retry={price} />
        ) : (
          waiting && (
            <Notice
              tone="blue"
              icon="clock"
              title={t('awServiceBusy')}
              description={t('awServiceBusyThen')}
            />
          )
        )}
        {offer && !offer.reason && !(offer.wallet && (state || error)) ? (
          <Offer offer={offer} ready={!state && !lost} />
        ) : (
          loading && <p className="sub">{t('loading')}</p>
        )}
        <div className="actions end">
          <Button disabled={start.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            review={offer?.maximumCents}
            variant="primary"
            icon={start.busy ? 'loading' : 'play'}
            disabled={!offer || !!state || !!error || loading || start.busy}
            onClick={() => {
              setReturned(false)
              confirm(() => {
                close()
                done?.()
              })
            }}
          >
            {offer?.wallet && !state && !error
              ? t('acWalletStart', { price: euro(locale, offer.maximumCents) })
              : t('acStartNow')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function Offer({ offer, ready }: { offer: StartQuote; ready: boolean }) {
  const { t, locale } = usePage()
  const agent = useAgents().data?.view?.agents.find((row) => row.agentId === offer.agentId)
  const name = agent ? (agent.name ?? t(agentName[agent.type])) : t('agAgent')
  const terms = offer.direct ?? offer.connect
  const models = useAgentModels(!!terms)
  const planned = offer.plannedAt ? when(t, locale, offer.plannedAt) : undefined
  const rows: Row[] = [['acAgentRow', name]]
  const rates = offer.wallet?.rates ?? offer.connect?.rates ?? offer.direct
  const tokenPrice = (value: string, rate: string) =>
    euroOf(value, rate, locale) + ' (' + unitPrice(value, locale) + ')'
  const prices =
    rates &&
    t('acConnectPrices', {
      input: tokenPrice(rates.inputUsdPer1M, rates.eurPerUsd),
      output: tokenPrice(rates.outputUsdPer1M, rates.eurPerUsd),
      rate: decimal(rates.eurPerUsd, locale),
    })
  if (offer.wallet) {
    const { model, markupPercent, expiresAt } = offer.wallet
    rows.push([
      'payer',
      <SourcedValue key="wallet" mark tip={{ title: model, rows: [], note: prices }}>
        {t('orgFunds')}
      </SourcedValue>,
    ])
    return (
      <div className="stack compact">
        <Rows rows={rows} />
        <p>{t('acWalletCost', { price: euro(locale, offer.maximumCents) })}</p>
        <p className="sub">
          {t('acWalletRate', {
            percent: markupPercent,
            budget: euro(locale, offer.availableCents),
            until: when(t, locale, expiresAt),
          })}{' '}
          {t('acWalletZero')}
        </p>
      </div>
    )
  }
  if (terms) {
    // The name takes the place kept for it as soon as the list is here.
    const model = models.isPending ? '' : modelName(models.data?.models, terms.model)
    rows.push([offer.direct ? 'acOwnModel' : 'agModel', model, terms.model])
  }
  if (planned) rows.push(['acPlannedStart', t('acSkipped', { time: planned })])
  const most = t('acRunUpTo', { price: euro(locale, offer.maximumCents) })
  rows.push([
    'acCostRow',
    terms && prices ? (
      <SourcedValue key="cost" mark tip={{ title: terms.model, rows: [], note: prices }}>
        {most}
      </SourcedValue>
    ) : (
      most
    ),
  ])
  return (
    <>
      {ready && (
        <p>{t(planned ? 'acStartText' : 'acStartTextNow', { agent: name, time: planned ?? '' })}</p>
      )}
      <div className="stack compact">
        <Rows rows={rows} />
        {offer.direct && (
          <p className="sub">{t('acOwnRate', { until: when(t, locale, offer.direct.expiresAt) })}</p>
        )}
        {offer.connect && (
          <p className="sub">
            {t('acConnectRate', {
              percent: offer.connect.markupPercent,
              until: when(t, locale, offer.connect.expiresAt),
            })}
          </p>
        )}
      </div>
    </>
  )
}
