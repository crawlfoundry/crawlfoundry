import './evaluation-purchase.css'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueries, type UseQueryResult } from '@tanstack/react-query'
import { Button, Loading, Notice, StepDialog, type DialogStep, type SymbolName } from '@crawlfoundry/ui'
import type { AskEvaluation, EvaluationQuote } from '@crawlfoundry/contracts/evaluations'
import { errorLabel, missingSource } from './api.ts'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { joinQuotes, type JoinedQuote } from './evaluation-quotes.ts'
import { dayText, useEvaluations } from './evaluations-api.ts'
import { ProblemReference, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { itemText } from './program-budget.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { PriceShort } from './price-short.tsx'
import { useNarrow } from './window-frame.tsx'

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
}: {
  quote: JoinedQuote
  offer: Offer
  icon: SymbolName
  title: string
  detail: string
}) {
  const { t, locale, site, data } = usePage()
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const own = offer.usd !== null
  const { oldest, count } = quote.reused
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
          ...(own ? { usd: amount } : { eur: amount }),
        }))}
        cents={offer.maximumCents}
        reused={
          count > 0 && oldest !== null
            ? { label: t('evReused', { count, date: dayText(oldest, locale) }) }
            : undefined
        }
        payer={payerText(t, quote.payer, payer?.name ?? '')}
        available={quote.availableCents}
        limit={offer.limit}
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

// The one window that buys market data outside of a research: what is asked for, its price and
// one button that names the amount. A list to choose from has a step of its own.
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
  // Fields beside the price. Children are a list then and come one step before.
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
    if (offer) return <Price {...{ quote, offer, icon, detail }} title={subject} />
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
  const stale = !!offer && (expired || refused === quote.id)
  const box = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(box, 620)
  // Why the price cannot be paid. It stands below the fields where they are beside the price.
  const short = ask && quote && offer && (
    <PriceShort offer={offer} available={quote.availableCents} raised={renew} close={close} />
  )
  const beside = !!aside && !narrow
  const price = (
    <div className="ev-side">
      <div className="ev-price" aria-live="polite">
        {result()}
        {!beside && short}
      </div>
      {command.problemIn(close)}
    </div>
  )
  const steps: DialogStep[] = !aside
    ? [
        {
          id: 'price',
          label: t('evStepPrice'),
          content: (
            <>
              {children}
              {price}
            </>
          ),
        },
      ]
    : [
        { id: 'choice', label: t('evStepChoice'), content: <div ref={box}>{children}</div> },
        // On a phone the fields and the price do not fit below each other.
        ...(narrow
          ? [
              {
                id: 'options',
                label: t('evStepOptions'),
                content: <div className="ev-aside">{aside}</div>,
              },
            ]
          : []),
        {
          id: 'price',
          label: t('evStepPrice'),
          content: narrow ? (
            price
          ) : (
            <div className="ev-both">
              <div className="ev-aside">
                {aside}
                {short}
              </div>
              {price}
            </div>
          ),
        },
      ]
  function finish() {
    if (nothing)
      return free && !quote.running
        ? { label: free.label, icon: 'bookmark' as const, run: () => command.run(free.run, free.done) }
        : { label: t('close'), quiet: true, run: close }
    if (stale) return { label: t('ppRenew'), icon: 'refresh' as const, run: renew }
    return {
      label: offer ? t('evBuy', { price: euro(offer.maximumCents, locale) }) : t('evLoad'),
      icon: 'download' as const,
      ready: !!offer && offer.blocked === null,
      quiet: !!offer?.blocked,
      run: () => {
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
      },
    }
  }
  return (
    <StepDialog
      title={title}
      closeLabel={t('close')}
      close={close}
      busy={command.pending}
      steps={steps}
      finish={finish()}
    />
  )
}
