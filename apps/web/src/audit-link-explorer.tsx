import { useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Panel } from '@crawlfoundry/ui'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { LinkFilter, PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress, type Placement } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { AuditSearch, useAuditSearch, useInsights } from './audit-state.tsx'
import { LinkTable } from './audit-link-table.tsx'
import { LinkGraph } from './audit-graph.tsx'
import { IssueCount, StatusBadge } from './audit-page-explorer.tsx'
import { LinksNotStored, useLinksReduced } from './audit-link-retention.tsx'

type Filters = { area?: Placement | undefined; rel?: LinkFilter | undefined; term?: string | undefined }

function Pager({
  page,
  total,
  change,
}: {
  page: number
  total: number
  change: (page: number) => void
}) {
  const { t } = usePage()
  const pages = Math.max(1, Math.ceil(total / 20))
  if (pages < 2) return null
  return (
    <div className="toolbar audit-pagination">
      <span className="sub" role="status">
        {t('auLinksPosition', { page, pages, total })}
      </span>
      <Button disabled={page <= 1} onClick={() => change(page - 1)}>
        {t('back')}
      </Button>
      <Button disabled={page >= pages} onClick={() => change(page + 1)}>
        {t('next')}
      </Button>
    </div>
  )
}

// One direction of a page's links, paged on the server with its own position.
function FocusList({
  auditId,
  urlId,
  side,
  filters,
  explore,
}: {
  auditId: AuditId
  urlId: UrlId
  side: 'in' | 'out'
  filters: Filters
  explore: (page: UrlId, side: 'in' | 'out') => void
}) {
  const { t, locale } = usePage()
  const [page, setPage] = useState(1)
  const query = useInsights(auditId, {
    part: 'links',
    focus: urlId,
    side,
    page: String(page),
    ...(filters.area ? { area: filters.area } : {}),
    ...(filters.rel && filters.rel !== 'all' ? { rel: filters.rel } : {}),
    ...(filters.term ? { term: filters.term } : {}),
  })
  const data = query.data
  return (
    <Panel
      className="audit-table ax-focus-list ax-fit"
      title={t(side === 'in' ? 'incoming' : 'outgoing')}
      tools={
        data && (
          <span className="sub">
            {t('axLinkTotals', {
              links: data.occurrences.toLocaleString(locale),
              pairs: data.total.toLocaleString(locale),
            })}
            {data.broken > 0 && (
              <>
                {' '}
                <Badge tone="red">{t('axBrokenCount', { count: data.broken })}</Badge>
              </>
            )}
          </span>
        )
      }
    >
      {data ? (
        <>
          <LinkTable
            auditId={auditId}
            rows={data.rows}
            mode={side}
            explore={explore}
            empty={<p className="ax-empty sub">{t(side === 'in' ? 'axNoIncoming' : 'axNoOutgoing')}</p>}
          />
          <Pager page={page} total={data.total} change={setPage} />
        </>
      ) : (
        query.status
      )}
    </Panel>
  )
}

// Incoming and outgoing links of one page side by side. Each linked page
// becomes the next focus, so the user can walk through the structure.
export function FocusLists({
  auditId,
  urlId,
  filters = {},
}: {
  auditId: AuditId
  urlId: UrlId
  filters?: Filters
}) {
  const { site, openSite } = usePage()
  const reduced = useLinksReduced(auditId)
  const explore = (page: UrlId, side: 'in' | 'out') =>
    openSite(site, '/audit', { ansicht: 'links', report: auditId, url: page, auditSide: side })
  const key = [urlId, filters.area, filters.rel, filters.term].join(':')
  // The page figures above stay. Only the single links are gone.
  if (reduced) return <LinksNotStored />
  return (
    <div className="ax-focus">
      <FocusList
        key={'in' + key}
        auditId={auditId}
        urlId={urlId}
        side="in"
        filters={filters}
        explore={explore}
      />
      <FocusList
        key={'out' + key}
        auditId={auditId}
        urlId={urlId}
        side="out"
        filters={filters}
        explore={explore}
      />
    </div>
  )
}

// Search a page to start from. Pages with the most incoming links come first.
function PagePicker({ auditId }: { auditId: AuditId }) {
  const { t, search, locale } = usePage()
  const update = useAuditSearch()
  const query = useInsights(auditId, {
    part: 'inventory',
    page: '1',
    order: 'incoming',
    direction: 'desc',
    ...(search.term ? { term: search.term } : {}),
  })
  return (
    <Panel className="audit-table ax-picker ax-fit" title={t('axPickPage')}>
      <div className="toolbar">
        <AuditSearch key={search.term ?? ''} label={t('axSearchPages')} />
      </div>
      {query.data ? (
        <DataTable<PageInsight>
          caption={t('axPickPage')}
          rows={query.data.rows}
          identify={(row) => row.urlId}
          empty={<p className="sub">{t('noHits')}</p>}
          columns={[
            {
              id: 'path',
              title: t('axUrlTitle'),
              mobile: true,
              display: (row) => (
                <div className="ax-page">
                  <Button
                    variant="link"
                    className="audit-url"
                    title={pageAddress(row)}
                    onClick={() => update({ url: row.urlId, auditSide: 'in', term: undefined })}
                  >
                    <bdi>{pageAddress(row)}</bdi>
                  </Button>
                  {row.facts?.title && <bdi className="sub">{row.facts.title}</bdi>}
                </div>
              ),
            },
            {
              id: 'status',
              title: t('httpShort'),
              display: (row) => <StatusBadge status={row.status} />,
            },
            {
              id: 'issues',
              title: t('findings'),
              numeric: true,
              display: (row) => <IssueCount rules={row.issues} />,
            },
            {
              id: 'in',
              title: t('axIn'),
              numeric: true,
              display: (row) => row.incoming.toLocaleString(locale),
            },
            {
              id: 'out',
              title: t('axOut'),
              numeric: true,
              display: (row) => row.outgoing.toLocaleString(locale),
            },
          ]}
        />
      ) : (
        query.status
      )}
    </Panel>
  )
}

function FocusHeader({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const { t, site, openSite, locale } = usePage()
  const update = useAuditSearch()
  const query = useInsights(auditId, { part: 'page', focus: urlId })
  const page = query.data?.page
  const facts: [string, ReactNode][] = page
    ? [
        [t('httpShort'), <StatusBadge status={page.status} />],
        [t('axIn'), page.incoming.toLocaleString(locale)],
        [t('axOut'), page.outgoing.toLocaleString(locale)],
        [t('axClickDepth'), page.graph ? (page.graph.depth ?? t('auUnreachable')) : '–'],
        [t('findings'), <IssueCount rules={page.issues} />],
      ]
    : []
  return (
    <section className="panel ax-focus-bar" aria-label={t('axPickPage')}>
      <div className="ax-focus-page">
        <strong className="audit-url" title={page && pageAddress(page)}>
          <bdi>{page ? pageAddress(page) : '…'}</bdi>
        </strong>
        {page?.facts?.title && <bdi className="sub">{page.facts.title}</bdi>}
      </div>
      <dl className="ax-focus-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="ax-focus-actions">
        <Button
          icon="document"
          onClick={() => openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: urlId })}
        >
          {t('pageDetails')}
        </Button>
        <Button icon="search" onClick={() => update({ url: undefined, term: undefined })}>
          {t('axOtherPage')}
        </Button>
      </div>
    </section>
  )
}

export function LinkExplorer({
  auditId,
  focus,
  filters,
}: {
  auditId: AuditId
  focus: UrlId | undefined
  filters: Filters
}) {
  const [graph, setGraph] = useState(false)
  const { t } = usePage()
  const reduced = useLinksReduced(auditId)
  if (!focus) return <PagePicker auditId={auditId} />
  return (
    <>
      <FocusHeader auditId={auditId} urlId={focus} />
      <FocusLists auditId={auditId} urlId={focus} filters={filters} />
      {!reduced && (
        <details
          className="panel ax-graph"
          open={graph}
          onToggle={(event) => setGraph(event.currentTarget.open)}
        >
          <summary>{t('auGraphView')}</summary>
          {graph && <FocusGraph auditId={auditId} urlId={focus} />}
        </details>
      )}
    </>
  )
}

function FocusGraph({ auditId, urlId }: { auditId: AuditId; urlId: UrlId }) {
  const incoming = useInsights(auditId, { part: 'links', focus: urlId, side: 'in', page: '1' })
  const outgoing = useInsights(auditId, { part: 'links', focus: urlId, side: 'out', page: '1' })
  if (!incoming.data) return incoming.status
  if (!outgoing.data) return outgoing.status
  const rows = [...incoming.data.rows, ...outgoing.data.rows]
  return rows.length ? <LinkGraph rows={rows} /> : null
}
