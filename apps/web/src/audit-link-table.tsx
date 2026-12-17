import { useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Icon, type Column } from '@crawlfoundry/ui'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage } from './context.ts'
import { useInsights } from './audit-state.tsx'

export const linkIdentity = (row: LinkInsight) =>
  JSON.stringify([
    row.source.urlId,
    row.target.urlId,
    row.placement,
    row.requested,
    row.flags,
    row.anchor,
    row.emptyAnchor,
  ])

// Page titles for the endpoints on screen, in at most two bounded lookups.
export function usePageTitles(auditId: AuditId, rows: LinkInsight[]) {
  const ids = [...new Set(rows.flatMap((row) => [row.source.urlId, row.target.urlId]))]
  const first = ids.slice(0, 20),
    second = ids.slice(20, 40)
  const a = useInsights(auditId, { part: 'titles', ids: first.join(',') }, first.length > 0)
  const b = useInsights(auditId, { part: 'titles', ids: second.join(',') }, second.length > 0)
  return new Map<UrlId, string | null>(
    [...(a.data?.rows ?? []), ...(b.data?.rows ?? [])].map((row) => [row.urlId, row.title]),
  )
}

export function TargetStatus({ row }: { row: LinkInsight }) {
  const { t } = usePage()
  if (row.status === null) return <span className="sub">{t('notMeasured')}</span>
  if (row.status >= 400) return <Badge tone="red">{row.status}</Badge>
  if (row.requested) return <Badge tone="amber">{t('axRedirected')}</Badge>
  return <Badge tone="teal">{row.status}</Badge>
}

export function LinkAttributes({ row }: { row: LinkInsight }) {
  const { t } = usePage()
  const rel = ['nofollow', 'sponsored', 'ugc'].filter((_, index) => row.flags & (1 << index))
  return (
    <div className="audit-flags">
      <span className="audit-tag">{t(`place_${row.placement}`)}</span>
      {rel.map((key) => (
        <span className="audit-tag ax-warn" key={key}>
          {key}
        </span>
      ))}
      {row.targetNoindex && <span className="audit-tag ax-warn">noindex</span>}
      {row.canonical && <span className="audit-tag">{t('auTargetCanonical')}</span>}
      {row.weak && <span className="audit-tag">{t('auTargetWeak')}</span>}
    </div>
  )
}

function Endpoint({
  page,
  title,
  open,
  note,
}: {
  page: LinkInsight['source']
  title: string | null | undefined
  open: () => void
  note?: string | null
}) {
  const { t } = usePage()
  return (
    <div className="ax-page">
      <Button
        variant="link"
        className="audit-url"
        aria-label={t('axExplore', { path: page.path })}
        title={page.path}
        onClick={open}
      >
        <bdi>{page.path}</bdi>
      </Button>
      {title && <bdi className="sub">{title}</bdi>}
      {note && (
        <span className="sub">
          {t('auOriginal')} <bdi>{note}</bdi>
        </span>
      )}
    </div>
  )
}

// One table for every link list. "all" shows both ends, "in" the linking page
// and "out" the linked page. Every path opens that page in the link explorer.
export function LinkTable({
  auditId,
  rows,
  mode,
  explore,
  empty,
}: {
  auditId: AuditId
  rows: LinkInsight[]
  mode: 'all' | 'in' | 'out'
  explore: (page: UrlId, side: 'in' | 'out') => void
  empty: ReactNode
}) {
  const { t, locale } = usePage()
  const titles = usePageTitles(auditId, rows)
  const source: Column<LinkInsight> = {
    id: 'source',
    title: t('auSourcePage'),
    mobile: true,
    display: (row) => (
      <Endpoint
        page={row.source}
        title={titles.get(row.source.urlId)}
        open={() => explore(row.source.urlId, 'out')}
      />
    ),
  }
  const target: Column<LinkInsight> = {
    id: 'target',
    title: t('auTargetPage'),
    mobile: true,
    display: (row) => (
      <Endpoint
        page={row.target}
        title={titles.get(row.target.urlId)}
        note={row.requested}
        open={() => explore(row.target.urlId, 'in')}
      />
    ),
  }
  const [opened, setOpened] = useState<string[]>([])
  const anchor: Column<LinkInsight> = {
    id: 'anchor',
    title: t('auAnchor'),
    display: (row) =>
      row.emptyAnchor ? (
        <Badge tone="amber">{t('auEmptyAnchor')}</Badge>
      ) : (
        <bdi className="ax-clip" title={row.anchor ?? undefined}>
          {row.anchor ?? '–'}
        </bdi>
      ),
  }
  // A run without HTTP measurement leaves the status column out.
  const status: Column<LinkInsight>[] = rows.some((row) => row.status !== null)
    ? [
        {
          id: 'status',
          title: t('axTargetStatus'),
          display: (row: LinkInsight) => <TargetStatus row={row} />,
        },
      ]
    : []
  // One direction of a page keeps three columns. Placement, attributes and
  // repetitions open in a row below instead of widening the table.
  const compact = mode !== 'all'
  const columns: Column<LinkInsight>[] = compact
    ? [
        mode === 'in' ? source : target,
        anchor,
        ...status,
        {
          id: 'more',
          title: '',
          header: <span className="sr">{t('asLinkDetails')}</span>,
          display: (row) => {
            const id = linkIdentity(row)
            const open = opened.includes(id)
            return (
              <Button
                variant="ghost"
                className="ax-row-toggle"
                aria-expanded={open}
                aria-label={t('asLinkDetails')}
                title={t('asLinkDetails')}
                onClick={() =>
                  setOpened((ids) => (open ? ids.filter((value) => value !== id) : [...ids, id]))
                }
              >
                <Icon name="expand" />
              </Button>
            )
          },
        },
      ]
    : [
        source,
        { id: 'arrow', title: '', display: () => <Icon name="right" /> },
        target,
        anchor,
        { id: 'attributes', title: t('axPlacement'), display: (row) => <LinkAttributes row={row} /> },
        ...status,
        {
          id: 'count',
          title: t('auOccurrences'),
          numeric: true,
          display: (row) => row.count.toLocaleString(locale),
        },
      ]
  return (
    <DataTable
      caption={t('auLinks')}
      rows={rows}
      identify={linkIdentity}
      columns={columns}
      empty={empty}
      {...(compact
        ? {
            detail: (row: LinkInsight) =>
              opened.includes(linkIdentity(row)) ? (
                <dl className="ax-row-facts">
                  <div>
                    <dt>{t('axPlacement')}</dt>
                    <dd>
                      <LinkAttributes row={row} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('auOccurrences')}</dt>
                    <dd>{row.count.toLocaleString(locale)}</dd>
                  </div>
                </dl>
              ) : null,
          }
        : {})}
    />
  )
}
