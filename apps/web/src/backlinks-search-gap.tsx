import { useMemo, useState } from 'react'
import { Button, DataTable, Loading, Notice, Panel, type Column } from '@crawlfoundry/ui'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  pickLatestMarketLinks,
  searchGapRows,
  sortSearchGapRows,
  type SearchGapRow,
  type SearchGapSort,
  type SearchGapSortColumn,
} from '@crawlfoundry/contracts/link-gaps'
import { useLinkExport, type LinkSource } from './backlinks-proof.tsx'
import { useLatestBacklinks } from './backlinks-source.ts'
import {
  gapCsvRows,
  resolveSearchPeriod,
  storedSearchPeriodRequest,
} from './backlinks-search-gap-data.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { exportRows } from './delimited.ts'
import { linkChecks } from './market-export-data.ts'
import { Pages } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { selectedSpan } from './period.ts'

const pageSize = 20
const defaultSort: SearchGapSort = { column: 'clicks', descending: true }
const sortColumns: readonly SearchGapSortColumn[] = ['page', 'clicks', 'impressions', 'referringDomains']

function isGapSortColumn(value: string): value is SearchGapSortColumn {
  return (sortColumns as readonly string[]).includes(value)
}

function useLatestSiteMarketLinks() {
  const { site, client } = usePage()
  const enabled = site.modules?.includes('backlinks') === true
  const domain = marketDomain(site.domain)
  return useSiteQuery(
    ['latest-market-links', domain],
    async (signal) => {
      const index = await client.browse({ kind: 'marketLinks', domain, page: 1 }, signal)
      if (
        index.workspaceId !== site.workspaceId ||
        index.items.some(
          (item) =>
            item.workspaceId !== site.workspaceId ||
            item.kind !== 'marketLinks' ||
            item.snapshot?.domain !== domain,
        )
      )
        throw new RequestError('proxy')
      const best = pickLatestMarketLinks(index.items, domain)
      if (!best) return null
      const doc = await client.document('marketLinks', best.id, signal)
      if (
        doc.workspaceId !== site.workspaceId ||
        doc.id !== best.id ||
        doc.kind !== 'marketLinks' ||
        doc.body.kind !== 'marketLinks' ||
        doc.body.domain !== domain
      )
        throw new RequestError('proxy')
      return { list: doc.body, checks: linkChecks(doc) }
    },
    enabled,
  )
}

function SearchGapTable({
  rows,
  period,
  source,
}: {
  rows: readonly SearchGapRow[]
  period: Window
  source: LinkSource
}) {
  const { t, locale, site } = usePage()
  const output = useLinkExport(source, period)
  const [sort, setSort] = useState<SearchGapSort>(defaultSort)
  const [page, setPage] = useState(1)
  const sorted = useMemo(() => sortSearchGapRows(rows, sort, locale), [rows, sort, locale])
  const current = Math.min(page, Math.max(1, Math.ceil(sorted.length / pageSize)))
  const columns: Column<SearchGapRow>[] = [
    {
      id: 'page',
      title: t('msPageOne'),
      mobile: true,
      sort: (row) => row.page,
      display: (row) => <bdi>{row.page}</bdi>,
    },
    {
      id: 'clicks',
      title: t('msClicks'),
      mobile: true,
      numeric: true,
      sort: (row) => row.clicks,
      display: (row) => row.clicks.toLocaleString(locale),
    },
    {
      id: 'impressions',
      title: t('msImpressions'),
      numeric: true,
      sort: (row) => row.impressions,
      display: (row) => row.impressions.toLocaleString(locale),
    },
    {
      id: 'referringDomains',
      title: t('blDomains'),
      mobile: true,
      numeric: true,
      sort: (row) => row.referringDomains,
      display: (row) => row.referringDomains.toLocaleString(locale),
    },
  ]
  function download() {
    if (!sorted.length) return
    exportRows(
      `backlinks-search-gap-${site.domain}-${period.from}-${period.to}`,
      gapCsvRows(sorted, period, t),
    )
  }
  return (
    <Panel className="feature-data table-panel">
      <DataTable
        caption={t('blSearchGap')}
        identify={(row) => row.id}
        rows={sorted.slice((current - 1) * pageSize, current * pageSize)}
        columns={columns}
        empty={<Notice icon="search" title={t('blGapEmpty')} />}
        serverSort={{
          column: sort.column,
          descending: sort.descending,
          change: (column, descending) => {
            if (!isGapSortColumn(column)) return
            setSort({ column, descending })
            setPage(1)
          },
        }}
      />
      {output.problem}
      {sorted.length > 0 && (
        <div className="feature-row split feature-footer bl-footer">
          <Button icon="download" disabled={output.blocked} onClick={() => output.run(download)}>
            {t('blCsv')}
          </Button>
          <Pages page={current} total={sorted.length} limit={pageSize} change={setPage} />
        </div>
      )}
    </Panel>
  )
}

export function BacklinksSearchGap() {
  const { t, site, client, search } = usePage()
  const span = selectedSpan(search.zeit) ?? 30
  const googleEnabled = site.modules?.includes('googleSearch') === true
  const linksQuery = useLatestBacklinks()
  const marketQuery = useLatestSiteMarketLinks()
  const searchQuery = useSiteQuery(
    ['source', 'googleSearch'],
    async (signal) => {
      const state = await client.source('googleSearch', signal)
      if (state.workspaceId !== site.workspaceId || state.feature !== 'googleSearch')
        throw new RequestError('proxy')
      return state
    },
    googleEnabled,
  )
  const searchState = googleEnabled && searchQuery.isSuccess ? searchQuery.data : undefined
  const periodRequest = storedSearchPeriodRequest({
    enabled: googleEnabled,
    state: searchState,
    workspaceId: site.workspaceId,
    span,
    indicator: site.indicators?.search,
  })
  const periodQuery = useSiteQuery(
    ['measurement-period', periodRequest],
    async (signal) => {
      if (!periodRequest) return null
      const result = await client.sourcePeriod(periodRequest, signal)
      if (
        result.workspaceId !== site.workspaceId ||
        result.feature !== 'googleSearch' ||
        result.span !== span ||
        result.key !== periodRequest.key
      )
        throw new RequestError('proxy')
      return result
    },
    !!periodRequest,
  )

  const queries = [
    linksQuery,
    marketQuery,
    ...(googleEnabled ? [searchQuery] : []),
    ...(periodRequest ? [periodQuery] : []),
  ]
  const failed = queries.find((query) => query.isError)
  if (failed)
    return (
      <LoadProblem
        error={failed.error}
        retry={() => {
          for (const query of queries) if (query.isError) query.refetch().catch(() => undefined)
        }}
      />
    )
  if (queries.some((query) => query.isPending)) return <Loading label={t('loading')} />

  const local = linksQuery.data?.body
  const market = marketQuery.data
  const source = market ?? (local && { list: local })
  const searchPages = resolveSearchPeriod({
    enabled: googleEnabled,
    state: searchState,
    workspaceId: site.workspaceId,
    span,
    indicator: site.indicators?.search,
    periodResult: periodRequest ? periodQuery.data : undefined,
  })

  if (!source && searchPages.status === 'missing')
    return <Notice icon="search" title={t('blGapNoSources')} />
  if (!source) return <Notice icon="search" title={t('blGapNoBacklinks', { domain: site.domain })} />
  if (searchPages.status === 'missing') return <Notice icon="search" title={t('blGapNoSearch')} />

  const inventories = local && market ? [local, market.list] : [source.list]
  const rows = searchGapRows(searchPages.pages, inventories, marketDomain(site.domain))
  return (
    <SearchGapTable
      key={JSON.stringify([site.workspaceId, search.zeit ?? '30'])}
      rows={rows}
      source={source}
      period={searchPages.period}
    />
  )
}
