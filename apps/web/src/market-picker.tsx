import { useState, type ReactNode } from 'react'
import { Button, Notice, Select } from '@crawlfoundry/ui'
import {
  DocumentId,
  documentPage,
  ownerOf,
  type DocumentInfo,
  type DomainSnapshot,
  type MarketLinks,
} from '@crawlfoundry/contracts/documents'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { RequestError } from './api.ts'
import { linkChecks } from './market-export-data.ts'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { Pages, RemoveDocument } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery, ResultPanel } from './feature-state.tsx'
import { inScope, earlier, globalLinks, type MarketTarget } from './market-data.ts'
import { MarketImport } from './market-import.tsx'
import { MarketLibrary } from './market-library.tsx'
import { regionParams } from './keyword-region.ts'
import { periodStart } from './period.ts'

export type Catalog = {
  items: DocumentInfo[]
  choose: (id: string | undefined) => void
  current?: MarketExport[]
  prior?: MarketExport[]
}
type View<T> = (snapshot: T | null, previous: T | null, catalog: Catalog) => ReactNode
type Props = MarketTarget &
  (
    | { kind: 'domainSnapshot'; children: View<DomainSnapshot> }
    | { kind: 'marketLinks'; children: View<MarketLinks> }
  )

export function MarketPicker(props: Props) {
  const { site, search } = usePage()
  const domain = marketDomain(props.domain)
  if (!site.modules?.includes(ownerOf[props.kind]))
    return <>{props.children(null, null, { items: [], choose: () => {} })}</>
  return (
    <Picker
      key={JSON.stringify([
        site.workspaceId,
        site.accessRevision,
        props.kind,
        domain,
        props.market,
        search.zeit,
      ])}
      {...props}
      domain={domain}
    />
  )
}

export function useMarketWindow() {
  const { search } = usePage()
  const now = Date.now()
  const from = new Date(periodStart(search.zeit ?? '30', now)).toISOString().slice(0, 10)
  return { from, to: new Date(now).toISOString().slice(0, 10) }
}

function useSelected(target: MarketTarget, selected: string | undefined, from: string, to: string) {
  const { site, client } = usePage()
  const { kind } = target
  return useSiteQuery(
    ['market', target, selected, from, to],
    async (signal) => {
      async function read(value: string | undefined) {
        const key = DocumentId.safeParse(value)
        if (!key.success) throw new RequestError('not_found')
        const doc = await client.document(kind, key.data, signal)
        if (
          doc.workspaceId !== site.workspaceId ||
          doc.id !== key.data ||
          doc.kind !== kind ||
          (doc.body.kind !== 'domainSnapshot' && doc.body.kind !== 'marketLinks') ||
          doc.body.kind !== kind
        )
          throw new RequestError('proxy')
        return { record: doc, body: doc.body }
      }
      const { record, body } = await read(selected)
      if (!inScope(body, target, from, to)) return null
      if (body.partial || body.date === from) return { record, body, previous: null }
      const before = new Date(Date.parse(body.date) - 86400000).toISOString().slice(0, 10)
      const { origin, source, sourceVersion, delivery } = body
      const comparable = {
        origin,
        source,
        sourceVersion,
        delivery,
        depth: body.kind === 'domainSnapshot' ? body.depth : undefined,
        order: body.kind === 'domainSnapshot' ? body.order : undefined,
      }
      const index = await client.browse({ ...target, from, to: before, page: 1, comparable }, signal)
      if (index.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const previous = earlier(index.items, body)
      if (!previous) return { record, body, previous: null }
      const prior = await read(previous.id)
      if (
        !inScope(prior.body, target, from, before) ||
        !earlier([{ ...prior.record, snapshot: prior.body }], body)
      )
        throw new RequestError('proxy')
      return { record, body, previous: prior.body, prior: prior.record }
    },
    !!selected,
  )
}

// Share the picker's verified document query. An ID in the URL alone cannot establish global coverage.
export function useGlobalLink(domain: string | undefined, market: MarketTarget['market']) {
  const { search, site } = usePage()
  const { from, to } = useMarketWindow()
  const selected = domain && site.modules?.includes(ownerOf.marketLinks) ? search.linkDoc : undefined
  const result = useSelected({ kind: 'marketLinks', domain: domain ?? '', market }, selected, from, to)
  return result.isSuccess && result.data && globalLinks(result.data.body) ? selected : undefined
}

function Picker(props: Props) {
  const { kind, domain, market } = props
  const { site, client, t, locale, search, go, path } = usePage()
  const field = kind === 'domainSnapshot' ? 'marketDoc' : 'linkDoc'
  const selected = search[field]
  const [page, show] = useState(1)
  const [importing, open] = useState(false)
  const { from, to } = useMarketWindow()
  const pick = (id: string | undefined, extra?: string) =>
    go(path, {
      ...search,
      ...regionParams(market),
      kwLocation: market.location ?? undefined,
      [field]: id,
      ...(extra ? { [field === 'marketDoc' ? 'linkDoc' : 'marketDoc']: extra } : {}),
      page: undefined,
      filter: undefined,
      status: undefined,
      rule: undefined,
    })
  const target = { kind, domain, market }
  const input = { ...target, from, to, page }
  const list = useSiteQuery(['documents', input], async (signal) => {
    const index = await client.browse(input, signal)
    if (
      index.workspaceId !== site.workspaceId ||
      index.items.some(
        (item) =>
          item.workspaceId !== site.workspaceId ||
          item.kind !== kind ||
          !item.snapshot ||
          !inScope(item.snapshot, target, from, to),
      )
    )
      throw new RequestError('proxy')
    return index
  })
  const result = useSelected(target, selected, from, to)
  const index = list.isSuccess ? list.data : undefined
  const items = index?.items ?? []
  const current = result.data?.record
  const choices = current && !items.some((r) => r.id === current.id) ? [current, ...items] : items
  const options = choices.map((r) => ({
    value: String(r.id),
    label: r.snapshot
      ? [
          formatDay(r.snapshot.date, locale),
          r.kind === 'marketLinks' && globalLinks(r.snapshot) ? t('mlWorldwide') : null,
          r.snapshot.delivery === 'purchase'
            ? t('mkOrdered')
            : r.snapshot.delivery === 'library'
              ? t('mlLibrary')
              : null,
          [r.snapshot.source, r.snapshot.sourceVersion].filter(Boolean).join(' '),
          r.snapshot.origin === 'history' ? t('mkHistory') : t('mkSnapshot'),
          r.snapshot.partial ? t('mkPartial') : null,
          r.snapshot.total === 0 ? t('mlEmpty') : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : r.title,
  }))
  const label = t(kind === 'domainSnapshot' ? 'mkMarket' : 'mkLinks')
  const catalog = { items, choose: pick }
  const saved = (id: string, extra?: string) => {
    open(false)
    show(1)
    pick(id, extra)
  }
  return (
    <>
      {(site.canStart || choices.length > 0 || selected || page > 1) && (
        <div className="feature-row split mk-picker">
          <div className="feature-row">
            <strong>{label}</strong>
            {(selected || options.length > 0) && (
              <Select
                label={label}
                value={selected ?? ''}
                options={[
                  { value: '', label: t('mkDefault') },
                  ...(selected && !options.some((o) => o.value === selected)
                    ? [{ value: selected, label: t(result.isPending ? 'loading' : 'mkUnavailable') }]
                    : []),
                  ...options,
                ]}
                change={(id) => pick(id || undefined)}
              />
            )}
            {index && <Pages page={page} total={index.total} limit={documentPage} change={show} />}
            {current && <RemoveDocument record={current} done={() => pick(undefined)} />}
          </div>
          {site.canStart && (
            <div className="feature-row">
              <MarketLibrary
                key={JSON.stringify([path, search, from, to])}
                target={{ ...target, from, to }}
                stored={options}
                saved={saved}
              />
              <Button icon="plus" onClick={() => open(true)}>
                {t(kind === 'domainSnapshot' ? 'mkImport' : 'mkImportLinks')}
              </Button>
            </div>
          )}
        </div>
      )}
      {list.isError && <LoadProblem query={list} />}
      {result.isSuccess && result.data?.body.delivery === 'library' && (
        <p className="sub">{t('doLibrarySaved')}</p>
      )}
      {result.isSuccess && result.data?.body.delivery === 'purchase' && (
        <p className="sub">
          {t('mkOrderSaved')}
          {kind === 'marketLinks' && globalLinks(result.data.body) && ' ' + t('mlGlobalScope')}
        </p>
      )}
      {importing && site.canStart && (
        <MarketImport target={target} from={from} to={to} close={() => open(false)} saved={saved} />
      )}
      {!selected ? (
        props.children(null, null, catalog)
      ) : (
        <ResultPanel query={result}>
          {(data) => {
            if (!data)
              return (
                <Notice
                  title={t('mkUnavailable')}
                  action={<Button onClick={() => pick(undefined)}>{t('mkDefault')}</Button>}
                />
              )
            const { body, previous } = data
            if (props.kind === 'domainSnapshot' && body.kind === 'domainSnapshot')
              return props.children(body, previous?.kind === 'domainSnapshot' ? previous : null, catalog)
            if (props.kind === 'marketLinks' && body.kind === 'marketLinks') {
              return props.children(body, previous?.kind === 'marketLinks' ? previous : null, {
                ...catalog,
                current: linkChecks(data.record),
                prior: linkChecks(data.prior),
              })
            }
            return <Notice title={t('mkUnavailable')} />
          }}
        </ResultPanel>
      )}
    </>
  )
}
