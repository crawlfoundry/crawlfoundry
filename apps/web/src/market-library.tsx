import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { documentPage, ownerOf } from '@crawlfoundry/contracts/documents'
import type { MarketOffer, MarketReceipt, MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { Badge, Button, Dialog, Loading, Notice, Select } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import { validOffers } from './market-library-data.ts'
import { MarketPurchase, OrderSummary, RecoverPurchase } from './market-purchase.tsx'
import { reportLink, reportOwner } from './market-report-data.ts'

type Props = {
  stored: { value: string; label: string }[]
  target: Omit<MarketSelection, 'page'>
  saved: (id: string, extra?: string) => void
}

function source({ info }: MarketOffer) {
  return [info.source, info.sourceVersion].filter(Boolean).join(' ')
}

function useOffers(selection: MarketSelection, enabled: boolean) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['market-offers', selection],
    async (signal) => {
      const data = await client.marketOffers(selection, signal)
      if (
        !validOffers(data, selection, site.workspaceId) ||
        (data.order && (data.order.domain !== selection.domain || data.order.kind !== selection.kind))
      )
        throw new RequestError('proxy')
      return data
    },
    enabled && site.canStart,
  )
}

function useLibraryOrder(offers: ReturnType<typeof useOffers>, open: boolean) {
  const { site, data, generation } = usePage()
  const list = offers.isSuccess ? offers.data : undefined
  const order = list?.order
  const active = order?.state === 'queued' || order?.state === 'checking'
  const scope = JSON.stringify([
    data.identity.session,
    generation,
    site.workspaceId,
    site.accessRevision,
  ])
  const [attempt, remember] = useState<{ scope: string; quote: MarketQuote }>()
  const expected = attempt?.scope === scope && attempt.quote.id !== order?.id ? attempt.quote : undefined
  const expectOrder = (quote: MarketQuote) => remember({ scope, quote })
  useLayoutEffect(() => {
    if (attempt && !expected) remember(undefined)
  }, [attempt, expected])
  const { refetch } = offers
  const check = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }, [refetch])
  useOrderUpdates(open && active, check)
  return { list, order, active, expected, expectOrder, remember, check }
}
function useCompanionOffer(target: Props['target'], item: MarketOffer | undefined) {
  const { site } = usePage()
  const { from, to } = target
  const domainData = target.kind === 'domainSnapshot'
  const info = item?.info
  const [pair, setPair] = useState<string>()
  const [pairPage, setPairPage] = useState(1)
  const second: MarketSelection = {
    ...target,
    kind: domainData ? 'marketLinks' : 'domainSnapshot',
    from: info?.date ?? from,
    to: info?.date ?? to,
    page: pairPage,
  }
  const canPair = site.modules?.includes(ownerOf[second.kind])
  const matches = useOffers(second, !!canPair && !!item && pair !== undefined)
  const companion =
    matches.isSuccess && canPair ? matches.data.items.find((other) => other.token === pair) : undefined
  return { pair, setPair, setPairPage, pairPage, second, canPair, matches, companion }
}

export function MarketLibrary({ target, saved, stored }: Props) {
  const { t, locale, site, client, feed, generation, openSite, search } = usePage()
  const [open, show] = useState(false)
  const [page, changePage] = useState(1)
  const [token, choose] = useState<string>()
  const [warning, warn] = useState<'mlUnknown' | 'mlPairUnknown' | 'mlFetchUnknown' | 'mlNoMatch'>()
  const { pending, run, problem, clear } = useCommand(token)
  const recovery = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const lifetime = new AbortController()
    recovery.current = lifetime
    return () => lifetime.abort()
  }, [])
  const selection = { ...target, page }
  const offers = useOffers(selection, true)
  const { kind, domain, market, from, to } = target
  const domainData = kind === 'domainSnapshot'
  const label = t(domainData ? 'mlDomain' : 'mlLinks')
  const { list, order, active, expected, expectOrder, remember, check } = useLibraryOrder(offers, open)
  const gateway = token ? undefined : list?.gateway
  const purchase = token || !list?.enabled ? undefined : list.purchase
  const item = list?.items.find((entry) => entry.token === token)
  const info = item?.info
  const { pair, setPair, pairPage, setPairPage, second, canPair, matches, companion } =
    useCompanionOffer(target, item)
  if (!site.canStart || (offers.isSuccess && !offers.data.enabled && !order && !expected)) return null
  function resetPair() {
    setPair(undefined)
    setPairPage(1)
    warn(undefined)
    clear()
  }
  const day = (date: string) => formatDay(date, locale)
  const numberOf = (entry: MarketOffer) =>
    entry.count === 0
      ? t('mlEmpty')
      : t(entry.info.depth !== undefined ? 'mkTerms' : 'mkLinkCount', { count: entry.count })
  function retry(query: ReturnType<typeof useOffers>) {
    return (
      <Button
        icon="refresh"
        disabled={query.isFetching || pending}
        onClick={() => {
          query.refetch().catch(() => undefined)
        }}
      >
        {t('mlRetry')}
      </Button>
    )
  }
  function options(query: ReturnType<typeof useOffers>, companionList = false) {
    if (query.isError) return retry(query)
    if (!query.data) return <Loading label={t('loading')} />
    const { items, total } = query.data
    if (!companionList && (gateway || purchase || order) && !total) return null
    const selected = companionList ? pair : token
    const index = items.findIndex((entry) => entry.token === selected)
    const label = t(companionList ? 'mlCompanion' : 'mlChoose')
    function select(value: string) {
      if (companionList) {
        setPair(value)
        clear()
        warn(undefined)
      } else {
        resetPair()
        choose(value || undefined)
      }
    }
    return (
      <>
        {!items.length ? (
          <Notice title={t(companionList ? 'mlNoPair' : 'mlNoResults')} />
        ) : (
          <>
            {!companionList && <p>{t('mlIntro')}</p>}
            <Select
              label={label}
              disabled={pending || query.isFetching}
              value={index < 0 ? '' : String(index)}
              options={[
                { value: '', label },
                ...items.map((entry, i) => ({
                  value: String(i),
                  label: [
                    day(entry.info.date),
                    source(entry),
                    numberOf(entry),
                    entry.info.depth && t('mlDepth') + ' ' + entry.info.depth,
                    t(entry.info.origin === 'history' ? 'mkHistory' : 'mkSnapshot'),
                    entry.info.partial && t('mkPartial'),
                    entry.documentId && t('mlStored'),
                  ]
                    .filter(Boolean)
                    .join(' · '),
                })),
              ]}
              change={(value) => select(value === '' ? '' : (items[Number(value)]?.token ?? ''))}
            />
          </>
        )}
        {!pending && (
          <Pages
            limit={documentPage}
            page={companionList ? pairPage : page}
            total={total}
            change={(next) => {
              select('')
              if (companionList) setPairPage(next)
              else changePage(next)
            }}
          />
        )}
      </>
    )
  }

  function reset() {
    choose(undefined)
    resetPair()
  }
  function close() {
    show(false)
    changePage(1)
    reset()
  }
  function finish(id: string, extra?: string) {
    close()
    saved(id, extra)
  }
  // A module order is no library snapshot. It opens the view that shows it.
  const addition = order?.report && order.report.type !== 'paid' ? order.report : undefined
  function openOrder(id: string) {
    if (!addition) return finish(id)
    close()
    const place = reportLink(addition, id, target, search.zeit)
    openSite(site, place.path, place.search)
  }
  function receipt(result: MarketReceipt, request: MarketSelection) {
    if (result.workspaceId !== site.workspaceId || result.kind !== request.kind)
      throw new RequestError('proxy')
    return result.documentId
  }
  function fetchSnapshot() {
    if (!gateway || offers.isFetching || pending) return
    warn(undefined)
    run(
      async () => {
        try {
          const result = await client.fetchMarket({
            selection,
            token: gateway.token,
            confirmed: true,
            maximumCents: 0,
          })
          return { id: receipt(result, selection) }
        } catch (error) {
          if (error instanceof RequestError && ['forbidden', 'unauthorized'].includes(error.code))
            throw error
          return { missing: error instanceof RequestError && error.code === 'not_found' }
        }
      },
      (result) => {
        if (result.id) return finish(result.id)
        warn(result.missing ? 'mlNoMatch' : 'mlFetchUnknown')
        // Refresh local offers only. Another external request requires fresh consent.
        offers.refetch().catch(() => undefined)
      },
    )
  }
  async function save(entry: MarketOffer, request: MarketSelection) {
    if (entry.documentId) return entry.documentId
    try {
      const result = await client.takeMarket({
        selection: request,
        token: entry.token,
        confirmed: true,
        maximumCents: 0,
      })
      return receipt(result, request)
    } catch (error) {
      if (error instanceof RequestError && ['forbidden', 'unauthorized'].includes(error.code))
        throw error
      // Only read back the exact token. Losing a receipt must never resubmit a different selection.
      const signal = recovery.current?.signal
      if (!signal || signal.aborted || feed.getSnapshot().generation !== generation) return
      const checked = await client.marketOffers(request, signal).catch(() => undefined)
      if (!checked || !validOffers(checked, request, site.workspaceId)) return
      return checked.items.find((match) => match.token === entry.token)?.documentId
    }
  }

  const blocked =
    !item || pending || offers.isFetching || (pair !== undefined && (!companion || matches.isFetching))
  function take() {
    if (!item || blocked) return
    if (item.documentId && (!companion || companion.documentId))
      return finish(item.documentId, companion?.documentId ?? undefined)
    warn(undefined)
    run(
      () => Promise.all([save(item, selection), companion ? save(companion, second) : undefined]),
      ([id, extra]) => {
        if (id && (!companion || extra)) finish(id, extra ?? undefined)
        else {
          if (!companion) reset()
          warn(companion ? 'mlPairUnknown' : 'mlUnknown')
          offers.refetch().catch(() => undefined)
          if (companion) matches.refetch().catch(() => undefined)
        }
      },
    )
  }

  function renderPurchase() {
    return expected ? (
      <RecoverPurchase
        quote={expected}
        purchase={active || order?.state === 'unresolved' ? undefined : purchase}
        selection={selection}
        busy={pending || offers.isFetching}
        run={run}
        check={check}
        finish={finish}
        clear={() => {
          remember(undefined)
          clear()
          check()
        }}
      />
    ) : (
      purchase && !active && order?.state !== 'unresolved' && (
        <MarketPurchase
          key={JSON.stringify([page, purchase, order?.id, site.accessRevision, generation])}
          freeOption={!!list?.total || !!gateway}
          purchase={purchase}
          selection={selection}
          busy={pending || offers.isFetching}
          run={run}
          check={check}
          accepted={expectOrder}
          finish={finish}
        />
      )
    )
  }

  function renderSnapshot() {
    return (
      item &&
      info && (
        <div className="stack compact">
          <div className="feature-row">
            {info.date < to && <Badge tone="amber">{t('mlOld')}</Badge>}
            <Badge tone={info.partial ? 'amber' : 'neutral'}>
              {t(info.partial ? 'mkPartial' : 'mkComplete')}
            </Badge>
            {item.documentId && <Badge tone="teal">{t('mlStored')}</Badge>}
          </div>
          <dl className="confirmation">
            <dt>{t('mkSource')}</dt>
            <dd>
              <bdi>{source(item)}</bdi>
            </dd>
            <dt>{t('mkDate')}</dt>
            <dd>{day(info.date)}</dd>
            <dt>{t('mkOrigin')}</dt>
            <dd>{t(info.origin === 'history' ? 'mkHistory' : 'mkSnapshot')}</dd>
            {info.depth !== undefined && (
              <>
                <dt>{t('mlDepth')}</dt>
                <dd>{info.depth}</dd>
              </>
            )}
          </dl>
          <strong>
            {numberOf(item)}
            {info.total !== undefined &&
              info.total > item.count &&
              ' ' + t('mlTotal', { total: info.total.toLocaleString(locale) })}
          </strong>
          {!item.documentId && <p className="sub">{t('mlLocation', { site: site.domain })}</p>}
          {canPair &&
            (pair === undefined ? (
              <Button variant="ghost" disabled={pending} onClick={() => setPair('')}>
                {t(domainData ? 'mlFindLinks' : 'mlFindDomain')}
              </Button>
            ) : (
              <div className="stack compact">
                <div className="feature-row split">
                  <strong>{t(domainData ? 'mlAddLinks' : 'mlAddDomain')}</strong>
                  <Button variant="ghost" disabled={pending} onClick={resetPair}>
                    {t('mlSingle')}
                  </Button>
                </div>
                {options(matches, true)}
                {companion && (
                  <>
                    <span className="sub">
                      {t('mlPairInfo', { date: day(info.date), site: site.domain })}
                    </span>
                    <strong>
                      {t('mlPairCost', {
                        stored: Number(!!item.documentId) + Number(!!companion.documentId),
                        fresh: Number(!item.documentId) + Number(!companion.documentId),
                      })}
                    </strong>
                  </>
                )}
              </div>
            ))}
        </div>
      )
    )
  }

  function renderActions() {
    return (
      <div className="feature-row split">
        <Button variant="ghost" disabled={pending} onClick={close}>
          {t('close')}
        </Button>
        {gateway && (
          <Button
            icon={pending ? 'loading' : 'check'}
            disabled={pending || offers.isFetching}
            onClick={fetchSnapshot}
          >
            {t(domainData ? 'mlFetchDomain' : 'mlFetchLinks')}
          </Button>
        )}
        {!gateway && (!purchase || item) && list && list.items.length > 0 && (
          <Button
            icon={pending ? 'loading' : item?.documentId ? 'folder' : 'check'}
            disabled={blocked}
            onClick={take}
          >
            {t(
              pair !== undefined
                ? item?.documentId && companion?.documentId
                  ? 'mlOpenPair'
                  : 'mlSavePair'
                : item?.documentId
                  ? 'mlOpen'
                  : 'mlSave',
            )}
          </Button>
        )}
      </div>
    )
  }

  if (!open)
    return list || expected ? (
      <Button icon="folder" onClick={() => show(true)}>
        {label}
      </Button>
    ) : offers.isError ? (
      retry(offers)
    ) : null
  return (
    <Dialog
      title={label}
      close={() => {
        if (!pending) close()
      }}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="stack">
        <div>
          <strong>
            <bdi>{domain}</bdi>
          </strong>
          <div className="sub">
            {[
              market.market,
              market.language,
              t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
              market.location,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="sub">
            {day(from)} – {day(to)}
          </div>
        </div>
        {(gateway || purchase || order) && stored.length > 0 && (
          <Select
            label={t('mlReuse')}
            value=""
            disabled={pending}
            options={[{ value: '', label: t('mlOpen') }, ...stored]}
            change={(id) => {
              if (stored.some((row) => row.value === id)) finish(id)
            }}
          />
        )}
        {options(offers)}
        {order && !expected && (
          <OrderSummary
            order={order}
            finish={openOrder}
            busy={pending}
            locked={!!addition && !site.modules?.includes(reportOwner(addition.type))}
          />
        )}
        {renderPurchase()}
        {gateway && (
          <div className="stack compact">
            <p>
              <strong>{t('mlConsent', { host: gateway.host })}</strong>
            </p>
            <div className="sub">{t('mlCoverage', { site: site.domain })}</div>
          </div>
        )}
        {renderSnapshot()}
        {warning && <Notice tone="amber" alert title={t(warning)} />}
        {problem}
        {renderActions()}
      </div>
    </Dialog>
  )
}
