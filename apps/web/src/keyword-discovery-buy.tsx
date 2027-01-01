import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Badge,
  Button,
  Check,
  Dialog,
  Icon,
  Loading,
  Notice,
  Segments,
  StepDialog,
  type DialogStep,
  type SymbolName,
  type Tone,
} from '@crawlfoundry/ui'
import type {
  DiscoveryOrder,
  DiscoveryPreview,
  FanoutModels,
  QuoteDiscovery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { normalizeDomainInput } from './domain-input.ts'
import { errorLabel, missingSource, retryOf } from './api.ts'
import { fitting } from './budget-data.ts'
import { LessNote } from './budget-raise.tsx'
import { displayDate, usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { MarketLink } from './provider-link.tsx'
import {
  useCompetitorPrice,
  useCompetitors,
  useModels,
  useOrders,
  usePrice,
  useRefresh,
  type Discovery,
} from './keyword-discovery-data.ts'
import type { Label } from './messages.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { formatDay } from './analytics-labels.ts'
import { Market } from '@crawlfoundry/contracts/keywords'
import { cost, euro, Price } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { CancelOrder } from './order-cancel.tsx'
import {
  blockedPrice,
  changedPrice,
  offerState,
  useDiscoveryCheckout,
} from './keyword-discovery-checkout.ts'
import { PurchaseLine, usePurchaseStatus } from './keyword-discovery-progress.tsx'
import { active, reasonOf } from './keyword-discovery-result.ts'
import { RivalPicker } from './keyword-discovery-rivals.tsx'
import { BothSuppliers, SupplierChoice, type Choice } from './keyword-discovery-suppliers.tsx'
import { PurchaseScope, orderLine } from './keyword-discovery-scope.tsx'
import { Paged } from './paged.tsx'
import { usePurchasePreference } from './purchase-preference.ts'

type Kind = QuoteDiscovery['kind']
const icons: Record<Kind, SymbolName> = {
  metrics: 'chart',
  related: 'link',
  competitor: 'target',
  fanout: 'bot',
}
const titles: Record<Kind, Label> = {
  metrics: 'kdBuyMetrics',
  related: 'kdBuyRelated',
  competitor: 'kdBuyCompetitor',
  fanout: 'kdBuyFanout',
}
const purchaseTitle = (kind: Kind, request?: QuoteDiscovery) =>
  request?.kind === 'related' && request.modes.includes('questions') ? 'kdGoogleQuestions' : titles[kind]

export const questionsRequest: QuoteDiscovery = { kind: 'related', modes: ['questions'] }
export const relatedRequest: QuoteDiscovery = {
  kind: 'related',
  modes: ['related', 'suggestions', 'ideas'],
}
// All offered models run.
export function defaultModels(list: FanoutModels['models']) {
  return list.map(({ provider, model }) => ({ provider, model }))
}
const modelId = (m: { provider: string; model: string }) => m.provider + '/' + m.model

// A purchase to start. Competitors and AI searches ask for their input first.
export type Draft =
  QuoteDiscovery | { kind: 'competitor' } | { kind: 'fanout'; keys?: string[] | undefined }

// A sent order keeps its receipt. Only a failed quote can be replaced by a free price check.
function useFailedPrice() {
  const [failure, set] = useState<{ id: DiscoveryPreview['previewId']; error: unknown }>()
  const failed = (price?: DiscoveryPreview) => !!failure && failure.id === price?.previewId
  const clear = () => set(undefined)
  function problem(refresh: () => void) {
    if (!failure) return null
    return (
      <LoadProblem
        priceCheck
        error={failure.error}
        retry={() => {
          clear()
          refresh()
        }}
      />
    )
  }
  return {
    failed,
    clear,
    problem,
    note: (price: DiscoveryPreview, error: unknown) => set({ id: price.previewId, error }),
  }
}

// One purchase flow for every paid expansion: a fresh price, a quiet confirmation
// for small amounts if the person allows it, the dialog otherwise, then the order
// is watched until it is final.
export function usePurchases(
  discovery: Discovery,
  run: RunSummary | undefined,
  // Another page that shows the rows of a purchase. Undefined: they are already on this one.
  elsewhere?: (order: DiscoveryOrder) => (() => void) | undefined,
) {
  const { t, search, go, path } = usePage()
  const preference = usePurchasePreference()
  const refresh = useRefresh(discovery)
  // Filters the table to exactly the rows one purchase delivered.
  const filterRows = (order: DiscoveryOrder) =>
    go(path, { ...search, kwList: undefined, kwFrom: undefined, kwOrder: order.id, page: undefined })
  function results(order: DiscoveryOrder) {
    const show = elsewhere ? elsewhere(order) : () => filterRows(order)
    if (active(order) || !show || !order.found || order.kind === 'metrics') return undefined
    return () => {
      setReceipt(undefined)
      setToast(undefined)
      show()
    }
  }
  const [open, setOpen] = useState<Opened>()
  const [silent, setSilent] = useState<string[]>([])
  const [toast, setToast] = useState<string>()
  // undefined: closed, '': the list of purchases, an id: that receipt.
  const [receipt, setReceipt] = useState<string>()
  const { busy, buy, retry } = useDiscoveryCheckout(discovery, run)
  const [setup, setSetup] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const priceCheck = useFailedPrice()
  const orders = useOrders(discovery, run?.number)
  const status = usePurchaseStatus(run?.id ?? '', orders.data?.orders ?? [], refresh)
  const number = run?.number
  useEffect(() => {
    setOpen(undefined)
    priceCheck.clear()
  }, [number, discovery.scope, run?.id])
  function placed(order: DiscoveryOrder, quiet: boolean) {
    setOpen(undefined)
    setToast(undefined)
    status.track(order.id)
    if (quiet) setSilent((ids) => [...ids, order.id])
  }
  function reused() {
    setOpen(undefined)
    refresh()
    setToast(t('kdAllThere'))
  }
  // unsent: selected keywords the request could not even name.
  async function start(request: Draft, price?: DiscoveryPreview, unsent = 0) {
    if (!number || busy || open || priceCheck.failed(price)) return
    setProblem(undefined)
    const quiet = price && preference.quietPurchase(price.maximumCents)
    if (
      request.kind === 'competitor' ||
      request.kind === 'fanout' ||
      !price ||
      blockedPrice(price) ||
      // Keywords left out are named before the purchase, however small it is.
      price.comparison ||
      price.omitted ||
      price.emptyCents !== undefined ||
      price.metrics?.outdated ||
      unsent ||
      !quiet
    )
      return setOpen({ request, unsent, comparison: price?.comparison })
    try {
      const order = await buy(request, price, quiet)
      if (order === null) reused()
      else if (order) placed(order, true)
    } catch (error) {
      if (changedPrice(error)) {
        refresh()
        if (error.code === 'limit_reached') setProblem(error)
        else setOpen({ request, updated: true })
      } else if (missingSource(error)) setSetup(true)
      else if (retry.current?.quote.previewId !== price.previewId && retryOf(error) !== 'no')
        priceCheck.note(price, error)
      else setProblem(error)
    }
  }
  const elements: ReactNode = (
    <>
      {open && number && (
        <BuyDialog
          discovery={discovery}
          preference={preference}
          retry={retry}
          run={run}
          reused={reused}
          initial={open}
          close={() => setOpen(undefined)}
          track={status.track}
          placed={(order) => placed(order, false)}
          setup={() => {
            setOpen(undefined)
            setSetup(true)
          }}
        />
      )}
      {setup && <SetupDialog close={() => setSetup(false)} />}
      {receipt !== undefined && number && (
        <ReceiptDialog
          discovery={discovery}
          run={number}
          focus={receipt}
          choose={setReceipt}
          close={() => setReceipt(undefined)}
          results={results}
        />
      )}
      {priceCheck.problem(refresh)}
      {problem !== undefined && (
        <OwnLimit error={problem} close={() => setProblem(undefined)}>
          <Notice
            alert
            tone="red"
            title={t(errorLabel(problem))}
            action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
          />
        </OwnLimit>
      )}
      {(status.shown.length > 0 || toast) && (
        <div className="kd-toasts" role="status">
          {status.shown.map((order) => (
            <PurchaseLine
              key={order.id}
              order={order}
              silent={silent.includes(order.id)}
              receipt={() => setReceipt(order.id)}
              results={results(order)}
              close={() => status.close(order)}
            />
          ))}
          {toast && <ToastText text={toast} close={() => setToast(undefined)} />}
        </div>
      )}
    </>
  )
  return {
    // Failures surface inside the flow (dialog, notice), callers only start it.
    start: (request: Draft, preview?: DiscoveryPreview, unsent?: number) => {
      start(request, preview, unsent).catch(() => undefined)
    },
    busy,
    failedPrice: priceCheck.failed,
    running: status.running,
    elements,
    setup: () => setSetup(true),
    receipts: () => setReceipt(''),
    orders: orders.data?.orders ?? [],
    // Whether the server named the orders yet.
    known: orders.isSuccess,
    broaderSeed: orders.data?.orders.find((order) => order.googleQuestions)?.broaderSeed,
    hasOrders: (orders.data?.orders.length ?? 0) > 0,
  }
}
export type Purchases = ReturnType<typeof usePurchases>
// What a model reports about its searches, shown before the purchase.
const originLabels = {
  observed: 'kdOriginObserved',
  stated: 'kdOriginStated',
  observed_or_stated: 'kdOriginEither',
  none: 'kdOriginNone',
} as const

// One short notice that leaves by itself, such as "3 keywords copied".
function ToastText({ text, close }: { text: string; close: () => void }) {
  const { t } = usePage()
  useEffect(() => {
    const timer = setTimeout(close, 12000)
    return () => clearTimeout(timer)
  }, [text])
  return (
    <div className="kd-toast">
      <Icon name="done" />
      <span>{text}</span>
      <Button variant="ghost" icon="close" aria-label={t('close')} onClick={close} />
    </div>
  )
}
export type Toast = { text: string }
export function ToastLine({ toast, close }: { toast: Toast; close: () => void }) {
  return (
    <div className="kd-toasts" role="status">
      <ToastText text={toast.text} close={close} />
    </div>
  )
}

// How many of the chosen keywords the rest of a budget still covers.
function affordable(price: DiscoveryPreview | undefined) {
  if (price?.blocked !== 'budget') return 0
  const sum = (lines: DiscoveryPreview['lines']) =>
    lines.reduce((total, { quantity, unitPrice }) => total + quantity * Number(unitPrice), 0)
  // The fee of a request stays the same for fewer keywords.
  const fees = sum(price.lines.filter(({ id }) => id.endsWith(':request')))
  const all = sum(price.lines)
  return all > fees ? fitting(price.limit, price.purchased, price.maximumCents, fees / all) : 0
}

type Opened = {
  comparison?: DiscoveryPreview['comparison']
  request: Draft
  updated?: boolean
  unsent?: number
}
function BuyDialog({
  discovery,
  preference,
  retry,
  run,
  reused,
  initial,
  close,
  placed,
  track,
  setup,
}: {
  discovery: Discovery
  preference: ReturnType<typeof usePurchasePreference>
  retry: ReturnType<typeof useDiscoveryCheckout>['retry']
  run: RunSummary
  reused: () => void
  initial: Opened
  close: () => void
  track: (id: string) => void
  placed: (order: DiscoveryOrder) => void
  setup: () => void
}) {
  const { t, locale } = usePage()
  const kind = initial.request.kind
  const models = useModels(discovery, kind === 'fanout')
  const [domain, setDomain] = useState(
    initial.request.kind === 'competitor' && 'domain' in initial.request ? initial.request.domain : '',
  )
  const competitors = useCompetitors(discovery, kind === 'competitor')
  // Before a domain is chosen the dialog already names the highest price.
  const [gapOnly, setGapOnly] = useState(false)
  const highest = useCompetitorPrice(discovery, run, kind === 'competitor', gapOnly)
  const [scope, setScope] = useState<'compact' | 'extended'>('compact')
  const [error, setError] = useState<unknown>()
  const [skipSmall, setSkipSmall] = useState(false)
  // Fewer of the chosen keywords, when the rest of a budget does not cover all of them.
  const [less, setLess] = useState<number>()
  const list = models.data?.models ?? []
  const standard = list
  const selected = standard.map(modelId)
  const validDomain = WebsiteDomain.safeParse(marketDomain(normalizeDomainInput(domain) ?? ''))
  // Rankings of the competitor that other areas already saved.
  const known = useKnownRankings(kind === 'competitor' ? validDomain.data : undefined, run)
  function buildRequest(): QuoteDiscovery | undefined {
    return kind === 'competitor'
      ? validDomain.success
        ? { kind, domain: validDomain.data, gapOnly }
        : undefined
      : kind === 'fanout'
        ? selected.length
          ? {
              kind,
              scope,
              models: list
                .filter((m) => selected.includes(modelId(m)))
                .map(({ provider, model }) => ({ provider, model })),
              // Questions for selected keywords instead of the seeds.
              ...(initial.request.kind === 'fanout' && initial.request.keys?.length
                ? { keys: initial.request.keys }
                : {}),
            }
          : undefined
        : initial.request.kind === 'metrics' || initial.request.kind === 'related'
          ? initial.request
          : undefined
  }
  const [comparison, setComparison] = useState(initial.comparison)
  const [choice, choose] = useState<Choice>()
  const whole = buildRequest()
  const chosen = whole && 'keys' in whole ? whole.keys : undefined
  const cut = (count: number | undefined) =>
    whole && chosen && count ? { ...whole, keys: chosen.slice(0, count) } : undefined
  const narrowed = cut(less) ?? whole
  const request =
    narrowed?.kind === 'related' && choice
      ? choice === 'both'
        ? undefined
        : { ...narrowed, supplier: choice }
      : narrowed
  const quote = usePrice(discovery, run, request)
  const { busy, buy } = useDiscoveryCheckout(discovery, run, request, retry)
  const current = quote.data
  const priceCheck = useFailedPrice()
  useEffect(() => {
    if (current?.comparison) setComparison(current.comparison)
    if (missingSource(quote.error)) setup()
  }, [quote.error, current?.comparison])
  async function confirm(value: DiscoveryPreview) {
    if (!request || busy || priceCheck.failed(value)) return
    setError(undefined)
    try {
      const order = await buy(request, value, async () => {
        if (skipSmall) await preference.change(true).catch(() => false)
        if (request.kind === 'competitor') await known.open(request.domain)
      })
      if (order === null) reused()
      else if (order) placed(order)
    } catch (failure) {
      if (missingSource(failure)) return setup()
      if (changedPrice(failure)) await quote.refetch()
      else if (retry.current?.quote.previewId !== value.previewId && retryOf(failure) !== 'no')
        return priceCheck.note(value, failure)
      setError(failure)
    }
  }
  const price = current ? euro(current.maximumCents, locale) : undefined
  const { estimate, rest, blocked, off, pending, nothing, none, available } = offerState(current)
  const fewer = chosen && !less ? affordable(current) : 0
  // The server prices the smaller choice before the button names it.
  const smaller = usePrice(discovery, run, cut(fewer))
  function renderCompetitor() {
    return (
      kind === 'competitor' && (
        <>
          <RivalPicker
            value={domain}
            change={setDomain}
            rivals={competitors.data?.competitors ?? []}
            disabled={busy}
          />
          <Check label={t('kdGapOnly')} checked={gapOnly} change={setGapOnly} />
          {known.day && current?.purchased === 0 && !current.blocked && (
            <p className="sub kd-known">
              <Icon name="check" />
              {t('kdKnownRanked', {
                domain: validDomain.data ?? '',
                date: formatDay(known.day, locale),
              })}
            </p>
          )}
        </>
      )
    )
  }

  function renderOrder() {
    if (off) return null
    const waiting = !current && !!request && !quote.isError
    const ceiling = !request && kind === 'competitor' && !highest.isError ? highest.data : undefined
    if (!current && !waiting && kind !== 'competitor') return null
    return (
      <div className="kd-order">
        <span className={'tile ' + (blocked ? 'amber' : current ? 'teal' : 'neutral')}>
          <Icon name={waiting ? 'loading' : icons[kind]} />
        </span>
        <div>
          <strong>
            {current && request
              ? orderLine(current, request, t)
              : t(waiting ? 'kdPricing' : 'kdRivalLine')}
          </strong>
          <span className="sub">
            {!current
              ? t(waiting ? 'kdPricePreview' : 'kdRivalPick')
              : nothing
                ? t(current.omitted ? 'kdNoEligible' : 'kdNothingToBuy')
                : current.reused > 0
                  ? t('kdReused', { count: current.reused })
                  : t('kdPricePreview')}
          </span>
        </div>
        {(current || waiting || ceiling) && (
          <span className="kd-price">
            <span className="sub">{t('kdReceiptMaximum')}</span>
            <b>
              <Price
                invoice={
                  current?.externalUsd && current.eurPerUsd
                    ? { usd: current.externalUsd, rate: current.eurPerUsd }
                    : undefined
                }
              >
                {price ?? (ceiling ? euro(ceiling.maximumCents, locale) : '–')}
              </Price>
            </b>
            {estimate !== null && current && estimate < current.maximumCents && (
              <span className="sub">{t('kdUsually', { price: euro(estimate, locale) })}</span>
            )}
          </span>
        )}
        {current && (
          <span className="sub kd-payer">
            {current.connect
              ? t('kdAiPayer', {
                  payer: current.connect.payer,
                  amount: euro(current.connect.availableCents, locale),
                })
              : current.payer === 'connect'
                ? t('cnBalanceAt')
                : t(
                    current.payer === 'wallet' ? 'kdFromBalance' : 'kdOperatorCost',
                    undefined,
                    'supplier',
                  )}
          </span>
        )}
      </div>
    )
  }

  function renderBudgetWarning() {
    if (off) return <p className="kd-short">{t('kdCompetitorOff')}</p>
    if (current?.blocked === 'balance')
      return <p className="kd-short">{t('kdBalanceShort', { price: price ?? '' })}</p>
    if (current && less && !blocked)
      return <LessNote count={less} all={chosen?.length ?? 0} back={() => setLess(undefined)} />
    return (
      current && (
        <OwnLimit
          needed={current.maximumCents}
          available={rest}
          fits={!blocked}
          limit={current.blocked === 'budget' ? current.limit : undefined}
          raised={() => quote.refetch()}
        >
          <p className="kd-short">
            {rest === null
              ? t('kdLimitReached', { price: price ?? '' })
              : t('kdBudgetShort', { price: price ?? '', rest: euro(rest, locale) })}
          </p>
        </OwnLimit>
      )
    )
  }

  function priceProblem() {
    if (quote.isError && !missingSource(quote.error)) return <LoadProblem priceCheck query={quote} />
    if (priceCheck.failed(current))
      return priceCheck.problem(() => {
        quote.refetch().catch(() => undefined)
      })
    return null
  }
  function renderModels() {
    return models.isError ? (
      <Notice tone="red" title={t(errorLabel(models.error))} />
    ) : !models.data ? (
      <Loading label={t('loading')} />
    ) : (
      <>
        <div className="kd-models">
          <span className="sub">{t('kdModels')}</span>
          <ul>
            {standard.map((m) => (
              <li key={modelId(m)}>
                <Icon name="bot" />
                <strong>{m.label}</strong>
                <span className="sub">{t(originLabels[m.queryOrigin])}</span>
              </li>
            ))}
          </ul>
        </div>
        <Segments
          label={t('kdScope')}
          value={scope}
          change={setScope}
          options={[
            { value: 'compact', label: t('kdCompact') },
            { value: 'extended', label: t('kdExtended') },
          ]}
        />
      </>
    )
  }

  const change = (next: Choice) => {
    if (busy) return
    setLess(undefined)
    setError(undefined)
    priceCheck.clear()
    choose(next)
  }
  if (comparison && choice === 'both' && initial.request.kind === 'related') {
    return (
      <BothSuppliers
        {...{ comparison, discovery, run, close, change, track, retry, reused }}
        request={initial.request}
        title={t(purchaseTitle(kind, initial.request))}
        unsent={initial.unsent ?? 0}
      />
    )
  }
  const renderOffer = () => (
    <>
      {comparison && <SupplierChoice value={choice ?? comparison.primary} change={change} busy={busy} />}
      {priceProblem()}
      {pending ? (
        <Notice tone="blue" title={t(kind === 'metrics' ? 'kdMetricsPending' : 'kdKeywordsPending')} />
      ) : (
        <>
          {initial.updated && <Notice tone="amber" title={t('dvBuyUpdated')} />}
          {renderOrder()}
          {current && !off && <PurchaseScope preview={current} unsent={initial.unsent} />}
          {renderBudgetWarning()}
        </>
      )}
      {current && !blocked && current.maximumCents < preference.limitCents && !preference.quiet && (
        <Check
          label={t('kdSkipSmall', { limit: euro(preference.limitCents, locale) })}
          checked={skipSmall}
          change={setSkipSmall}
        />
      )}
      {!pending && error !== undefined && current?.blocked !== 'budget' && (
        <OwnLimit error={error}>
          <Notice tone="red" alert title={t(errorLabel(error))} />
        </OwnLimit>
      )}
    </>
  )
  const steps: DialogStep[] = [
    // What to choose from has a step of its own, the price would not fit below it.
    ...(kind === 'competitor'
      ? [
          {
            id: 'choice',
            label: t('evStepChoice'),
            ready: !!request,
            content: (
              <>
                {renderCompetitor()}
                {!request && highest.isError && <LoadProblem priceCheck query={highest} />}
              </>
            ),
          },
        ]
      : kind === 'fanout'
        ? [{ id: 'choice', label: t('evStepChoice'), ready: !!request, content: renderModels() }]
        : []),
    { id: 'price', label: t('evStepPrice'), content: renderOffer() },
  ]
  return (
    <StepDialog
      title={t(purchaseTitle(kind, request))}
      close={close}
      closeLabel={t('close')}
      busy={busy}
      firm={!!comparison}
      steps={steps}
      start={initial.request.kind === 'competitor' && 'domain' in initial.request ? 1 : 0}
      other={
        smaller.data && !blockedPrice(smaller.data)
          ? {
              label: t('buLessFor', {
                count: fewer,
                price: euro(smaller.data.maximumCents, locale),
              }),
              run: () => setLess(fewer),
            }
          : undefined
      }
      finish={{
        label: nothing ? t('kdLoadFree') : price ? t('kdBuyFor', { price }) : t('kdBuyCompetitorShort'),
        icon: icons[kind],
        ready: available && !quote.isError && !priceCheck.failed(current),
        none,
        // While a budget is missing, raising it is the main step of the window.
        quiet: !!blocked,
        run: () => {
          if (current) confirm(current).catch(() => undefined)
        },
      }}
    />
  )
}

// Ranked keywords of a domain the profile already holds from another area,
// shown before keyword research fetches it itself.
function useKnownRankings(domain: string | undefined, region: { market: string; language: string }) {
  const { site, generation } = usePage()
  const profile = useProfileApi()
  const market = Market.safeParse({
    market: region.market,
    language: region.language,
    device: 'desktop',
    engine: 'google',
    location: null,
  })
  const status = useQuery({
    queryKey: ['kd-known', generation, site.workspaceId, site.accessRevision, domain, region],
    enabled: !!domain && market.success && !!site.modules?.includes('keywords'),
    retry: false,
    queryFn: ({ signal }) =>
      profile.status({ domain: domain!, group: 'keywords', market: market.data! }, signal),
  })
  const ranked =
    status.data && !status.data.opened.keywordResearch
      ? status.data.modules.find((m) => m.module === 'ranked' && m.state === 'ready')
      : undefined
  return {
    day: ranked?.day ?? undefined,
    open: async (target: string) => {
      if (site.modules?.includes('keywords'))
        await profile.opened({ domain: target, surface: 'keywordResearch' })
    },
  }
}

// The selected source is unavailable.
export function SetupDialog({ close }: { close: () => void }) {
  const { t, data, href, go } = usePage()
  const operator = !!data.directory?.operator
  return (
    <Dialog title={t('kdUnavailableTitle')} close={close} closeLabel={t('close')}>
      <div className="stack">
        <div className="kd-order">
          <span className="tile amber">
            <Icon name="plug" />
          </span>
          <div>
            <strong>{t('kdUnavailableLine')}</strong>
            <span className="sub">{t(operator ? 'kdSetupOperator' : 'kdSetupOthers')}</span>
          </div>
        </div>
        <div className="actions end">
          <Button onClick={close}>{t(operator ? 'cancel' : 'close')}</Button>
          {operator && (
            <Button
              variant="primary"
              icon="settings"
              href={href('/betreiber')}
              onClick={() => go('/betreiber')}
            >
              {t('kdSetupOpen')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

const stateTone = {
  quoted: ['neutral', 'kdStateQuoted'],
  queued: ['blue', 'kdStateQueued'],
  running: ['blue', 'kdStateRunning'],
  completed: ['teal', 'kdStateCompleted'],
  partial: ['amber', 'kdStatePartial'],
  failed: ['red', 'kdStateFailed'],
  unresolved: ['red', 'kdStateUnresolved'],
  expired: ['neutral', 'kdStateExpired'],
  cancelled: ['neutral', 'kdStateCancelled'],
} as const satisfies Record<DiscoveryOrder['state'], readonly [Tone, Label]>
function ReceiptDialog({
  discovery,
  run,
  focus,
  choose,
  close,
  results,
}: {
  discovery: Discovery
  run: number
  focus: string
  choose: (id: string) => void
  close: () => void
  // Metrics add no rows, the other purchases do.
  results: (order: DiscoveryOrder) => (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const orders = useOrders(discovery, run)
  if (focus)
    return (
      <Receipt
        discovery={discovery}
        run={run}
        id={focus}
        order={orders.data?.orders.find((o) => o.id === focus)}
        back={orders.data && orders.data.orders.length > 1 ? () => choose('') : undefined}
        close={close}
        results={results}
      />
    )
  return (
    <Dialog title={t('kdReceipts')} close={close} closeLabel={t('close')}>
      <div className="stack">
        {orders.isError ? (
          <Notice tone="red" title={t(errorLabel(orders.error))} />
        ) : !orders.data ? (
          <Loading label={t('loading')} />
        ) : !orders.data.orders.length ? (
          <p>{t('kdNoReceipts')}</p>
        ) : (
          <Paged items={orders.data.orders} most={8}>
            {(shown) => (
              <ul className="kd-receipts">
                {shown.map((order) => (
                  <li key={order.id}>
                    <Button variant="row" onClick={() => choose(order.id)}>
                      <span className="tile teal">
                        <Icon name={icons[order.kind]} />
                      </span>
                      <span>
                        <strong>
                          {t(order.googleQuestions ? 'kdGoogleQuestions' : titles[order.kind])}
                        </strong>
                        <span className="sub">
                          {displayDate(order.acceptedAt ?? order.createdAt, locale)} ·{' '}
                          {t('kdFound', { count: order.found })}
                        </span>
                      </span>
                      <span className="kd-receipt-price">
                        <b
                          title={t(
                            order.chargedCents === null ? 'kdReceiptMaximum' : 'kdReceiptCharged',
                          )}
                        >
                          {order.state === 'cancelled' && order.chargedCents !== null
                            ? order.chargedCents === 0
                              ? t('koNothingCharged')
                              : t('koChargedAmount', { amount: cost(order.chargedCents, locale) })
                            : cost(order.chargedCents ?? order.maximumCents, locale)}
                        </b>
                        <Badge tone={stateTone[order.state][0]}>{t(stateTone[order.state][1])}</Badge>
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Paged>
        )}
        <p className="sub">{t('kdReceiptHint')}</p>
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>
    </Dialog>
  )
}

// One receipt: items, amount, time and state. An unresolved purchase shows the
// amount held against the limits and when the hold ends.
function Receipt({
  discovery,
  run,
  id,
  order,
  back,
  close,
  results,
}: {
  discovery: Discovery
  run: number
  id: string
  order: DiscoveryOrder | undefined
  back: (() => void) | undefined
  close: () => void
  // Metrics add no rows, the other purchases do.
  results: (order: DiscoveryOrder) => (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const refresh = useRefresh(discovery)
  const receipt = useQuery({
    queryKey: [...discovery.scope, 'receipt', run, id],
    queryFn: ({ signal }) => discovery.api.receipt(run, id, signal),
    retry: false,
  })
  const data = receipt.data
  const when = (at: number | null | undefined) => (at ? displayDate(at, locale) : '–')
  const heldUntil = order?.heldUntil ?? null
  const reason = order && order.state !== 'unresolved' && reasonOf(order, { t, locale })
  const show = order && results(order)
  return (
    <Dialog title={t('kdReceipt')} close={close} closeLabel={t('close')}>
      <div className="stack kd-receipt">
        {receipt.isError ? (
          <Notice tone="red" title={t(errorLabel(receipt.error))} />
        ) : !data ? (
          <Loading label={t('loading')} />
        ) : (
          <>
            <div className="kd-order">
              <span className="tile teal">
                <Icon name={icons[data.kind]} />
              </span>
              <div>
                <strong>{t(titles[data.kind])}</strong>
                <span className="sub">
                  {t(data.area === 'ai_answers' ? 'kdAreaAi' : 'kdAreaKeywords')} ·{' '}
                  {t('kdFound', { count: data.found })}
                </span>
              </div>
              <Badge tone={stateTone[data.state][0]}>{t(stateTone[data.state][1])}</Badge>
            </div>
            {data.state === 'unresolved' && (
              <Notice
                tone="amber"
                icon="warning"
                title={t('kdUnresolvedTitle')}
                description={
                  data.heldCents > 0 && heldUntil
                    ? t('kdUnresolvedHeld', {
                        price: euro(data.heldCents, locale),
                        date: displayDate(heldUntil, locale),
                      })
                    : t('kdUnresolvedReleased')
                }
              />
            )}
            {reason && (
              <p className="sub">
                {reason} <MarketLink issue={order} />
              </p>
            )}
            {data.items.length > 0 && (
              <ul className="kd-receipt-items" aria-label={t('kdReceiptItems')}>
                {data.items.map((item) => (
                  <li key={item.id}>
                    <span>{itemLabel(item.id, t)}</span>
                    <b>{t('kdReceiptQuantity', { count: item.quantity })}</b>
                  </li>
                ))}
              </ul>
            )}
            <dl className="kd-receipt-facts">
              <div>
                <dt>{t('kdReceiptCharged')}</dt>
                <dd>
                  {data.chargedCents === 0 && data.heldCents === 0
                    ? t('koNothingCharged')
                    : cost(data.chargedCents, locale)}
                </dd>
              </div>
              <div>
                <dt>{t('kdReceiptMaximum')}</dt>
                <dd>{cost(data.maximumCents, locale)}</dd>
              </div>
              {data.heldCents > 0 && (
                <div>
                  <dt>{t('kdReceiptHeld')}</dt>
                  <dd>
                    {euro(data.heldCents, locale)}
                    {heldUntil && (
                      <span className="sub">
                        {t('kdHeldUntil', { date: displayDate(heldUntil, locale) })}
                      </span>
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt>{t('kdReceiptAccepted')}</dt>
                <dd>{when(data.acceptedAt ?? data.createdAt)}</dd>
              </div>
              <div>
                <dt>{t('kdReceiptFinished')}</dt>
                <dd>{when(data.finishedAt)}</dd>
              </div>
            </dl>
            <CancelOrder
              allowed={order?.canCancel === true}
              cancel={() => discovery.api.cancelOrder(id)}
              done={refresh}
            />
          </>
        )}
        <p className="sub">{t('kdReceiptHint')}</p>
        <div className="actions end">
          {back && (
            <Button icon="left" onClick={back}>
              {t('kdReceipts')}
            </Button>
          )}
          {show && (
            <Button icon="filter" onClick={show}>
              {t('kdShowOrderResults')}
            </Button>
          )}
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>
    </Dialog>
  )
}
// Quoted items carry technical ids such as "keyword_overview". People read the kind.
function itemLabel(id: string, t: ReturnType<typeof usePage>['t']) {
  if (/fanout|llm|ai_/i.test(id)) return t('kdItemAi')
  if (/competitor|ranked|domain/i.test(id)) return t('kdItemCompetitor')
  if (/related|suggest|ideas/i.test(id)) return t('kdItemRelated')
  return t('kdItemMetrics')
}
