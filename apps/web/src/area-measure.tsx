import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Icon, Popover, type SymbolName } from '@crawlfoundry/ui'
import type {
  AreaQuote,
  AreaRunNow,
  AreaRunReport,
  AreaSchedule,
} from '@crawlfoundry/contracts/documents'
import { errorLabel, RequestError } from './api.ts'
import { AreaQuoteView } from './area-quote.tsx'
import { areaAmounts } from './area-quote-data.ts'
import { runFacts, runTitle, startsNow } from './area-run.tsx'
import type { Device } from './area-view.ts'
import { usePage } from './context.ts'
import { ProblemReference, useCommand, useExpired } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { euro, Price } from './order-money.tsx'
import { SpendingRequest, useOwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

export type Choice = { keywords: string[]; devices: Device[] }
const minutes = 60_000
const settling = 350

const clock = (at: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at)

// What is measured of a stored grid right now. Its end brings new figures for the whole page.
export function useGridRun(grid: AreaSchedule | null | undefined) {
  const { client } = usePage()
  const cache = useQueryClient()
  const id = grid?.id
  const query = useSiteQuery(
    ['area-now', { part: id }],
    (signal) => (id ? client.areaNow({ grid: id }, signal) : Promise.reject(new RequestError('proxy'))),
    !!id,
    ({ run }) => run?.open === true,
  )
  const open = query.data?.run?.open === true
  const before = useRef({ id, open })
  useEffect(() => {
    const last = before.current
    before.current = { id, open }
    if (last.id !== id || !last.open || open) return
    cache
      .invalidateQueries({ predicate: ({ queryKey }) => queryKey[5] === 'documents' })
      .catch(() => undefined)
  }, [cache, id, open])
  return query
}

// How the last run ended, whichever is newer: the one of the schedule or one measured right away.
export type EndedRun = AreaRunReport & Partial<Pick<AreaRunNow, 'keywords' | 'finishedAt'>>
export function useEndedRun(
  grid: AreaSchedule | null | undefined,
  run: AreaRunNow | null | undefined,
  enabled: boolean,
): EndedRun | undefined {
  const { client } = usePage()
  const id = grid?.id
  const { data } = useSiteQuery(
    ['documents', { part: 'local-last-run:' + (id ?? '') }],
    (signal) => (id ? client.areaRun(id, signal) : Promise.reject(new RequestError('proxy'))),
    !!id && enabled,
  )
  return [run?.open === false ? run : undefined, data]
    .filter((entry) => entry && entry.state !== 'running' && entry.state !== 'waiting')
    .toSorted((a, b) => (b?.at ?? 0) - (a?.at ?? 0))[0]
}

// Price, payer and offer for exactly this choice, and the one click that accepts it. Every choice
// has its own offer. Going back to one uses it again, because a person holds only so many.
export function useMeasureOffer(grid: AreaSchedule, choice: Choice, enabled: boolean) {
  const { client, generation, site, locale } = usePage()
  const cache = useQueryClient()
  const command = useCommand(grid.id)
  const key = JSON.stringify([grid.id, grid.version, choice])
  const [settled, settle] = useState(key)
  useEffect(() => {
    const timer = window.setTimeout(() => settle(key), settling)
    return () => window.clearTimeout(timer)
  }, [key])
  const scope = ['area-now-price', generation, site.workspaceId, site.accessRevision]
  const query = useQuery({
    queryKey: [...scope, key],
    // What is running or due already cannot be bought a second time, so it has no price.
    enabled:
      enabled && !grid.running && !startsNow(grid) && settled === key && choice.keywords.length > 0,
    // A missing balance is looked up again with every choice.
    staleTime: ({ state }: { state: { data: AreaQuote | undefined } }) =>
      state.data?.reason === 'balance' ? 0 : Infinity,
    gcTime: 5 * minutes,
    retry: false,
    refetchOnReconnect: false,
    // After topping up in another window.
    refetchOnWindowFocus: ({ state }: { state: { data: AreaQuote | undefined } }) =>
      state.data?.reason === 'balance' ? 'always' : false,
    queryFn: () =>
      client.previewAreaNow({
        // The page names the place and shows its grid.
        ...{ id: grid.id, version: grid.version, ...choice, centerConfirmed: true },
      }),
  })
  const quote = query.data
  const expired = useExpired(quote?.validUntil ?? Infinity)
  const amounts =
    quote && areaAmounts(quote, quote.channel === 'connect', locale, undefined, site.eurPerUsd)
  const refresh = () =>
    cache.invalidateQueries({
      predicate: ({ queryKey }) => queryKey[5] === 'area-now' || queryKey[5] === 'documents',
    })
  const error: unknown = command.error ?? (query.isError ? query.error : undefined)
  const state = !choice.keywords.length
    ? 'none'
    : error
      ? 'error'
      : !quote || !amounts
        ? 'pricing'
        : !quote.priced || quote.reason === 'rates' || amounts.run === null
          ? 'unpriced'
          : quote.reason
            ? 'short'
            : expired && !command.busy
              ? 'expired'
              : 'ready'
  return {
    ...({ state, quote, error, busy: command.busy, price: amounts?.run ?? null } as const),
    renew: () => {
      command.dismiss()
      refresh().catch(() => undefined)
      query.refetch().catch(() => undefined)
    },
    // The server checks the shown offer again.
    buy(done?: () => void) {
      if (!quote?.offerId || quote.priceVersion === null) return
      if (quote.maximumCents === null || quote.totalCents === null) return
      const terms = {
        ...{ id: grid.id, version: grid.version, ...choice, offerId: quote.offerId },
        ...{ priceVersion: quote.priceVersion, maximumCents: quote.maximumCents },
        ...{ totalCents: quote.totalCents, externalUsd: quote.externalUsd },
        ...{ totalExternalUsd: quote.totalExternalUsd, confirmed: true as const },
      }
      command.run(async () => {
        try {
          await client.measureArea(terms)
        } finally {
          // An answer that got lost shows here as well, so nobody buys twice.
          cache.removeQueries({ queryKey: scope })
          await refresh()
        }
      }, done)
    },
  }
}
type MeasureOffer = ReturnType<typeof useMeasureOffer>

// Quantity, unit price, payer, balance and validity behind one word.
export function PriceDetails({
  grid,
  quote,
  face,
}: {
  grid: Pick<AreaSchedule, 'config'>
  quote: AreaQuote
  face: ReactNode
}) {
  const { t } = usePage()
  const { config } = grid
  return (
    <Popover
      label={t('lrPriceDetails')}
      look="lr-price"
      face={
        <>
          {face}
          <Icon name="info" />
        </>
      }
    >
      <div className="lr-price-details">
        <AreaQuoteView
          quote={quote}
          icon="place"
          title={config.business?.name ?? config.location}
          detail={t('lrLookups', { count: quote.unitCount })}
        />
      </div>
    </Popover>
  )
}

// The price on the left, the one button beside it. Every state keeps the same place.
export function MeasureNow({
  grid,
  offer,
  label,
  done,
  beside,
}: {
  grid: AreaSchedule
  offer: MeasureOffer
  label: string
  done?: (() => void) | undefined
  // Further choices at the button.
  beside?: ReactNode
}) {
  const { t } = usePage()
  const { state, quote } = offer
  if (state === 'error' || state === 'unpriced' || state === 'expired')
    return (
      <Say
        icon={state === 'expired' ? 'clock' : 'warning'}
        text={
          state === 'error' ? (
            <Refusal priced error={offer.error} />
          ) : (
            t(state === 'expired' ? 'lrExpired' : 'lrUnpriced')
          )
        }
      >
        <Button icon="refresh" onClick={offer.renew}>
          {t('lrRenew')}
        </Button>
      </Say>
    )
  if (state === 'short' && quote) return <Short quote={quote} />
  const ready = state === 'ready' && quote
  return (
    <div className="lr-priced">
      {ready ? (
        <PriceDetails grid={grid} quote={quote} face={t('lrAtMost', { price: offer.price ?? '' })} />
      ) : (
        <span className="lr-price sub">{t(state === 'none' ? 'lrNothingChosen' : 'lrPricing')}</span>
      )}
      <span className="lr-split">
        <Button
          review={offer.price ?? undefined}
          variant="primary"
          icon={offer.busy ? 'loading' : 'refresh'}
          disabled={!ready || offer.busy}
          onClick={() => offer.buy(done)}
        >
          {label}
        </Button>
        {beside}
      </span>
    </div>
  )
}

function Say({ icon, text, children }: { icon: SymbolName; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="lr-priced">
      <span className="lr-say" role="status">
        <Icon name={icon} />
        <span>{text}</span>
      </span>
      {children}
    </div>
  )
}

// `priced`: a new price is one click away. Everything else is opened again.
export function Refusal({ error, priced = false }: { error: unknown; priced?: boolean }) {
  const { t } = usePage()
  const changed = error instanceof RequestError && error.code === 'conflict'
  return (
    <>
      {t(changed ? (priced ? 'lrChanged' : 'lrChangedHere') : errorLabel(error))}{' '}
      <ProblemReference error={error} />
    </>
  )
}

// Money is missing: what is there, what is needed and the way to it.
function useShortfall(quote: AreaQuote) {
  const { t, locale, site } = usePage()
  const amounts = areaAmounts(quote, quote.channel === 'connect', locale, undefined, site.eurPerUsd)
  const needed = quote.availability?.budget?.maximumCents ?? quote.maximumCents ?? undefined
  const limit = useOwnLimit({ needed, available: quote.availability?.availableCents })
  if (limit) return { limit, title: t(limit.limited ? 'spShort' : 'spNone'), note: limit.change }
  return {
    limit,
    title: t('lrShort'),
    note:
      quote.availability?.availableCents == null
        ? t('buHidden')
        : t('lrShortNote', {
            rest: euro(quote.availability.availableCents, locale),
            price: amounts.run ?? '–',
          }),
  }
}
export function MoreMoney({
  quote,
  variant = 'primary',
}: {
  quote: AreaQuote
  variant?: 'primary' | 'plain'
}) {
  const page = usePage()
  const { site, data, t } = page
  const { limit } = useShortfall(quote)
  const cache = useQueryClient()
  const [asking, ask] = useState(false)
  if (limit)
    return (
      limit.name &&
      (!limit.own.request || asking) && (
        <>
          <Button className="tm-ask" onClick={() => ask(true)}>
            {t('rqAsk', { name: limit.name })}
          </Button>
          {asking && (
            <SpendingRequest
              organization={limit.organization}
              needed={quote.maximumCents ?? undefined}
              close={() => ask(false)}
            />
          )}
        </>
      )
    )
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  return (
    payer && (
      <TopUpButton
        {...page}
        view={{ organization: payer }}
        variant={variant}
        renew={() => cache.invalidateQueries({ predicate: (q) => q.state.data === quote })}
      />
    )
  )
}
// The same inside a window, below the choice it belongs to, unless its footer has it.
export function ShortLine({ quote, bare = false }: { quote: AreaQuote; bare?: boolean }) {
  const { title, note } = useShortfall(quote)
  return (
    <div className="lr-price-line short" role="status">
      <Icon name="wallet" />
      <span>
        <b>{title}</b>
        <small>{note}</small>
      </span>
      {!bare && <MoreMoney quote={quote} variant="plain" />}
    </div>
  )
}
function Short({ quote }: { quote: AreaQuote }) {
  const { title, note } = useShortfall(quote)
  return (
    <Say
      icon="wallet"
      text={
        <>
          <b>{title}</b>
          <small>{note}</small>
        </>
      }
    >
      <MoreMoney quote={quote} />
    </Say>
  )
}

export function RunProgress({ run }: { run: AreaRunNow }) {
  const { t, locale, linked, site } = usePage()
  const [opened] = useState(() => Date.now())
  const later = run.startsAt !== null && run.startsAt > opened + 2 * minutes
  const title =
    run.state !== 'waiting'
      ? t(run.once ? 'lrRunning' : 'lrRunningPlanned')
      : later
        ? t('lrStartsAt', { time: clock(run.startsAt ?? 0, locale) })
        : t('lrStarting')
  const { run: most } = areaAmounts(
    {
      ...{ maximumRuns: 1, maximumCents: run.quotedPerRunCents },
      ...{ externalUsd: run.quotedExternalUsd, totalExternalUsd: run.quotedExternalUsd },
    },
    linked,
    locale,
    1,
    site.eurPerUsd,
  )
  return (
    <div
      className="lr-run"
      title={[most && t('lrAtMost', { price: most }), t('lrLeave')].filter(Boolean).join('. ')}
    >
      <div>
        <b role="status">{title}</b>
        <span>{t('lrProgress', { done: run.done, total: run.units })}</span>
      </div>
      <progress aria-label={title} value={run.done} max={run.units} />
    </div>
  )
}

// A run that brought nothing says why, what it cost and which reference helps.
export function brokenRun(run: EndedRun | undefined, since: number | null) {
  if (!run || !['failed', 'unresolved', 'refused'].includes(run.state)) return undefined
  return (run.finishedAt ?? run.at ?? 0) > (since ?? 0) ? run : undefined
}
export function RunFailure({ run }: { run: AreaRunReport }) {
  const { t, locale, site } = usePage()
  const { reason, stopped, cost, reference } = runFacts(run, t, locale, site.eurPerUsd)
  return (
    <div className="lr-failure" role="alert">
      <Icon name="warning" />
      <span>
        <b>{runTitle(run, t)}</b>
        <small>
          <Price
            invoice={
              run.chargedUsd ? { usd: run.chargedUsd, charged: true, rate: site.eurPerUsd } : undefined
            }
          >
            {[reason, stopped, cost].filter(Boolean).join(' · ')}
          </Price>
        </small>
      </span>
      {reference && (
        <Button
          variant="link"
          icon="copy"
          title={t('lrCopyReference')}
          onClick={() => {
            navigator.clipboard?.writeText(run.scheduleId).catch(() => undefined)
          }}
        >
          {t('fvReference', { id: reference })}
        </Button>
      )}
    </div>
  )
}
