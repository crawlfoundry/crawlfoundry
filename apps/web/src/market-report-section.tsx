import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DocumentId, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import type { DomainReport } from '@crawlfoundry/contracts/domain-report'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import type { AnyLinkReport } from '@crawlfoundry/contracts/link-report'
import { Badge, Button, Dialog, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { RemoveDocument } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import { validOffers } from './market-library-data.ts'
import { useMarketWindow } from './market-picker.tsx'
import { MarketPurchase, OrderSummary, RecoverPurchase } from './market-purchase.tsx'
import {
  catalogEntries,
  documentKind,
  reportBody,
  reportKind,
  reportNames,
  sameReport,
  type BodyType,
  type ReportBody,
  type ReportRequest,
} from './market-report-data.ts'
import type { Locale } from './messages.ts'

export type Target = { domain: string; market: Market }
type Report = DomainReport | AnyLinkReport
export type Only<T extends Report['type']> = Extract<Report, { type: T }>

function useCatalog(
  kind: 'domainReport' | 'linkReport',
  target: Target,
  type?: BodyType,
  enabled = true,
) {
  const { client, site } = usePage()
  const { from, to } = useMarketWindow()
  const input = { kind, ...target, from, to, page: 1, ...(type && { reportType: type }) }
  return useSiteQuery(
    ['report-catalog', input],
    async (signal) => {
      const index = await client.browse(input, signal)
      if (
        index.workspaceId !== site.workspaceId ||
        index.items.some(
          (item) =>
            item.workspaceId !== site.workspaceId ||
            item.kind !== kind ||
            (type !== undefined && item.reportType !== type),
        )
      )
        throw new RequestError('proxy')
      return index
    },
    enabled,
  )
}

function useReport(type: BodyType, target: Target, id: string | undefined, enabled: boolean) {
  const { client, site } = usePage()
  const { from, to } = useMarketWindow()
  return useSiteQuery(
    ['market-report', type, target, id, from, to],
    async (signal) => {
      const key = DocumentId.safeParse(id)
      if (!key.success) throw new RequestError('not_found')
      const doc = await client.document(documentKind(type), key.data, signal)
      const body = reportBody(doc, site.workspaceId, key.data, type, { ...target, from, to })
      if (!body) throw new RequestError('proxy')
      return body
    },
    enabled && !!id,
  )
}

// Each module has its own dialog. A free check of saved data precedes any price.
export function ReportOrder({
  request,
  target,
  close,
  done,
}: {
  request: ReportRequest
  target: Target
  close: () => void
  done: (id: string) => void
}) {
  const { t, locale, site, client, data, generation } = usePage()
  const { from, to } = useMarketWindow()
  const selection: MarketSelection = {
    kind: reportKind(request.type),
    ...target,
    from,
    to,
    page: 1,
  }
  const { pending, run, problem, clear } = useCommand(JSON.stringify(request))
  const offers = useSiteQuery(['market-offers', selection], async (signal) => {
    const value = await client.marketOffers(selection, signal)
    if (
      !validOffers(value, selection, site.workspaceId) ||
      (value.order && (value.order.domain !== selection.domain || value.order.kind !== selection.kind))
    )
      throw new RequestError('proxy')
    return value
  })
  const list = offers.data
  const order = list?.order && sameReport(list.order.report, request) ? list.order : undefined
  const active = order?.state === 'queued' || order?.state === 'checking'
  const purchase = list?.enabled ? list.purchase : undefined
  const scope = JSON.stringify([
    data.identity.session,
    generation,
    site.workspaceId,
    site.accessRevision,
  ])
  const [attempt, remember] = useState<{ scope: string; quote: MarketQuote }>()
  const expected = attempt?.scope === scope && attempt.quote.id !== order?.id ? attempt.quote : undefined
  const { refetch } = offers
  const check = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
  }, [refetch])
  useOrderUpdates(active, check)
  const name = t(reportNames[request.type])
  function finish(id: string) {
    close()
    done(id)
  }
  return (
    <Dialog
      title={t('mrAddLabel', { name })}
      close={() => {
        if (!pending) close()
      }}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="stack">
        <div>
          <strong>
            <bdi>{target.domain}</bdi>
          </strong>
          <div className="sub">
            {[
              target.market.market,
              target.market.language,
              t(target.market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
              target.market.location,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="sub">
            {formatDay(from, locale)} – {formatDay(to, locale)}
          </div>
        </div>
        <p className="sub">{t('mrFree')}</p>
        {offers.isError ? (
          <LoadProblem error={offers.error} retry={check} />
        ) : !list ? (
          <Loading label={t('loading')} />
        ) : null}
        {order && !expected && <OrderSummary order={order} finish={finish} busy={pending} />}
        {expected ? (
          <RecoverPurchase
            quote={expected}
            purchase={active || order?.state === 'unresolved' ? undefined : purchase}
            selection={selection}
            report={request}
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
        ) : purchase ? (
          !active &&
          order?.state !== 'unresolved' && (
            <MarketPurchase
              key={JSON.stringify([purchase, order?.id, site.accessRevision, generation])}
              freeOption={false}
              purchase={purchase}
              selection={selection}
              report={request}
              busy={pending || offers.isFetching}
              run={run}
              check={check}
              accepted={(quote) => remember({ scope, quote })}
              finish={finish}
            />
          )
        ) : (
          list && !order && <Notice tone="amber" title={t('mrUnavailable')} />
        )}
        {problem}
        <Button variant="ghost" disabled={pending} onClick={close}>
          {t('close')}
        </Button>
      </div>
    </Dialog>
  )
}

function Coverage({ body }: { body: ReportBody }) {
  const { t, locale } = usePage()
  const { report, total, partial } = body
  const n = report.rows.length
  const fixed = report.type === 'totals' || report.type === 'linkTotals'
  const months = report.type === 'history' || report.type === 'linkHistory'
  return (
    <div className="feature-row split sub mr-meta">
      <span>
        {t('mrAsOf', { date: formatDay(body.date, locale) })} · {t('mkOrdered')}
      </span>
      <span>
        {fixed
          ? t('mrTotalsNote')
          : months
            ? t('mrSeparate')
            : total !== undefined && total > n
              ? t('mrSample', { n, total })
              : t(partial ? 'mrExcerpt' : 'mrComplete', { n })}
      </span>
      {partial && <Badge tone="amber">{t('mkPartial')}</Badge>}
    </div>
  )
}

function entryLabel(item: DocumentInfo, locale: Locale) {
  return [item.snapshot && formatDay(item.snapshot.date, locale), item.title].filter(Boolean).join(' · ')
}

export function Section({
  type,
  target,
  request = { type },
  lazy = false,
  tools,
  children,
}: {
  type: BodyType
  target: Target
  request?: ReportRequest | null
  lazy?: boolean
  tools?: ReactNode
  children: (report: Report, body: ReportBody) => ReactNode
}) {
  const { t, locale, site, search, go, path } = usePage()
  const kind = documentKind(type) === 'linkReport' ? 'linkReport' : 'domainReport'
  const shared = useCatalog(kind, target)
  // A deleted entry leaves at once, before the catalogue answers again.
  const [removed, remove] = useState<string>()
  const keep = (items: DocumentInfo[]) =>
    catalogEntries(items, type).filter((item) => item.id !== removed)
  const listed = shared.data ? keep(shared.data.items) : []
  // The shared page holds the newest entries. Ask for this module only when it is missing there.
  const deeper = !!shared.data && !listed.length && shared.data.total > shared.data.items.length
  const own = useCatalog(kind, target, type, deeper)
  const catalog = deeper ? own : shared
  const entries = deeper ? (own.data ? keep(own.data.items) : []) : listed
  // A receipt link names one saved document of this module. The read still checks its scope.
  const linked = search.modul === type ? search.reportDoc : undefined
  const [chosen, choose] = useState(linked)
  const [shown, show] = useState(!lazy || !!linked)
  const [ordering, order] = useState(false)
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (linked) place.current?.scrollIntoView({ block: 'start' })
  }, [linked])
  const id = chosen ?? entries[0]?.id
  const body = useReport(type, target, id, shown)
  const name = t(reportNames[type])
  const current = entries.find((item) => item.id === id)
  // A deleted or stale receipt link falls back to the newest saved entry and leaves the address.
  function forget(gone?: string) {
    if (gone) remove(gone)
    choose(undefined)
    if (linked) go(path, { ...search, reportDoc: undefined, modul: undefined })
  }
  const missing = body.error instanceof RequestError && body.error.code === 'not_found'
  return (
    <Panel
      className="mr-report"
      title={name}
      tools={
        <div className="feature-row">
          {current && (
            <RemoveDocument
              record={current}
              label={name + ' · ' + entryLabel(current, locale)}
              done={(gone) => {
                forget(gone.id)
                catalog.refetch().catch(() => undefined)
              }}
            />
          )}
          {site.canStart && (
            <Button
              icon={id ? 'refresh' : 'plus'}
              aria-label={t(id ? 'mrUpdateLabel' : 'mrAddLabel', { name })}
              disabled={!request}
              onClick={() => order(true)}
            >
              {t(id ? 'mrUpdate' : 'mrAdd')}
            </Button>
          )}
        </div>
      }
    >
      <div ref={place} className="feature-pad stack compact">
        {tools}
        {removed && <Notice icon="trash" title={t('drmRemoved')} />}
        {catalog.isError ? (
          <LoadProblem query={catalog} />
        ) : !catalog.data ? (
          <Loading label={t('loading')} />
        ) : !id ? (
          <Notice icon="search" title={t('mrMissing')} description={t('mrFree')} />
        ) : (
          <>
            {(entries.length > 1 || !current) && (
              <Select
                label={t('mrStored')}
                value={id}
                options={[
                  ...(current ? [] : [{ value: id, label: t('mrStored') }]),
                  ...entries.map((item) => ({ value: item.id, label: entryLabel(item, locale) })),
                ]}
                change={choose}
              />
            )}
            {!shown ? (
              <div className="feature-row split">
                <span className="sub">{current && entryLabel(current, locale)}</span>
                <Button icon="eye" aria-label={t('mrShowLabel', { name })} onClick={() => show(true)}>
                  {t('mrShow')}
                </Button>
              </div>
            ) : missing ? (
              <Notice
                tone="amber"
                icon="search"
                title={t('drmGone')}
                action={<Button onClick={() => forget()}>{t('drmCurrent')}</Button>}
              />
            ) : (
              <ResultPanel query={body}>
                {(value) => (
                  // Another saved report starts again with its own order, no search and page one.
                  <Fragment key={id}>
                    <Coverage body={value} />
                    {children(value.report, value)}
                  </Fragment>
                )}
              </ResultPanel>
            )}
          </>
        )}
      </div>
      {ordering && request && (
        <ReportOrder
          request={request}
          target={target}
          close={() => order(false)}
          done={(doc) => {
            remove(undefined)
            choose(doc)
            show(true)
            catalog.refetch().catch(() => undefined)
          }}
        />
      )}
    </Panel>
  )
}

export function PaidSection({ target }: { target: Target }) {
  const { t, site, go, path, search } = usePage()
  const [ordering, order] = useState(false)
  const name = t('mrPaid')
  if (!site.canStart) return null
  return (
    <Panel
      className="mr-report"
      title={name}
      tools={
        <Button icon="plus" aria-label={t('mrAddLabel', { name })} onClick={() => order(true)}>
          {t('mrAdd')}
        </Button>
      }
    >
      <p className="feature-pad sub">
        {t('mrPaidSaved')} {t('mrFree')}
      </p>
      {ordering && (
        <ReportOrder
          request={{ type: 'paid' }}
          target={target}
          close={() => order(false)}
          done={(id) =>
            go(path, {
              ...search,
              marketDoc: id,
              ansicht: 'daten',
              status: 'paid',
              filter: 'hits',
              page: undefined,
              kwPage: undefined,
            })
          }
        />
      )}
    </Panel>
  )
}
