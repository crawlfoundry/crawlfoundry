import './evaluation-purchase.css'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueries, type UseQueryResult } from '@tanstack/react-query'
import { Button, Dialog, Loading, Notice, type SymbolName } from '@crawlfoundry/ui'
import type { AskEvaluation, EvaluationQuote } from '@crawlfoundry/contracts/evaluations'
import { errorLabel, missingSource } from './api.ts'
import { usePage } from './context.ts'
import { joinQuotes, type JoinedQuote } from './evaluation-quotes.ts'
import { dayText, useEvaluations } from './evaluations-api.ts'
import { ProblemReference, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { euro, shortPrice, usd } from './order-money.tsx'
import { itemText } from './program-budget.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

// A preview is free but freezes an offer for a few minutes, so it is asked for once per request
// and again only when it expired.
function useQuotes(asks: readonly AskEvaluation[]) {
  const { site, generation } = usePage()
  const api = useEvaluations()
  // One answer for all of them, and the same one as long as nothing arrives.
  const combine = useCallback((results: UseQueryResult<EvaluationQuote>[]) => {
    const quotes = results.flatMap(({ data, isFetching, isError }) =>
      data && !isFetching && !isError ? [data] : [],
    )
    return {
      error: results.find(({ isError, isFetching }) => isError && !isFetching)?.error,
      quote: results.length > 0 && quotes.length === results.length ? joinQuotes(quotes) : undefined,
      refetch: () => Promise.all(results.map((result) => result.refetch())),
    }
  }, [])
  return useQueries({
    queries: asks.map((ask) => ({
      queryKey: ['evaluation-quote', generation, site.workspaceId, site.accessRevision, ask],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.quote(ask, signal),
      ...{ staleTime: Infinity, gcTime: 0, retry: false },
      ...{ refetchOnWindowFocus: false, refetchOnReconnect: false },
    })),
    combine,
  })
}
type Offer = NonNullable<JoinedQuote['offer']>
type Ask = AskEvaluation | readonly AskEvaluation[] | null

// The request once nobody changed it for a moment, so a row of clicks asks for one price.
function useSettled(ask: Ask, wait: number) {
  const text = JSON.stringify(ask)
  const [settled, settle] = useState(text)
  useEffect(() => {
    if (text === settled) return
    const timer = window.setTimeout(() => settle(text), wait)
    return () => window.clearTimeout(timer)
  }, [text, settled, wait])
  return text === settled
}

function Price({
  quote,
  offer,
  icon,
  title,
  detail,
  close,
}: {
  quote: JoinedQuote
  offer: Offer
  icon: SymbolName
  title: string
  detail: string
  close: () => void
}) {
  const page = usePage()
  const { t, locale, site, data } = page
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const own = offer.usd !== null
  const { oldest, count } = quote.reused
  const rest = euro(quote.availableCents ?? 0, locale)
  return (
    <>
      <PurchasePreview
        icon={icon}
        title={title}
        detail={detail}
        total={euro(offer.maximumCents, locale)}
        totalLabel={t('ppAtMost')}
        currency={own ? 'USD' : 'EUR'}
        lines={offer.lines.map(({ item, fee, quantity, unitPrice, amount }) => ({
          label: fee ? t('evFee', { item: itemText(t, item) }) : itemText(t, item),
          quantity,
          unit: unitPrice,
          amount: own ? usd(amount, locale) : shortPrice(amount, locale, 'EUR'),
        }))}
        reused={
          count > 0 && oldest !== null
            ? { label: t('evReused', { count, date: dayText(oldest, locale) }) }
            : undefined
        }
        payer={own ? t('ppOwnAccess') : t('ppBalanceOf', { name: payer?.name ?? '' })}
        available={quote.availableCents}
        supplier={
          offer.usd
            ? {
                maximumUsd: offer.usd.total,
                budget: { eurPerUsd: offer.usd.rate, maximumCents: offer.maximumCents },
              }
            : undefined
        }
        expiresAt={offer.expiresAt}
        blocked={offer.blocked !== null}
        note={[quote.running > 0 && t('evPartOnWay'), t('evBilled')].filter(Boolean).join(' ')}
      />
      {offer.blocked && (
        <OwnLimit needed={offer.maximumCents} available={quote.availableCents} close={close}>
          <Notice
            tone="amber"
            icon="wallet"
            title={t(offer.blocked === 'balance' ? 'lvNoBalance' : 'lvNoLimit', { rest })}
            action={
              offer.blocked === 'balance' &&
              payer && <TopUpButton {...page} view={{ organization: payer }} variant="primary" />
            }
          />
        </OwnLimit>
      )}
    </>
  )
}

// No price: nobody set up the data here, or the answer failed.
function Refused({ error, retry }: { error: unknown; retry: () => void }) {
  const { t, data, href, go } = usePage()
  if (!missingSource(error))
    return (
      <Notice
        alert
        tone="red"
        title={t(errorLabel(error))}
        description={<ProblemReference error={error} />}
        action={<Button onClick={retry}>{t('retry')}</Button>}
      />
    )
  const operator = !!data.directory?.operator
  return (
    <Notice
      tone="amber"
      icon="plug"
      title={t('kdUnavailableLine')}
      description={t(operator ? 'kdSetupOperator' : 'kdSetupOthers')}
      action={
        operator && (
          <Button href={href('/betreiber')} onClick={() => go('/betreiber')}>
            {t('kdSetupOpen')}
          </Button>
        )
      }
    />
  )
}

// The one window that buys market data outside of a research: what is asked for on top, its
// price below and one button that names the amount.
export function EvaluationDialog({
  title,
  icon,
  ask,
  subject,
  detail,
  children,
  aside,
  missing,
  free,
  close,
  bought,
}: {
  title: string
  icon: SymbolName
  // Null while something is missing. Several kinds of data have one price and one button.
  ask: Ask
  // What the amount is for, such as "3 search trends".
  subject: string
  detail: string
  // The fields of the request.
  children?: ReactNode
  // Fields beside the price. The window gets two columns, children on the left.
  aside?: ReactNode
  // What else is possible while every value is still fresh.
  free?: { label: string; hint: string; run: () => Promise<unknown>; done: () => void } | undefined
  // Why there is no price yet. Without it a general sentence.
  missing?: string | undefined
  // Also called once everything is bought.
  close: () => void
  bought: (orderId: string) => void
}) {
  const { t, locale } = usePage()
  const api = useEvaluations()
  const [again, setAgain] = useState<string>()
  const asked = JSON.stringify(ask)
  const fresh = again === asked
  const several = Array.isArray(ask)
  const asks: readonly AskEvaluation[] = ask === null ? [] : 'kind' in ask ? [ask] : ask
  const settled = useSettled(ask, aside || several ? 500 : 0)
  const query = useQuotes(!settled ? [] : fresh ? asks.map((one) => ({ ...one, fresh: true })) : asks)
  const command = useCommand('evaluation')
  const quote = settled && !query.error ? query.quote : undefined
  const offer = quote?.offer
  const expired = useExpired(offer?.expiresAt ?? Infinity) && !!offer
  // A refused offer is used up. The same button would only fail again.
  const [refused, refuse] = useState<string>()
  if (offer && command.error && !command.retryable && refused !== quote.id) refuse(quote.id)
  // The same key for a repeated answer, so nothing is bought twice.
  const keys = useRef(new Map<string, string>())
  const keyOf = (id: string) => {
    const key = keys.current.get(id) ?? crypto.randomUUID()
    keys.current.set(id, key)
    return key
  }
  const renew = () => {
    command.clear()
    query.refetch().catch(() => undefined)
  }
  function result() {
    if (!ask) return <p className="sub ev-first">{missing ?? t('evFirst')}</p>
    if (settled && query.error) return <Refused error={query.error} retry={renew} />
    if (!quote) return <Loading label={t('loading')} />
    if (offer) return <Price {...{ quote, offer, icon, detail, close }} title={subject} />
    if (quote.running) return <Notice icon="clock" title={t('evOnWay')} description={t('evOnWayHint')} />
    return (
      <Notice
        icon="done"
        title={t('evCurrent')}
        description={
          free?.hint ?? t('evCurrentHint', { date: dayText(quote.reused.oldest ?? Date.now(), locale) })
        }
        action={
          <Button icon="refresh" onClick={() => setAgain(asked)}>
            {t('evAgain')}
          </Button>
        }
      />
    )
  }
  const nothing = !!quote && !offer
  return (
    <Dialog title={title} closeLabel={t('close')} close={close}>
      <div className={'kd-buy ev-buy' + (aside ? ' ev-wide' : '')}>
        <div className="kd-buy-body">
          {aside ? <div className="ev-main">{children}</div> : children}
          <div className="ev-side">
            {aside}
            <div className="ev-price" aria-live="polite">
              {result()}
            </div>
            {command.problemIn(close)}
          </div>
        </div>
        <div className="actions end">
          <Button onClick={close}>{t(nothing ? 'close' : 'cancel')}</Button>
          {nothing && free && !quote.running && (
            <Button
              variant="primary"
              icon={command.pending ? 'loading' : 'bookmark'}
              disabled={command.pending}
              onClick={() => command.run(free.run, free.done)}
            >
              {free.label}
            </Button>
          )}
          {!nothing &&
            (offer && (expired || refused === quote.id) ? (
              <Button variant="primary" icon="refresh" onClick={renew}>
                {t('ppRenew')}
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={command.pending ? 'loading' : 'download'}
                disabled={!offer || offer.blocked !== null || command.pending}
                onClick={() => {
                  if (!offer) return
                  command.run(async () => {
                    for (const { kind, offer: one } of quote.offers) {
                      const { id, maximumCents, priceVersion } = one
                      const consent = { id, maximumCents, priceVersion, confirmed: true } as const
                      // At once, so the first one is followed even if the next one fails.
                      bought((await api.buy({ kind, ...consent }, keyOf(id))).id)
                    }
                    return true
                  }, close)
                }}
              >
                {offer ? t('evBuy', { price: euro(offer.maximumCents, locale) }) : t('evLoad')}
              </Button>
            ))}
        </div>
      </div>
    </Dialog>
  )
}
