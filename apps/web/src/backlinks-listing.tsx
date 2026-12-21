import { useState, type ReactNode } from 'react'
import { Badge, Button, Check, DataTable, Notice, type Column } from '@crawlfoundry/ui'
import { displayDate, useSessionPage, type Search } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { Pages } from './documents.tsx'
import { exportRows } from './delimited.ts'
import type { Evidence } from './backlinks-analysis.ts'
import type { LinkAudit } from './backlinks-audit.ts'
import { groupLinks, type Backlink, type LinkGroup, type LinkView } from './backlinks-data.ts'
import { LinkDetail } from './backlinks-details.tsx'
import { ImportedProof } from './backlinks-market.tsx'
import {
  linkDate,
  RecordFacts,
  recordColumns,
  useLinkExport,
  type LinkRecord,
} from './backlinks-proof.tsx'

export const linkViewNames = {
  links: 'blLinks',
  domain: 'blDomains',
  anchor: 'blAnchors',
  to: 'blPages',
  tld: 'blTlds',
  platform: 'blPlatforms',
} as const
const labels = {
  domain: 'blDomain',
  anchor: 'blAnchor',
  to: 'blDestination',
  tld: 'blTld',
  platform: 'blPlatform',
} as const
export const linkStatuses = { all: 'blAll', active: 'blActive', new: 'blNew', lost: 'blLost' } as const
const followLabel = (t: Translate, row: Backlink) =>
  t(row.follow === null ? 'blUnknown' : row.follow ? 'blFollow' : 'blNoFollow')
function LinkStatus({ row }: { row: Backlink }) {
  const { t } = useSessionPage()
  return (
    <Badge tone={row.lost ? 'red' : row.status === 'new' ? 'teal' : 'blue'}>
      {t(linkStatuses[row.status])}
    </Badge>
  )
}

function Address({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {url}
    </a>
  )
}

function AuditProof({ audit, url }: { audit: LinkAudit; url: string }) {
  const { t, locale, site, openSite, search } = useSessionPage()
  const page = audit.targets.get(url)
  if (!site || page?.status == null || audit.summary.workspaceId !== site.workspaceId)
    return t('blUnmeasured')
  return (
    <Button
      variant="link"
      onClick={() =>
        openSite(site, '/audit', {
          ansicht: 'urls',
          report: audit.summary.auditId,
          url: page.urlId,
          zeit: search.zeit,
        })
      }
    >
      {t('blAuditProof', { status: page.status, date: displayDate(audit.summary.checkedAt, locale) })}
    </Button>
  )
}

type RelatedLinks = {
  filter: (selection: Evidence) => void
  mixed: (url: string) => boolean
}

function Details({
  row,
  audit,
  record,
  related,
}: {
  row: Backlink
  audit?: LinkAudit | undefined
  record: LinkRecord
  related?: RelatedLinks | undefined
}) {
  const { t, locale } = useSessionPage()
  const [message, setMessage] = useState<'copied' | 'copyFailed'>()
  const output = useLinkExport(record, [row.from, row.to])
  function copy(url: string) {
    setMessage(undefined)
    output.run(() => {
      if (!navigator.clipboard) return setMessage('copyFailed')
      navigator.clipboard.writeText(url).then(
        () => setMessage('copied'),
        () => setMessage('copyFailed'),
      )
    })
  }
  return (
    <div className="stack">
      <div className="feature-row">
        <LinkStatus row={row} />
        <Badge>{followLabel(t, row)}</Badge>
      </div>
      <dl className="bl-details">
        <RecordFacts record={record} />
        <dt>{t('blSource')}</dt>
        <dd>
          <Address url={row.from} />
        </dd>
        <dt>{t('blDestination')}</dt>
        <dd>
          <Address url={row.to} />
        </dd>
        {row.imported && <ImportedProof item={row.imported} />}
        {audit && (
          <>
            <dt>{t('blAudit')}</dt>
            <dd>
              <AuditProof audit={audit} url={row.to} />
            </dd>
          </>
        )}
        <dt>{t('blAnchor')}</dt>
        <dd>{row.anchor ?? t('blNoAnchor')}</dd>
        <dt>{t('blFirst')}</dt>
        <dd>{linkDate(row.first, locale)}</dd>
        {row.lost && (
          <>
            <dt>{t('blLostDate')}</dt>
            <dd>{linkDate(row.lost, locale)}</dd>
          </>
        )}
      </dl>
      {!row.lost && related?.mixed(row.to) && (
        <Notice tone="amber" icon="warning" title={t('blMixed')} description={t('blMixedNote')} />
      )}
      {related && (
        <div className="feature-row">
          <Button icon="search" onClick={() => related.filter({ kind: 'from', value: row.from })}>
            {t('blOnlySource')}
          </Button>
          <Button icon="search" onClick={() => related.filter({ kind: 'destination', value: row.to })}>
            {t('blOnlyTarget')}
          </Button>
          <Button icon="search" onClick={() => related.filter({ kind: 'domain', value: row.domain })}>
            {t('blOnlyReferrer')}
          </Button>
          <Button icon="search" onClick={() => related.filter({ kind: 'text', value: row.anchor })}>
            {t('blOnlyPhrase')}
          </Button>
        </div>
      )}
      <div className="feature-row">
        <Button icon="copy" disabled={output.blocked} onClick={() => copy(row.from)}>
          {t('blCopySource')}
        </Button>
        <Button icon="copy" disabled={output.blocked} onClick={() => copy(row.to)}>
          {t('blCopyTarget')}
        </Button>
        <span className="sub" role="status">
          {message && t(message)}
        </span>
      </div>
      {output.problem}
      {row.lost && <Notice icon="link" title={t('blRecover')} />}
    </div>
  )
}

const size = 20

type Sort = { column: NonNullable<Search['linkSort']>; descending: boolean }
type Listing = {
  page: number
  record: LinkRecord
  change: (page: number, sort?: Sort) => void
  file: string
  nested?: boolean
}

// Order the full filtered snapshot first. Selected rows survive paging and
// exports use the order shown in this view.
function Rows<T>({
  rows,
  columns,
  exportLabels = [],
  title,
  id,
  cells,
  file,
  page,
  change,
  nested,
  record,
  detail,
}: Listing & {
  rows: T[]
  columns: Column<T>[]
  exportLabels?: string[]
  title: string
  id: (item: T) => string
  cells: (item: T) => (string | number | null)[]
  detail: (item: T) => ReactNode
}) {
  const { t, locale, search } = useSessionPage()
  const [selected, setSelected] = useState(new Set<string>())
  const [local, order] = useState<Sort>()
  const sort = nested ? local : { column: search.linkSort, descending: search.direction === 'desc' }
  const key = columns.find((c) => c.id === sort?.column)?.sort
  const collator = new Intl.Collator(locale, { numeric: true })
  const sorted = key
    ? rows.toSorted((a, b) => {
        const left = key(a),
          right = key(b)
        if (left === '' || right === '') return Number(left === '') - Number(right === '')
        const delta =
          typeof left === 'number' && typeof right === 'number'
            ? left - right
            : collator.compare(String(left), String(right))
        return sort?.descending ? -delta : delta
      })
    : rows
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / size)))
  const marked = sorted.filter((item) => selected.has(id(item)))
  const output = useLinkExport(record, [file, [...selected]])
  function download(items: T[]) {
    const proof = recordColumns(record, t)
    const labels = [...proof.map(([label]) => label), ...columns.map((c) => c.title), ...exportLabels]
    const values = proof.map(([, value]) => value)
    output.run(() => exportRows(file, [labels, ...items.map((item) => [...values, ...cells(item)])]))
  }
  const mark: Column<T> = {
    id: 'selection',
    title: t('blSelection'),
    mobile: true,
    display: (item) => (
      <Check
        hiddenLabel
        label={t('blSelect', { name: cells(item)[0] ?? '' })}
        checked={selected.has(id(item))}
        change={(checked) => {
          const next = new Set(selected)
          if (checked) next.add(id(item))
          else next.delete(id(item))
          setSelected(next)
        }}
      />
    ),
  }
  return (
    <>
      <DataTable
        caption={title}
        identify={id}
        detail={detail}
        rows={sorted.slice((current - 1) * size, current * size)}
        columns={[mark, ...columns]}
        empty={<Notice icon="search" title={t('blEmpty')} />}
        serverSort={{
          column: sort?.column ?? '',
          descending: sort?.descending ?? false,
          change: (column, descending) => {
            const next = { column: column as Sort['column'], descending }
            if (nested) order(next)
            change(1, next)
          },
        }}
      />
      {output.problem}
      {rows.length > 0 && (
        <div className="feature-row split feature-footer bl-footer">
          <Button icon="download" disabled={output.blocked} onClick={() => download(sorted)}>
            {t('blCsv')}
          </Button>
          <Pages page={current} total={rows.length} limit={size} change={change} />
        </div>
      )}
      {marked.length > 0 && (
        <div className="feature-row selection-bar bl-selection">
          <strong role="status">{t('blMarked', { count: marked.length })}</strong>
          {marked.length < sorted.length && (
            <Button variant="link" onClick={() => setSelected(new Set(sorted.map(id)))}>
              {t('blSelectAll', { count: sorted.length })}
            </Button>
          )}
          <Button icon="download" disabled={output.blocked} onClick={() => download(marked)}>
            {t('blExportSelection')}
          </Button>
          <Button variant="ghost" icon="close" onClick={() => setSelected(new Set())}>
            {t('blClearSelection')}
          </Button>
        </div>
      )}
    </>
  )
}

export type ListProps = Listing & {
  rows: Backlink[]
  audit?: LinkAudit | undefined
  related?: RelatedLinks | undefined
}

function httpColumn<T>(
  audit: LinkAudit | undefined,
  target: (row: T) => string,
  t: Translate,
  locale: Locale,
): Column<T>[] {
  if (!audit) return []
  const title = t('blHttp', { date: displayDate(audit.summary.checkedAt, locale) })
  return [
    {
      id: 'http',
      title,
      header: (
        <span className="bl-http" title={title}>
          HTTP
        </span>
      ),
      display: (row) => audit.targets.get(target(row))?.status ?? '–',
    },
  ]
}

function Links(props: ListProps) {
  const { t, locale } = useSessionPage()
  const [selected, choose] = useState<string>()
  const { audit } = props
  const imported = props.rows[0]?.imported
  return (
    <>
      <Rows
        {...props}
        title={t('blLinks')}
        exportLabels={
          imported ? [t('blPlatform'), t('blScoreName'), t('blScoreValue'), t('blScoreMax')] : []
        }
        detail={(r) =>
          r.id === selected ? (
            <LinkDetail title={t('blDetails')} close={() => choose(undefined)}>
              <Details row={r} audit={audit} record={props.record} related={props.related} />
            </LinkDetail>
          ) : null
        }
        id={(r) => r.id}
        columns={[
          {
            id: 'from',
            title: t('blSource'),
            mobile: true,
            sort: (r) => r.from,
            display: (r) => (
              <Button
                variant="link"
                aria-expanded={selected === r.id}
                onClick={() => choose(selected === r.id ? undefined : r.id)}
              >
                {r.from}
              </Button>
            ),
          },
          { id: 'to', title: t('blDestination'), sort: (r) => r.to, display: (r) => r.to },
          {
            id: 'anchor',
            title: t('blAnchor'),
            sort: (r) => r.anchor ?? '',
            display: (r) => r.anchor ?? '–',
          },
          {
            id: 'follow',
            title: t('blAttribute'),
            sort: (r) => followLabel(t, r),
            display: (r) => followLabel(t, r),
          },
          {
            id: 'status',
            title: t('blStatus'),
            mobile: true,
            sort: (r) => r.status,
            display: (r) => <LinkStatus row={r} />,
          },
          {
            id: 'first',
            title: t('blFirst'),
            sort: (r) => r.first ?? '',
            display: (r) => linkDate(r.first, locale),
          },
          {
            id: 'lost',
            title: t('blLostDate'),
            sort: (r) => r.lost ?? '',
            display: (r) => linkDate(r.lost, locale),
          },
          ...httpColumn<Backlink>(audit, (r) => r.to, t, locale),
          ...(imported
            ? [
                {
                  id: 'targetHttp',
                  title: t('blLinkChecks'),
                  header: (
                    <span className="bl-http" title={t('blLinkChecks')}>
                      HTTP
                    </span>
                  ),
                  display: (r: Backlink) => r.imported?.status ?? '–',
                },
              ]
            : []),
        ]}
        cells={(r) => [
          r.from,
          r.to,
          r.anchor,
          followLabel(t, r),
          t(linkStatuses[r.status]),
          r.first,
          r.lost,
          ...(audit ? [audit.targets.get(r.to)?.status ?? null] : []),
          ...(r.imported
            ? [
                r.imported.status ?? null,
                r.imported.platform ?? null,
                r.imported.authority?.name ?? null,
                r.imported.authority?.value ?? null,
                r.imported.authority?.max ?? null,
              ]
            : []),
        ]}
      />
    </>
  )
}

function Groups({ by, rows, ...props }: ListProps & { by: Exclude<LinkView, 'links'> }) {
  const { t, locale } = useSessionPage()
  const [selected, choose] = useState<string>()
  const [page, change] = useState(1)
  const grouped = groupLinks(rows, by)
  const domainCount: Column<LinkGroup> = {
    id: 'domains',
    title: t('blDomains'),
    numeric: true,
    sort: (r) => r.domains,
    display: (r) => r.domains.toLocaleString(locale),
  }
  const title = (r: LinkGroup) => r.key || t(by === 'platform' ? 'blNoPlatform' : 'blNoAnchor')
  const audit = by === 'to' ? props.audit : undefined
  const distribution = by === 'tld' || by === 'platform'
  const share = (r: LinkGroup) =>
    (r.links.length / rows.length).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  return (
    <>
      <Rows
        {...props}
        rows={grouped}
        title={t(linkViewNames[by])}
        detail={(r) =>
          r.key === selected ? (
            <LinkDetail title={title(r)} close={() => choose(undefined)}>
              {audit && <AuditProof audit={audit} url={r.key} />}
              <div className="bl-group feature-data">
                <Links
                  nested
                  record={props.record}
                  related={props.related}
                  audit={props.audit}
                  rows={r.links}
                  page={page}
                  change={change}
                  file={props.file + '-links'}
                />
              </div>
            </LinkDetail>
          ) : null
        }
        id={(r) => 'group-' + r.key}
        columns={[
          {
            id: 'group',
            title: t(labels[by]),
            mobile: true,
            sort: (r) => r.key,
            display: (r) => (
              <Button
                variant="link"
                aria-expanded={r.key === selected}
                onClick={() => {
                  change(1)
                  choose(r.key === selected ? undefined : r.key)
                }}
              >
                {title(r)}
              </Button>
            ),
          },
          {
            id: 'total',
            title: t('blTotal'),
            mobile: true,
            numeric: true,
            sort: (r) => r.links.length,
            display: (r) => (
              <>
                {r.links.length.toLocaleString(locale)}
                {distribution && <span className="bl-mobile-share sub">{share(r)}</span>}
              </>
            ),
          },
          ...(by === 'domain' ? [] : [domainCount]),
          ...(distribution
            ? [{ id: 'share', numeric: true, title: t('blShareLinks'), display: share }]
            : []),
          ...httpColumn<LinkGroup>(audit, (r) => r.key, t, locale),
          {
            id: 'active',
            title: t('blActive'),
            numeric: true,
            sort: (r) => r.active,
            display: (r) => r.active.toLocaleString(locale),
          },
          {
            id: 'new',
            title: t('blFirst'),
            numeric: true,
            sort: (r) => r.firstSeen,
            display: (r) => r.firstSeen.toLocaleString(locale),
          },
          {
            id: 'lost',
            title: t('blLost'),
            numeric: true,
            sort: (r) => r.lost,
            display: (r) => r.lost.toLocaleString(locale),
          },
        ]}
        cells={(r) => [
          title(r),
          r.links.length,
          ...(by === 'domain' ? [] : [r.domains]),
          ...(distribution ? [share(r)] : []),
          ...(audit ? [audit.targets.get(r.key)?.status ?? null] : []),
          r.active,
          r.firstSeen,
          r.lost,
        ]}
      />
    </>
  )
}

export function LinkListing({ view, ...props }: ListProps & { view: LinkView }) {
  return view === 'links' ? <Links {...props} /> : <Groups by={view} {...props} />
}
