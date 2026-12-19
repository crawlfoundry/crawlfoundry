import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Check,
  Field,
  Notice,
  Panel,
  Select,
  Tabs,
  type Column,
} from '@crawlfoundry/ui'
import { displayDate, useSessionPage, type Search } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { Pages } from './documents.tsx'
import { range } from './analytics-labels.ts'
import { Counts, LinkQuality, Profile, evidenceLabel } from './backlinks-overview.tsx'
import { evidence, linkQuality, pairCount, profile, type Evidence } from './backlinks-analysis.ts'
import { LinkDetail } from './backlinks-details.tsx'
import { ImportedProof, ImportedQuality } from './backlinks-market.tsx'
import { RecordFacts, TargetReview, recordColumns, type LinkRecord } from './backlinks-proof.tsx'
import {
  auditCoverage,
  affectedTargets,
  auditStates,
  httpState,
  targetState,
  type AuditState,
  type LinkAudit,
} from './backlinks-audit.ts'
import { exportRows } from './delimited.ts'
import {
  linksFor,
  reportStart,
  linkContext,
  linkFilter,
  targetName,
  groupLinks,
  statusOptions,
  followOptions,
  views,
  type Backlink,
  type LinkInventory,
  type LinkTarget,
  type LinkGroup,
  type LinkView,
} from './backlinks-data.ts'

const names = {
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
const focusLabels = {
  from: 'blSource',
  destination: 'blDestination',
  to: 'blDestination',
  domain: 'blDomain',
  text: 'blAnchor',
} as const
const auditLabels = {
  broken: 'blBroken',
  error: 'blErrors',
  ok: 'blOk',
  redirect: 'blRedirects',
  unmeasured: 'blUnmeasured',
} as const
const statuses = { all: 'blAll', active: 'blActive', new: 'blNew', lost: 'blLost' } as const
const attributes = {
  any: 'blAny',
  follow: 'blFollow',
  nofollow: 'blNoFollow',
  unknown: 'blUnknown',
} as const
const followLabel = (t: Translate, row: Backlink) =>
  t(row.follow === null ? 'blUnknown' : row.follow ? 'blFollow' : 'blNoFollow')
const date = (value: string | null, locale: Locale) =>
  value ? new Date(value).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' }) : '–'

function LinkStatus({ row }: { row: Backlink }) {
  const { t } = useSessionPage()
  return (
    <Badge tone={row.lost ? 'red' : row.status === 'new' ? 'teal' : 'blue'}>
      {t(statuses[row.status])}
    </Badge>
  )
}

function Address({ url, sample }: { url: string; sample: boolean }) {
  return sample ? (
    url
  ) : (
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
  sample,
  audit,
  record,
  related,
}: {
  row: Backlink
  sample: boolean
  audit?: LinkAudit | undefined
  record: LinkRecord
  related?: RelatedLinks | undefined
}) {
  const { t, locale } = useSessionPage()
  const [message, setMessage] = useState<'copied' | 'copyFailed'>()
  function copy(url: string) {
    if (!navigator.clipboard) return setMessage('copyFailed')
    navigator.clipboard.writeText(url).then(
      () => setMessage('copied'),
      () => setMessage('copyFailed'),
    )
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
          <Address url={row.from} sample={sample} />
        </dd>
        <dt>{t('blDestination')}</dt>
        <dd>
          <Address url={row.to} sample={sample} />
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
        <dd>{date(row.first, locale)}</dd>
        {row.lost && (
          <>
            <dt>{t('blLostDate')}</dt>
            <dd>{date(row.lost, locale)}</dd>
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
      {!sample && (
        <div className="feature-row">
          <Button icon="copy" onClick={() => copy(row.from)}>
            {t('blCopySource')}
          </Button>
          <Button icon="copy" onClick={() => copy(row.to)}>
            {t('blCopyTarget')}
          </Button>
          <span className="sub" role="status">
            {message && t(message)}
          </span>
        </div>
      )}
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
  sample: boolean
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
  function download(items: T[]) {
    const proof = recordColumns(record, t)
    const labels = [...proof.map(([label]) => label), ...columns.map((c) => c.title), ...exportLabels]
    const values = proof.map(([, value]) => value)
    exportRows(file, [labels, ...items.map((item) => [...values, ...cells(item)])])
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
      {rows.length > 0 && (
        <div className="feature-row split feature-footer bl-footer">
          <Button icon="download" onClick={() => download(sorted)}>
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
          <Button icon="download" onClick={() => download(marked)}>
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

type ListProps = Listing & {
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
              <Details
                row={r}
                sample={props.sample}
                audit={audit}
                record={props.record}
                related={props.related}
              />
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
            display: (r) => date(r.first, locale),
          },
          {
            id: 'lost',
            title: t('blLostDate'),
            sort: (r) => r.lost ?? '',
            display: (r) => date(r.lost, locale),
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
          t(statuses[r.status]),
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
        title={t(names[by])}
        detail={(r) =>
          r.key === selected ? (
            <LinkDetail title={title(r)} close={() => choose(undefined)}>
              {audit && <AuditProof audit={audit} url={r.key} />}
              <div className="bl-group feature-data">
                <Links
                  nested
                  record={props.record}
                  related={props.related}
                  sample={props.sample}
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

export function ChangedLinks({
  earlier,
  current,
  changes,
  unit,
}: {
  earlier: LinkRecord
  current: LinkRecord
  changes: { added: Backlink[]; removed: Backlink[] }
  unit: 'pair' | 'domain'
}) {
  const { t, locale } = useSessionPage()
  const [selected, choose] = useState<keyof typeof changes>()
  const [page, change] = useState(1)
  const [term, find] = useState('')
  const record = selected === 'added' ? current : earlier
  const domains = unit === 'domain'
  const count = domains ? (rows: Backlink[]) => new Set(rows.map((row) => row.domain)).size : pairCount
  const labels = domains
    ? ({ added: 'blAddedDomains', removed: 'blRemovedDomains' } as const)
    : ({ added: 'blAddedPairs', removed: 'blRemovedPairs' } as const)
  const listing: ListProps = {
    nested: true,
    sample: false,
    record,
    rows: selected ? linkFilter(changes[selected], 'all', 'any', term) : [],
    page,
    change,
    file: ['backlinks', current.list.domain, earlier.list.date, current.list.date, unit, selected].join(
      '-',
    ),
  }
  return (
    <div className="feature-pad stack compact bl-changes">
      <div className="feature-row">
        {(['added', 'removed'] as const).map((key) => (
          <Button
            key={key}
            aria-expanded={key === selected}
            disabled={!changes[key].length}
            onClick={() => {
              change(1)
              find('')
              choose(key === selected ? undefined : key)
            }}
          >
            {t(labels[key], { count: count(changes[key]) })}
          </Button>
        ))}
      </div>
      {selected && (
        <div className="bl-results">
          <div className="feature-row split">
            <strong>{t('blDate', { date: date(record.list.date, locale) })}</strong>
            <Field
              label={t('blSearchChanges')}
              value={term}
              maxLength={128}
              change={(value) => {
                change(1)
                find(value)
              }}
            />
          </div>
          {!domains && count(changes[selected]) !== changes[selected].length && (
            <p className="sub">
              {t('blSamePair', { count: changes[selected].length, pairs: count(changes[selected]) })}
            </p>
          )}
          <div className="bl-table feature-data" key={JSON.stringify([selected, term])}>
            {domains ? <Groups by="domain" {...listing} /> : <Links {...listing} />}
          </div>
        </div>
      )}
    </div>
  )
}

function TargetChecks({
  audit,
  rows,
  open,
  children,
}: {
  audit: LinkAudit | undefined
  rows: Backlink[]
  open: (status: AuditState) => void
  children: ReactNode
}) {
  const { t, locale } = useSessionPage()
  const { counts, total, measured } = auditCoverage(rows, audit)
  if (!total) return null
  return (
    <Panel title={t(audit ? 'blAudit' : 'blLinkChecks')}>
      <div className="feature-pad stack compact">
        <div className="feature-row">
          <strong>{t(audit ? 'blCoverage' : 'blReportedCoverage', { count: measured, total })}</strong>
          <span className="sub">
            {audit
              ? displayDate(audit.summary.checkedAt, locale)
              : date(rows[0]?.imported?.date ?? null, locale)}
          </span>
          {audit?.summary.coverage === 'partial' && <Badge tone="amber">{t('partial')}</Badge>}
        </div>
        <div className="feature-row">
          {auditStates.map(
            (state) =>
              counts[state] > 0 && (
                <Button key={state} onClick={() => open(state)}>
                  {t(!audit && state === 'broken' ? 'blBrokenLinks' : auditLabels[state])}
                  <Badge tone={state === 'broken' ? 'red' : state === 'error' ? 'amber' : 'neutral'}>
                    {counts[state].toLocaleString(locale)}
                  </Badge>
                </Button>
              ),
          )}
        </div>
        <p className="sub">
          {t(audit ? 'blAuditNote' : 'blReportedNote')} {counts.broken > 0 && t('blFix')}
        </p>
        {children}
      </div>
    </Panel>
  )
}

export function BacklinkReport({
  list,
  title,
  target,
  sample = false,
  audit,
  auditStatus,
}: {
  list: LinkInventory
  title: string
  target: LinkTarget
  sample?: boolean
  audit?: LinkAudit | undefined
  auditStatus?: ReactNode
}) {
  const { t, locale, site, path, go, search } = useSessionPage()
  const { host, path: prefix, scope } = target
  const imported = list.kind === 'marketLinks'
  const period = search.zeit ?? '30'
  const start = reportStart(list, period)
  const rows = useMemo(
    () => linksFor(list, { host, path: prefix, ...(scope ? { scope } : {}) }, period, start),
    [list, host, prefix, scope, period, start],
  )
  const quality = useMemo(() => linkQuality(rows, list.domain), [rows, list.domain])
  const targets = useMemo(
    () => (imported || audit ? affectedTargets(rows, audit) : []),
    [rows, audit, imported],
  )
  const activity = useMemo(
    () => profile(rows, list.domain, list.date, period, start),
    [rows, list.domain, list.date, period, start],
  )
  const [filter, searchText] = useState('')
  const [focus, show] = useState<Evidence>()
  const table = useRef<HTMLDivElement>(null)
  const view = views.find((v) => v === search.report) ?? 'links'
  const status = statusOptions.find((v) => v === search.status) ?? 'all'
  const follow = followOptions.find((v) => v === search.rule) ?? 'any'
  const health = sample ? undefined : auditStates.find((v) => v === search.filter)
  const matches = linkFilter(evidence(rows, list.domain, focus), status, follow, filter)
  const shown = health
    ? matches.filter(
        (r) => (imported ? httpState(r.imported?.status) : audit && targetState(audit, r.to)) === health,
      )
    : matches
  function update(patch: Search, replace = false) {
    go(
      path,
      {
        ...(path === '/backlinks' && site ? { site: site.workspaceId } : { tool: 'links' }),
        ...(sample
          ? { linkSample: 'alpenrad' }
          : imported
            ? {
                term: search.term,
                ansicht: 'links',
                linkDoc: search.linkDoc,
                marketDoc: search.marketDoc,
              }
            : // The website's own saved list keeps its view, not the entry.
              { ansicht: path === '/backlinks' ? 'bestand' : undefined, entry: search.entry }),
        ...linkContext(search),
        linkScope: scope,
        url: search.url ? targetName(target) : undefined,
        report: view,
        status: status === 'all' ? undefined : status,
        rule: follow === 'any' ? undefined : follow,
        filter: health,
        linkSort: search.linkSort,
        direction: search.direction,
        ...patch,
      },
      replace,
    )
  }
  const options: ListProps = {
    rows: shown,
    record: { list, title },
    related: {
      filter: (field) => open('links', {}, field),
      mixed: (url) => targets.some((item) => item.url === url && item.mixed),
    },
    sample,
    audit,
    file: `backlinks-${sample ? 'example-' : ''}${list.domain}-${list.date}-${period}-${view}`,
    page: search.page ?? 1,
    change: (page, sort) =>
      update({
        page,
        ...(sort ? { linkSort: sort.column, direction: sort.descending ? 'desc' : 'asc' } : {}),
      }),
  }
  const filters = status !== 'all' || follow !== 'any' || !!filter || !!focus || !!health
  const reset = {
    status: undefined,
    rule: undefined,
    filter: undefined,
    linkSort: undefined,
    direction: undefined,
  }
  function clear() {
    searchText('')
    show(undefined)
    update(reset)
  }
  function open(
    report: LinkView,
    query: Pick<Search, 'status' | 'rule' | 'filter'> = {},
    field?: Evidence,
  ) {
    searchText('')
    show(field)
    update({ ...reset, report, ...query })
    table.current?.focus({ preventScroll: true })
    table.current?.scrollIntoView({ block: 'start' })
  }
  const selection = JSON.stringify([view, status, follow, filter, focus, health, audit?.summary.auditId])
  const review = targets.length > 0 && (
    <TargetReview
      targets={targets}
      open={(value) => open('links', { status: 'active' }, { kind: 'destination', value })}
    />
  )
  return (
    <>
      {list.partial && !sample && <div className="sub">{t('blSubset')}</div>}
      {rows.length === 0 ? (
        <Notice
          icon="search"
          title={t('blEmpty')}
          description={t(
            imported && !list.links.length && !list.partial ? 'blEmptyImport' : 'blEmptyPeriod',
          )}
          action={
            host !== list.domain || prefix || (scope && scope !== 'domain') ? (
              <Button onClick={() => update({ ...reset, url: list.domain, linkScope: undefined })}>
                {t('blReturn', { domain: list.domain })}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="stack compact">
            <Counts
              quality={quality}
              activity={activity}
              partial={list.partial}
              open={(key) =>
                key === 'domains' ? open('domain', { status: 'active' }) : open('links', { status: key })
              }
            />
            <div className="sub bl-meta">{t('blTotals', { target: targetName(target) })}</div>
          </div>
          <Profile
            count={rows.length}
            activity={activity}
            period={range(t, locale, { from: activity.start, to: list.date })}
            open={(filter) => open('links', {}, filter)}
          />
          <LinkQuality
            quality={quality}
            open={(filter) => open('links', { status: 'active' }, filter)}
            attribute={(rule) => open('links', { status: 'active', rule })}
          />
          {imported ? (
            <div className="feature-pair bl-pair">
              <ImportedQuality
                rows={rows}
                open={(filter) =>
                  open('links', { status: filter.kind === 'highLoss' ? 'lost' : 'active' }, filter)
                }
              />
              <TargetChecks
                rows={rows}
                audit={undefined}
                open={(filter) => open('links', { status: 'active', filter })}
              >
                {review}
              </TargetChecks>
            </div>
          ) : audit ? (
            <TargetChecks
              rows={rows}
              audit={audit}
              open={(filter) => open('to', { status: 'active', filter })}
            >
              {review}
            </TargetChecks>
          ) : (
            !sample && (auditStatus ?? <p className="sub">{t('blNoAudit')}</p>)
          )}
          <div className="stack bl-results" ref={table} tabIndex={-1}>
            <Tabs
              label={t('blMode')}
              selected={view}
              items={views.map((id) => ({ id, label: t(names[id]) }))}
              change={(report) => update({ report, linkSort: undefined, direction: undefined })}
            />
            <Panel className="feature-data table-panel bl-table">
              <div className="feature-toolbar">
                <Field
                  label={t(imported ? 'blImportedFilter' : 'blFilter')}
                  placeholder={t(imported ? 'blFindImport' : 'blFilter')}
                  value={filter}
                  maxLength={128}
                  change={(value) => {
                    searchText(value)
                    if (search.page) update({}, true)
                  }}
                />
                <Select
                  label={t('blStatus')}
                  value={status}
                  options={statusOptions.map((value) => ({
                    value,
                    label: t(value === 'new' ? 'blFirst' : statuses[value]),
                  }))}
                  change={(value) => update({ status: value })}
                />
                <Select
                  label={t('blAttribute')}
                  value={follow}
                  options={followOptions.map((value) => ({ value, label: t(attributes[value]) }))}
                  change={(value) => update({ rule: value })}
                />
                {(audit || imported || health) && (
                  <Select
                    label={t('blTargetState')}
                    value={health ?? ''}
                    options={[
                      { value: '', label: t('blAllTargets') },
                      ...auditStates.map((value) => ({ value, label: t(auditLabels[value]) })),
                    ]}
                    change={(value) => update({ filter: value || undefined })}
                  />
                )}
                {focus && (
                  <Button
                    icon="close"
                    onClick={() => {
                      show(undefined)
                      update({})
                    }}
                  >
                    {evidenceLabel(focus, t, locale)}
                  </Button>
                )}
                {filters && (
                  <Button variant="ghost" icon="close" onClick={clear}>
                    {t('clearFilters')}
                  </Button>
                )}
                {(!health || imported || audit) && (
                  <span className="sub" role="status">
                    {t('blCount', { count: shown.length, total: rows.length })}
                  </span>
                )}
              </div>
              {focus && 'value' in focus && (
                <p className="feature-pad sub bl-focus">
                  {t(focusLabels[focus.kind])} · <bdi>{focus.value ?? t('blNoAnchor')}</bdi>
                </p>
              )}
              {(view === 'tld' || view === 'platform') && (
                <p className="feature-pad sub">
                  {t(view === 'tld' ? 'blTldNote' : imported ? 'blReportedPlatform' : 'blPlatformNote')}
                </p>
              )}
              {health && !audit && !imported ? (
                <p className="feature-pad sub">{t('blAuditRequired')}</p>
              ) : view === 'links' ? (
                <Links key={selection} {...options} />
              ) : (
                <Groups key={selection} by={view} {...options} />
              )}
            </Panel>
          </div>
        </>
      )}
    </>
  )
}
