import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AuditId } from '@crawlfoundry/contracts/access'
import {
  crawlLogRows,
  type AuditCrawlLog,
  type CrawlLogQuery,
  type CrawlLogRow,
  type CrawlTimeline,
} from '@crawlfoundry/contracts/audit-crawl-log'
import { Badge, Button, DataTable, Pager, Segments, State } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { RequestError } from './api.ts'
import { duration, size } from './audit-performance-charts.tsx'
import { QueryState } from './audit-performance-lab.tsx'
import { ListFrame } from './audit-frame.tsx'
import { sameView } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'

export type Log<K extends AuditCrawlLog['part']> = Extract<AuditCrawlLog, { part: K }>

export function useCrawlLog<Q extends CrawlLogQuery>(
  query: Q,
  { enabled = true, every }: { enabled?: boolean; every?: number } = {},
) {
  const { client, site, generation } = usePage()
  const run = 'auditId' in query ? query.auditId : 'operationId' in query ? query.operationId : ''
  const queryKey = [
    'feature',
    generation,
    site.workspaceId,
    site.accessRevision,
    ...(every ? [] : [site.revision]),
    'audit-crawl-log',
    run,
    query,
  ]
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const value = await client.crawlLog(query, signal)
      if (value.workspaceId !== site.workspaceId || value.part !== query.part)
        throw new RequestError('not_found')
      return value as Log<Q['part']>
    },
    enabled,
    // The next rows of the same run replace the ones on screen once they are here, see useSiteQuery.
    placeholderData: (previous, before) =>
      before && sameView(before.queryKey, queryKey) ? previous : undefined,
    gcTime: 0,
    retry: false,
    ...(every ? { refetchInterval: every } : {}),
  })
}

export const clock = (time: number, locale: string, seconds = true) =>
  new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  }).format(time)

type LogView = 'all' | 'failed'
// Every request of the run, a fixed number of rows at a time. Pages without an answer stand
// beside them, the run keeps up to 50 of them.
export function RequestLog({ auditId, crawl }: { auditId: AuditId; crawl: CrawlTimeline['crawl'] }) {
  const { t, locale } = usePage()
  const [view, setView] = useState<LogView>('all')
  const [order, setOrder] = useState<'asc' | 'desc'>('asc')
  // The position after each page before this one.
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useCrawlLog({
    part: 'pages',
    auditId,
    order,
    size: String(crawlLogRows),
    ...(cursor ? { cursor } : {}),
  })
  const data = query.data
  const failed = crawl?.failedPages ?? []
  const missing = crawl?.failed ?? failed.length
  const all = view === 'all'
  return (
    <ListFrame
      className="cr-log"
      title={t('crLog')}
      tools={
        failed.length > 0 ? (
          <Segments<LogView>
            label={t('crLog')}
            value={view}
            options={[
              { value: 'all', label: t('crChecked'), count: data?.total.toLocaleString(locale) },
              {
                value: 'failed',
                label: t('crEnd_unreachable'),
                count: missing.toLocaleString(locale),
              },
            ]}
            change={setView}
          />
        ) : (
          data && (
            <span className="sub">{t('crLogged', { logged: data.logged, total: data.total })}</span>
          )
        )
      }
      foot={
        all
          ? data &&
            data.total > crawlLogRows && (
              <Pager
                compact
                page={cursors.length + 1}
                pageSize={crawlLogRows}
                total={data.total}
                text={pagerText(t, locale)}
                change={({ page }) => {
                  if (page <= cursors.length) setCursors(cursors.slice(0, page - 1))
                  // The rows on screen are still those of the page before.
                  else if (data.next && !query.isPlaceholderData) setCursors([...cursors, data.next])
                }}
              />
            )
          : missing > failed.length && (
              <p className="audit-foot sub">
                {t('crFailedShown', { shown: failed.length, total: missing })}
              </p>
            )
      }
    >
      {!all ? (
        <DataTable
          caption={t('crUnreachable')}
          rows={failed}
          identify={(row) => row.path}
          empty={null}
          columns={[
            {
              id: 'path',
              title: 'URL',
              mobile: true,
              display: (row) => (
                <bdi className="audit-url" title={row.path}>
                  {row.path}
                </bdi>
              ),
            },
            {
              id: 'reason',
              title: t('crReason'),
              mobile: true,
              display: (row) => <Badge tone="red">{t(`crFail_${row.reason}`)}</Badge>,
            },
          ]}
        />
      ) : !data ? (
        <QueryState query={query} />
      ) : (
        <RequestRows
          auditId={auditId}
          rows={data.rows}
          newest={order === 'desc'}
          sort={(newest) => {
            setOrder(newest ? 'desc' : 'asc')
            setCursors([])
          }}
        />
      )}
    </ListFrame>
  )
}

function RequestRows({
  auditId,
  rows,
  newest,
  sort,
}: {
  auditId: AuditId
  rows: CrawlLogRow[]
  newest: boolean
  sort: (newest: boolean) => void
}) {
  const { t, locale, site, openSite } = usePage()
  // Repeats and redirects of a request, also where their column has no room.
  const course = (row: CrawlLogRow) =>
    [
      row.tries && row.tries > 1 ? t('crTries') + ' ' + row.tries : '',
      row.hops ? t('crHops', { count: row.hops }) : '',
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <DataTable
      caption={t('crLog')}
      rows={rows}
      identify={(row) => row.ordinal + '/' + row.urlId}
      empty={<State title={t('noHits')} />}
      serverSort={{
        column: 'time',
        descending: newest,
        change: (_, descending) => sort(descending),
      }}
      columns={[
        {
          id: 'time',
          title: t('crTime'),
          mobile: true,
          sort: () => 0,
          display: (row) => (row.fetchedAt ? clock(row.fetchedAt, locale) : '#' + (row.ordinal + 1)),
        },
        {
          id: 'path',
          title: 'URL',
          mobile: true,
          display: (row) => (
            <Button
              variant="link"
              className="audit-url"
              title={row.path}
              onClick={() =>
                openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: row.urlId })
              }
            >
              <bdi>{row.path}</bdi>
            </Button>
          ),
        },
        {
          id: 'status',
          title: t('status'),
          mobile: true,
          display: (row) => (
            <span title={course(row) || undefined}>
              <Badge
                tone={
                  row.status >= 500 ? 'red' : row.status >= 400 ? 'amber' : row.hops ? 'blue' : 'teal'
                }
              >
                {row.status}
              </Badge>
            </span>
          ),
        },
        {
          id: 'ms',
          title: t('crMs'),
          numeric: true,
          mobile: true,
          display: (row) => duration(row.ms, locale),
        },
        {
          id: 'bytes',
          title: t('pfSize'),
          numeric: true,
          display: (row) => size(row.bytes, locale),
        },
        { id: 'depth', title: t('crDepth'), numeric: true, display: (row) => row.depth ?? '–' },
        {
          id: 'tries',
          title: t('crTries'),
          numeric: true,
          display: (row) =>
            row.tries == null
              ? '–'
              : row.tries + (row.hops ? ' · ' + t('crHops', { count: row.hops }) : ''),
        },
      ]}
    />
  )
}
