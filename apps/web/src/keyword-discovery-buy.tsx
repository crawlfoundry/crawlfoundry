import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Badge,
  Button,
  Check,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  Segments,
  SuggestField,
  type SymbolName,
  type Tone,
} from '@crawlfoundry/ui'
import type {
  DiscoveryLimit,
  DiscoveryOrder,
  DiscoveryPreview,
  FanoutModels,
  QuoteDiscovery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { normalizeDomainInput } from './domain-input.ts'
import { errorLabel } from './api.ts'
import { hundredths } from './billing-report-data.ts'
import { displayDate, usePage } from './context.ts'
import {
  finished,
  unavailable,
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
import { orgApi } from './organization-api.ts'
import { cost, decimal, euro, usdCeiling } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { CancelOrder } from './order-cancel.tsx'
import { blockedPrice, changedPrice, useDiscoveryCheckout } from './keyword-discovery-checkout.ts'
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
export const relatedRequest: QuoteDiscovery = {
  kind: 'related',
  modes: ['related', 'suggestions', 'ideas'],
}
// The server lists exactly the standard models (one GPT, one Gemini). All of them run.
export function defaultModels(list: FanoutModels['models']) {
  return list.map(({ provider, model }) => ({ provider, model }))
}
const modelId = (m: { provider: string; model: string }) => m.provider + '/' + m.model

export type Toast = { text: string; order?: string | undefined; results?: string | undefined }
// Metrics add no rows, the other purchases do.
const showsResults = (order: DiscoveryOrder) => order.found > 0 && order.kind !== 'metrics'
// A purchase to start. Competitors and AI searches ask for their input first.
export type Draft =
  QuoteDiscovery | { kind: 'competitor' } | { kind: 'fanout'; keys?: string[] | undefined }

// One purchase flow for every paid expansion: a fresh price, a quiet confirmation
// for small amounts if the person allows it, the dialog otherwise, then the order
// is watched until it is final.
export function usePurchases(discovery: Discovery, run: RunSummary | undefined) {
  const { t, locale, search, go, path } = usePage()
  const preference = usePurchasePreference()
  const refresh = useRefresh(discovery)
  // Filters the table to exactly the rows one purchase delivered.
  function results(order: DiscoveryOrder) {
    setReceipt(undefined)
    setToast(undefined)
    go(path, { ...search, kwList: undefined, kwFrom: undefined, kwOrder: order.id, page: undefined })
  }
  const [open, setOpen] = useState<{ request: Draft; updated?: boolean }>()
  const [watched, setWatched] = useState<string[]>([])
  const [toast, setToast] = useState<Toast>()
  // undefined: closed, '': the list of purchases, an id: that receipt.
  const [receipt, setReceipt] = useState<string>()
  const { busy, buy, retry } = useDiscoveryCheckout(discovery, run)
  const [setup, setSetup] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const orders = useOrders(discovery, run?.number, watched.length > 0)
  const number = run?.number
  useEffect(() => {
    const done = orders.data?.orders.filter((o) => watched.includes(o.id) && finished(o)) ?? []
    if (!done.length) return
    setWatched((ids) => ids.filter((id) => !done.some((o) => o.id === id)))
    refresh()
    const last = done.at(-1)
    if (last)
      setToast({
        text: orderText(last),
        order: last.id,
        results: showsResults(last) ? last.id : undefined,
      })
  }, [orders.data])
  useEffect(() => {
    setWatched([])
    setOpen(undefined)
  }, [number, discovery.scope, run?.id])
  function orderText(order: DiscoveryOrder) {
    const price = euro(order.chargedCents ?? order.maximumCents, locale)
    if (order.state === 'failed')
      return order.chargedCents ? t('kdOrderFailedCharged', { price }) : t('kdOrderFailed')
    if (order.state === 'unresolved')
      return order.heldUntil
        ? t('kdOrderUnresolved', {
            price: euro(order.heldCents || order.maximumCents, locale),
            date: displayDate(order.heldUntil, locale),
          })
        : t('kdOrderUnresolvedOpen', { price })
    return t(order.state === 'partial' ? 'kdOrderPartial' : 'kdOrderDone', {
      count: order.found,
      price,
    })
  }
  function placed(order: DiscoveryOrder, silent: boolean) {
    setOpen(undefined)
    setWatched((ids) => [...ids, order.id])
    setToast({
      text: t(silent ? 'kdQuietBought' : 'kdOrderStarted', {
        price: euro(order.maximumCents, locale),
      }),
      order: order.id,
    })
  }
  function reused() {
    setOpen(undefined)
    refresh()
    setToast({ text: t('kdAllThere') })
  }
  async function start(request: Draft, price?: DiscoveryPreview) {
    if (!number || busy || open) return
    setProblem(undefined)
    const quiet = price && preference.quietPurchase(price.maximumCents)
    if (
      request.kind === 'competitor' ||
      request.kind === 'fanout' ||
      !price ||
      blockedPrice(price) ||
      !quiet
    )
      return setOpen({ request })
    try {
      const order = await buy(request, price, quiet)
      if (order === null) reused()
      else if (order) placed(order, true)
    } catch (error) {
      if (changedPrice(error)) {
        refresh()
        if (error.code === 'limit_reached') setProblem(error)
        else setOpen({ request, updated: true })
      } else if (unavailable(error)) setSetup(true)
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
      {toast && (
        <ToastLine
          toast={toast}
          close={() => setToast(undefined)}
          open={(order) => setReceipt(order)}
          results={(id) => {
            const order = orders.data?.orders.find((o) => o.id === id)
            if (order) results(order)
          }}
        />
      )}
    </>
  )
  return {
    // Failures surface inside the flow (dialog, notice), callers only start it.
    start: (request: Draft, preview?: DiscoveryPreview) => {
      start(request, preview).catch(() => undefined)
    },
    busy,
    running: watched.length > 0,
    elements,
    setup: () => setSetup(true),
    receipts: () => setReceipt(''),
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

export function ToastLine({
  toast,
  close,
  open,
  results,
}: {
  toast: Toast
  close: () => void
  open?: (order: string) => void
  results?: (order: string) => void
}) {
  const { t } = usePage()
  useEffect(() => {
    const timer = setTimeout(close, 12000)
    return () => clearTimeout(timer)
  }, [toast])
  return (
    <div className="kd-toast" role="status">
      <Icon name="done" />
      <span>{toast.text}</span>
      {toast.order && open && (
        <Button variant="link" onClick={() => open(toast.order ?? '')}>
          {t('kdReceipt')}
        </Button>
      )}
      {toast.results && results && (
        <Button variant="link" onClick={() => results(toast.results ?? '')}>
          {t('kdShowNew')}
        </Button>
      )}
      <Button variant="ghost" icon="close" aria-label={t('close')} onClick={close} />
    </div>
  )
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
  setup,
}: {
  discovery: Discovery
  preference: ReturnType<typeof usePurchasePreference>
  retry: ReturnType<typeof useDiscoveryCheckout>['retry']
  run: RunSummary
  reused: () => void
  initial: { request: Draft; updated?: boolean }
  close: () => void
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
  const typedDomain = domain.trim().toLowerCase()
  // Known competitors of the website: Brain, rankings, stored result lists.
  const rivals = (competitors.data?.competitors ?? [])
    .map((c) => c.domain)
    .filter((d) => d !== typedDomain && d.includes(typedDomain))
    .slice(0, 8)
  const [gapOnly, setGapOnly] = useState(false)
  const [scope, setScope] = useState<'compact' | 'extended'>('compact')
  const [error, setError] = useState<unknown>()
  const [skipSmall, setSkipSmall] = useState(false)
  const [raising, setRaising] = useState(false)
  const list = models.data?.models ?? []
  // The two standard models of the operator, one GPT and one Gemini. No choice here.
  // The server lists only the standard models, one per maker.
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
  const request = buildRequest()
  const quote = usePrice(discovery, run, request)
  const { busy, buy } = useDiscoveryCheckout(discovery, run, request, retry)
  const current = quote.data
  useEffect(() => {
    if (unavailable(quote.error)) setup()
  }, [quote.error])
  async function confirm(value: DiscoveryPreview) {
    if (!request || busy) return
    setError(undefined)
    try {
      const order = await buy(request, value, async () => {
        if (skipSmall) await preference.change(true).catch(() => false)
        if (request.kind === 'competitor') await known.open(request.domain)
      })
      if (order === null) reused()
      else if (order) placed(order)
    } catch (failure) {
      if (changedPrice(failure)) await quote.refetch()
      setError(failure)
    }
  }
  const price = current ? euro(current.maximumCents, locale) : undefined
  const rest = current?.budget.remainingCents ?? null
  const blocked = current && blockedPrice(current)
  // The operator has not enabled the purchase, and nothing stored replaces it.
  const off = current?.blocked === 'unavailable'
  const nothing = current && current.purchased === 0 && current.maximumCents === 0
  const blocking = current?.blocked === 'budget' ? current.blocking : null
  // Raising happens in place: a small modal, then back to this confirmation.
  if (raising && current && blocking?.canRaise)
    return (
      <RaiseLimit
        limit={blocking}
        needed={current.maximumCents}
        close={() => setRaising(false)}
        raised={() => {
          setRaising(false)
          quote.refetch().catch(() => undefined)
        }}
      />
    )
  function renderOrder() {
    return (
      current &&
      !off && (
        <div className="kd-order">
          <span className={'tile ' + (blocked ? 'amber' : 'teal')}>
            <Icon name={icons[kind]} />
          </span>
          <div>
            <strong>{request && orderLine(current, request, run.seeds, t, locale)}</strong>
            <span className="sub">
              {nothing
                ? t('kdNothingToBuy')
                : current.reused > 0
                  ? t('kdReused', { count: current.reused })
                  : t('kdPricePreview')}
              {current.externalUsd &&
                current.eurPerUsd &&
                ` · ${usdCeiling(current.externalUsd, locale)} · 1 USD = ${decimal(current.eurPerUsd, locale)} EUR`}
            </span>
          </div>
          <span className="kd-price">
            <b>{price}</b>
            <span className="sub">
              {t(current.payer === 'wallet' ? 'kdFromBalance' : 'kdOperatorCost')}
            </span>
          </span>
        </div>
      )
    )
  }

  function renderBudgetWarning() {
    if (off) return <p className="kd-short">{t('kdCompetitorOff')}</p>
    if (current?.blocked === 'balance')
      return <p className="kd-short">{t('kdBalanceShort', { price: price ?? '' })}</p>
    return (
      current &&
      blocked && (
        <OwnLimit needed={current.maximumCents} available={rest}>
          <p className="kd-short">
            {rest === null
              ? t('kdLimitReached', { price: price ?? '' })
              : t('kdBudgetShort', { price: price ?? '', rest: euro(rest, locale) })}{' '}
            {blocking && t(limitNames[blocking.scope][blocking.period])}
            {blocking?.resetsAt != null &&
              ' ' + t('kdLimitResets', { date: displayDate(blocking.resetsAt, locale) })}{' '}
            {!blocking?.canRaise && t(whoRaises(blocking))}
          </p>
        </OwnLimit>
      )
    )
  }

  function renderActions() {
    return (
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        {current && blocking?.canRaise ? (
          <Button variant="primary" icon="wallet" onClick={() => setRaising(true)}>
            {t('kdRaiseBudget')}
          </Button>
        ) : current && !blocked ? (
          <Button
            variant="primary"
            icon={busy ? 'loading' : icons[kind]}
            disabled={busy}
            onClick={() => {
              confirm(current).catch(() => undefined)
            }}
          >
            {nothing ? t('kdLoadFree') : t('kdBuyFor', { price: price ?? '' })}
          </Button>
        ) : null}
      </div>
    )
  }

  return (
    <Dialog title={t(titles[kind])} close={close} closeLabel={t('close')}>
      <div className="stack kd-buy">
        {kind === 'competitor' && (
          <>
            <SuggestField
              label={t('kdCompetitorDomain')}
              placeholder="example.com"
              value={domain}
              change={setDomain}
              suggestions={rivals}
              note={rivals.length ? t('kdKnownCompetitors') : undefined}
              pick={setDomain}
            />
            <Check label={t('kdGapOnly')} checked={gapOnly} change={setGapOnly} />
            {known.day && (
              <p className="sub kd-known">
                <Icon name="check" />
                {t('kdKnownRanked', {
                  domain: validDomain.data ?? '',
                  date: formatDay(known.day, locale),
                })}
              </p>
            )}
          </>
        )}
        {kind === 'fanout' &&
          (models.isError ? (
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
          ))}
        {request && !current && !quote.isError && <Loading label={t('kdPricing')} />}
        {quote.isError && !unavailable(quote.error) && (
          <Notice tone="red" alert title={t(errorLabel(quote.error))} />
        )}
        {initial.updated && <Notice tone="amber" title={t('dvBuyUpdated')} />}
        {renderOrder()}
        {renderBudgetWarning()}
        {current && !blocked && current.maximumCents < preference.limitCents && !preference.quiet && (
          <Check
            label={t('kdSkipSmall', { limit: euro(preference.limitCents, locale) })}
            checked={skipSmall}
            change={setSkipSmall}
          />
        )}
        {error !== undefined && (
          <OwnLimit error={error}>
            <Notice tone="red" alert title={t(errorLabel(error))} />
          </OwnLimit>
        )}
        {renderActions()}
      </div>
    </Dialog>
  )
}

const limitNames: Record<DiscoveryLimit['scope'], Record<DiscoveryLimit['period'], Label>> = {
  organization: { daily: 'kdLimitOrgDaily', monthly: 'kdLimitOrgMonthly', lifetime: 'kdLimitOrg' },
  installation: { daily: 'kdLimitHost', monthly: 'kdLimitHost', lifetime: 'kdLimitHost' },
  host: { daily: 'kdLimitHost', monthly: 'kdLimitHost', lifetime: 'kdLimitHost' },
  person: { daily: 'kdLimitOther', monthly: 'kdLimitOther', lifetime: 'kdLimitOther' },
  member: { daily: 'kdLimitMember', monthly: 'kdLimitMember', lifetime: 'kdLimitMember' },
  customer: { daily: 'kdLimitOther', monthly: 'kdLimitOther', lifetime: 'kdLimitOther' },
  workspace: { daily: 'kdLimitOther', monthly: 'kdLimitOther', lifetime: 'kdLimitOther' },
}
// Who may raise a limit the person cannot change.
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

function whoRaises(limit: DiscoveryLimit | null | undefined): Label {
  if (limit?.scope === 'organization')
    return limit.period === 'daily' ? 'kdRaiseOwner' : 'kdRaiseOwnerAdmin'
  return limit?.scope === 'installation' || limit?.scope === 'host' ? 'kdBudgetAsk' : 'kdRaiseOthers'
}

// Owners and admins raise the organization's limit right here. The suggestion
// covers what is already used plus this purchase, rounded up to whole euros.
function RaiseLimit({
  limit,
  needed,
  close,
  raised,
}: {
  limit: DiscoveryLimit
  needed: number
  close: () => void
  raised: () => void
}) {
  const { t, locale, data, site, feed } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const suggestion = Math.ceil((limit.usedCents + needed) / 100) * 100
  const [draft, setDraft] = useState((Math.max(suggestion, limit.maximumCents) / 100).toString())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const amount = hundredths(draft)
  const enough = amount !== null && amount >= limit.usedCents + needed
  async function save() {
    if (!org || amount === null || busy) return
    setBusy(true)
    setError(undefined)
    try {
      await orgApi(data.identity.session, org).change(
        limit.period === 'daily'
          ? { action: 'dailyLimit', maximumCents: amount }
          : { action: 'monthlyLimit', maximumCents: amount },
      )
      feed.refresh()
      raised()
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  const title = t(limitNames[limit.scope][limit.period])
  return (
    <Dialog title={t('kdRaiseBudget')} close={close} closeLabel={t('close')}>
      <form
        className="stack kd-raise"
        onSubmit={(event) => {
          event.preventDefault()
          save().catch(() => undefined)
        }}
      >
        <p className="sub">
          {title}{' '}
          {t('kdRaiseNow', {
            used: euro(limit.usedCents, locale),
            maximum: euro(limit.maximumCents, locale),
          })}
        </p>
        <Field
          type="text"
          label={t('kdRaiseAmount')}
          value={draft}
          change={setDraft}
          maxLength={11}
          disabled={busy}
        />
        <p className="sub">
          {amount === null
            ? t('kdRaiseInvalid')
            : enough
              ? t('kdRaiseCovers', { price: euro(needed, locale) })
              : t('kdRaiseShort', { amount: euro(limit.usedCents + needed, locale) })}
        </p>
        {!org && <Notice tone="red" alert title={t('notAvailable')} />}
        {error !== undefined && <Notice tone="red" alert title={t(errorLabel(error))} />}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('back')}
          </Button>
          <Button
            variant="primary"
            type="submit"
            icon={busy ? 'loading' : 'check'}
            disabled={busy || !org || amount === null}
          >
            {t('kdRaiseSave')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function orderLine(
  quote: DiscoveryPreview,
  request: QuoteDiscovery,
  seeds: string[],
  t: ReturnType<typeof usePage>['t'],
  locale: ReturnType<typeof usePage>['locale'],
) {
  switch (request.kind) {
    case 'metrics':
      return t('kdLineMetrics', { count: quote.purchased })
    case 'related': {
      // subjects: the keywords this purchase expands, the seeds or the selection.
      const subjects = quote.subjects.length || request.seeds?.length || seeds.length
      return t('kdLineRelated', {
        count: (request.limit ?? 100) * subjects,
        seeds: subjects.toLocaleString(locale),
      })
    }
    case 'competitor':
      return t('kdLineCompetitor', {
        domain: request.domain,
        count: quote.purchased || quote.reused,
      })
    case 'fanout':
      return quote.subjects.length && request.keys
        ? t('kdLineFanoutSelected', {
            count: quote.subjects.length,
            models: request.models.length,
          })
        : t('kdLineFanout', {
            prompts: request.scope === 'extended' ? 20 : 5,
            models: request.models.length,
          })
  }
}

// Purchases are unavailable: market data is not set up, or this installation's
// channel has no wallet for discovery yet. The server answers both the same way.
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
  results: (order: DiscoveryOrder) => void
}) {
  const { t, locale } = usePage()
  const orders = useOrders(discovery, run, false)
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
          <ul className="kd-receipts">
            {orders.data.orders.map((order) => (
              <li key={order.id}>
                <Button variant="row" onClick={() => choose(order.id)}>
                  <span className="tile teal">
                    <Icon name={icons[order.kind]} />
                  </span>
                  <span>
                    <strong>{t(titles[order.kind])}</strong>
                    <span className="sub">
                      {displayDate(order.acceptedAt ?? order.createdAt, locale)} ·{' '}
                      {t('kdFound', { count: order.found })}
                    </span>
                  </span>
                  <span className="kd-receipt-price">
                    <b title={t(order.chargedCents === null ? 'kdReceiptMaximum' : 'kdReceiptCharged')}>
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
  results: (order: DiscoveryOrder) => void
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
                  {data.state === 'cancelled' && data.chargedCents === 0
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
          {order && showsResults(order) && (
            <Button icon="filter" onClick={() => results(order)}>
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
