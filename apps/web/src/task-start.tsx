import { useState } from 'react'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { StartQuote } from '@crawlfoundry/contracts/agents'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import { useAgentCommands, useAgentModels, useAgents } from './action-api.ts'
import { modelName } from './agent-models.tsx'
import { AgentProblem } from './agent-problem.tsx'
import { refusedState, stateText, type AgentState } from './agent-reasons.ts'
import { AgentStateNotice, useAgentState } from './agent-state.tsx'
import { agentName, euro, when } from './agents-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { decimal } from './order-money.tsx'

// A value may carry a detail for its tooltip.
type Row = [label: Label, value: string, detail?: string]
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

// The price is asked once per opened window and never starts anything. The key belongs to the
// shown price: a repeated confirmation keeps it, a new price gets a new one.
function useOffer(packageId: PackageId) {
  const commands = useAgentCommands()
  const quote = useSiteQuery(['start-quote', packageId], () => commands.quote(packageId))
  const start = useCommand('start')
  const [key, renew] = useState(() => crypto.randomUUID())
  const offer: StartQuote | undefined = quote.isError ? undefined : quote.data
  const terms = offer?.direct ?? offer?.connect
  const expired = useExpired(terms?.expiresAt ?? Number.MAX_SAFE_INTEGER)
  const team = useAgentState()
  const lost = unclear(start.error)
  // The first of them keeps the start back, and it is known before anybody confirms.
  const state: AgentState | undefined =
    refusedState(quote.error) ??
    refusedState(start.error) ??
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
    error: quote.error ?? start.error,
    refused: !!refusedState(quote.error) || !!refusedState(start.error),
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
  const { t } = usePage()
  const { offer, start, state, lost, waiting, loading, error, refused, price, confirm } =
    useOffer(packageId)
  const renewing = state && 'fix' in stateText(state.reason) && loading
  return (
    <Dialog title={t('acStartTitle')} closeLabel={t('close')} close={() => !start.busy && close()}>
      <div className="stack ac-start">
        <p className="sub">{title}</p>
        {/* What stands in the way comes before the price it would cost. */}
        {state ? (
          !renewing && (
            <AgentStateNotice
              state={state}
              {...(refused && { error })}
              task={{ packageId, title }}
              act={{ price, start: price }}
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
        {offer && !offer.reason ? (
          <Offer offer={offer} ready={!state && !lost} />
        ) : (
          loading && <p className="sub">{t('loading')}</p>
        )}
        <div className="actions end">
          <Button disabled={start.busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={start.busy ? 'loading' : 'play'}
            disabled={!offer || !!state || lost || loading || start.busy}
            onClick={() =>
              confirm(() => {
                close()
                done?.()
              })
            }
          >
            {t('acStartNow')}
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
  if (terms) {
    // The name takes the place kept for it as soon as the list is here.
    const model = models.isPending ? '' : modelName(models.data?.models, terms.model)
    rows.push([offer.direct ? 'acOwnModel' : 'agModel', model, terms.model])
  }
  if (planned) rows.push(['acPlannedStart', t('acSkipped', { time: planned })])
  rows.push(['acCostRow', t('acRunUpTo', { price: euro(locale, offer.maximumCents) })])
  return (
    <>
      {ready && (
        <p>{t(planned ? 'acStartText' : 'acStartTextNow', { agent: name, time: planned ?? '' })}</p>
      )}
      <div className="stack compact">
        <Rows rows={rows} />
        {offer.direct && (
          <p className="sub">
            {t('acOwnRate', {
              input: decimal(offer.direct.inputUsdPer1M, locale),
              output: decimal(offer.direct.outputUsdPer1M, locale),
              rate: decimal(offer.direct.eurPerUsd, locale),
              until: when(t, locale, offer.direct.expiresAt),
            })}
          </p>
        )}
        {offer.connect?.rates && (
          <p className="sub">
            {t('acConnectPrices', {
              input: decimal(offer.connect.rates.inputUsdPer1M, locale),
              output: decimal(offer.connect.rates.outputUsdPer1M, locale),
              rate: decimal(offer.connect.rates.eurPerUsd, locale),
            })}
          </p>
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
