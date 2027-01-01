import { useState } from 'react'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Dialog,
  Panel,
  Segments,
  type Column,
  type Tone,
} from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { InventoryStats, PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { UrlOrder } from '@crawlfoundry/contracts/reader'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { SavedViews } from './audit-preferences.tsx'
import { InspectionPicker } from './google-index-picker.tsx'
import { AuditCriterionSelect, FolderFilter, NoRows } from './audit-inventory.tsx'
import {
  AuditPages,
  AuditSearch,
  inventoryFilters,
  useAuditSearch,
  useInsights,
} from './audit-state.tsx'
import { authorityScore } from './audit-depth.tsx'
import {
  discovery,
  indexability,
  severityCounts,
  urlDepth,
  type Indexability,
} from '@crawlfoundry/contracts/audit-export'

// Seiten and Seitenstruktur share one sub navigation inside the pages tab.
export function PageViews() {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <Segments
      label={t('axPageViews')}
      value={search.auditLens === 'directory' ? 'tree' : 'pages'}
      options={[
        { value: 'pages', label: t('auditPages') },
        { value: 'tree', label: t('axTree') },
      ]}
      change={(view) =>
        update({
          auditLens: view === 'tree' ? 'directory' : undefined,
          auditFolder: undefined,
          order: undefined,
          direction: undefined,
          filter: undefined,
        })
      }
    />
  )
}

export const indexTone: Record<Indexability, Tone> = {
  indexable: 'teal',
  noindex: 'amber',
  canonicalized: 'blue',
  error: 'red',
  unknown: 'neutral',
}

export function StatusBadge({ status }: { status: number | null }) {
  const { t } = usePage()
  if (status === null) return <span className="sub">{t('notMeasured')}</span>
  return <Badge tone={status >= 400 ? 'red' : status >= 300 ? 'amber' : 'teal'}>{status}</Badge>
}

export function IssueCount({ rules, open }: { rules: PageInsight['issues']; open?: () => void }) {
  const { t } = usePage()
  const { error } = severityCounts(rules)
  const badge = <Badge tone={error ? 'red' : rules.length ? 'amber' : 'teal'}>{rules.length}</Badge>
  if (!open || !rules.length) return badge
  return (
    <Button variant="link" aria-label={t('findings') + ' · ' + rules.length} onClick={open}>
      {badge}
    </Button>
  )
}

// Optional columns. The URL column is always shown. Graph columns load the
// bounded link graph only while they are visible.
const optional = [
  'status',
  'indexability',
  'urlDepth',
  'clickDepth',
  'authority',
  'issues',
  'discovery',
  'canonical',
  'incoming',
  'outgoing',
  'words',
  'h1',
  'description',
  'language',
  'images',
  'schema',
] as const
type ColumnId = (typeof optional)[number]
const defaults: ColumnId[] = [
  'status',
  'indexability',
  'clickDepth',
  'authority',
  'issues',
  'incoming',
  'outgoing',
]
// Columns whose value this run never measured stay hidden instead of
// repeating "not measured" in every row.
const measured: Partial<Record<ColumnId, (row: PageInsight) => boolean>> = {
  status: (row) => row.status !== null,
  clickDepth: (row) => !!row.graph,
  authority: (row) => row.graph?.authority != null,
  canonical: (row) => !!row.facts?.technical,
  words: (row) => row.facts?.content?.words != null,
  h1: (row) => row.facts?.headings != null,
  language: (row) => !!row.facts?.technical,
  images: (row) => !!row.facts?.technical,
  schema: (row) => !!row.facts?.structured,
}
const columnLabels: Record<ColumnId, Label> = {
  status: 'httpShort',
  indexability: 'axIndexability',
  urlDepth: 'axUrlDepth',
  clickDepth: 'axClickDepth',
  authority: 'auAuthority',
  issues: 'findings',
  discovery: 'auFoundVia',
  canonical: 'auCanonical',
  incoming: 'axIn',
  outgoing: 'axOut',
  words: 'auWords',
  h1: 'axH1',
  description: 'axDescriptionChars',
  language: 'auLanguage',
  images: 'auImages',
  schema: 'axSchema',
}
// Links from other reports name a lens. It selects a matching column set
// until the user chooses columns.
const presets: Partial<Record<NonNullable<Search['auditLens']>, ColumnId[]>> = {
  content: ['status', 'indexability', 'words', 'h1', 'description', 'language', 'issues'],
  technical: ['status', 'indexability', 'canonical', 'language', 'images', 'schema', 'issues'],
  links: ['status', 'urlDepth', 'clickDepth', 'authority', 'discovery', 'incoming', 'outgoing'],
  structure: ['status', 'schema', 'issues'],
}
const storageKey = 'cf-audit-page-columns-2'
function storedColumns(): ColumnId[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (Array.isArray(value)) {
      const known = value.filter((id): id is ColumnId => optional.some((o) => o === id))
      if (known.length) return known
    }
  } catch {
    // Unreadable storage falls back to the defaults.
  }
  return defaults
}

function ColumnPicker({ shown, change }: { shown: ColumnId[]; change: (ids: ColumnId[]) => void }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon="list" onClick={() => setOpen(true)}>
        {t('axColumns')} · {shown.length}
      </Button>
      {open && (
        <Dialog title={t('axColumns')} close={() => setOpen(false)} closeLabel={t('close')}>
          <div className="ax-columns">
            {optional.map((id) => (
              <Check
                key={id}
                label={t(columnLabels[id])}
                checked={shown.includes(id)}
                change={(on) =>
                  change(
                    on
                      ? optional.filter((o) => o === id || shown.includes(o))
                      : shown.filter((o) => o !== id),
                  )
                }
              />
            ))}
          </div>
          <div className="actions">
            <Button onClick={() => change(defaults)}>{t('axDefaultColumns')}</Button>
          </div>
        </Dialog>
      )}
    </>
  )
}

// Dense selection figures. Each figure narrows the table and shows its share.
function SelectionFigures({ stats }: { stats: InventoryStats }) {
  const { t, locale, search } = usePage()
  const update = useAuditSearch()
  // Each figure is one exclusive filter. The first one clears them.
  const items: [Label, number | null, Pick<Search, 'kind' | 'auditCriterion'>, Tone][] = [
    ['axAllUrls', stats.checked, {}, 'neutral'],
    ['auAffectedUrls', stats.affected, { kind: 'issues' }, 'amber'],
    ['auNoFinding', stats.checked - stats.affected, { kind: 'clean' }, 'teal'],
    ['auFailedRequests', stats.httpErrors, { kind: 'errors' }, 'red'],
    ['axNoindex', stats.noindex, { auditCriterion: 'noindex' }, 'amber'],
    [
      'auCriterion_different_canonical',
      stats.differentCanonical,
      { auditCriterion: 'different_canonical' },
      'blue',
    ],
    ['auCriterion_no_title', stats.noTitle, { auditCriterion: 'no_title' }, 'red'],
    ['auCriterion_no_description', stats.noDescription, { auditCriterion: 'no_description' }, 'amber'],
  ]
  const kind = search.kind === 'all' ? undefined : search.kind
  return (
    <div className="ax-figures">
      {items.map(([label, value, filter, tone]) => {
        const active = kind === filter.kind && search.auditCriterion === filter.auditCriterion
        const share = value !== null && stats.checked ? value / stats.checked : 0
        return (
          <Button
            key={label}
            variant="ghost"
            className={'ax-figure ' + tone}
            active={active}
            aria-pressed={active}
            disabled={value === null}
            onClick={() =>
              update(
                active
                  ? { kind: undefined, auditCriterion: undefined }
                  : { kind: filter.kind, auditCriterion: filter.auditCriterion },
              )
            }
          >
            <strong>{value?.toLocaleString(locale) ?? '–'}</strong>
            <span>{t(label)}</span>
            <svg className="ax-share" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
              <rect width="100" height="4" rx="2" className="ax-share-track" />
              <rect width={Math.max(share * 100, value ? 2 : 0)} height="4" rx="2" />
            </svg>
          </Button>
        )
      })}
    </div>
  )
}

export function PageExplorer({ auditId }: { auditId: AuditId }) {
  const { t, site, search, openSite, locale } = usePage()
  const update = useAuditSearch()
  const [stored, setStored] = useState(storedColumns)
  const preset = search.auditLens ? presets[search.auditLens] : undefined
  const shown = preset ?? stored
  const choose = (ids: ColumnId[]) => {
    setStored(ids)
    try {
      localStorage.setItem(storageKey, JSON.stringify(ids))
    } catch {
      // The choice still applies to this view.
    }
    if (preset) update({ auditLens: undefined, page: search.page })
  }
  const page = search.page ?? 1
  const filters = inventoryFilters(search, false)
  const graph = shown.includes('clickDepth') || shown.includes('authority')
  const query = useInsights(auditId, {
    part: 'inventory',
    page: String(page),
    ...filters,
    ...(graph ? { graph: 'yes' as const } : {}),
  })
  // The figures always count the whole run. Only the table follows the filter.
  const narrowed = Object.values({
    ...filters,
    kind: filters.kind === 'all' ? undefined : filters.kind,
    order: undefined,
    direction: undefined,
  }).some((v) => v !== undefined)
  const totals = useInsights(
    auditId,
    { part: 'inventory', page: '1', kind: 'all', order: 'path', direction: 'asc' },
    narrowed,
  ).data?.stats
  const figures = narrowed ? totals : query.data?.stats
  const open = (row: PageInsight, auditDetail?: Search['auditDetail']) =>
    openSite(site, '/audit', { ...search, report: auditId, url: row.urlId, auditDetail })
  const number = (value: number | null | undefined) =>
    value == null ? '–' : value.toLocaleString(locale)
  const all: Record<ColumnId, Column<PageInsight>> = {
    status: {
      id: 'status',
      title: t('httpShort'),
      numeric: true,
      mobile: true,
      sort: (row) => row.status ?? -1,
      display: (row) => <StatusBadge status={row.status} />,
    },
    indexability: {
      id: 'indexability',
      title: t('axIndexability'),
      mobile: true,
      display: (row) => {
        const state = indexability(row)
        return <Badge tone={indexTone[state]}>{t(`axIndex_${state}`)}</Badge>
      },
    },
    urlDepth: {
      id: 'urlDepth',
      title: t('axUrlDepth'),
      numeric: true,
      display: (row) => urlDepth(row.path),
    },
    clickDepth: {
      id: 'clickDepth',
      title: t('axClickDepth'),
      numeric: true,
      display: (row) => (row.graph ? (row.graph.depth ?? t('auUnreachable')) : '–'),
    },
    authority: {
      id: 'authority',
      title: t('auAuthority'),
      numeric: true,
      display: (row) =>
        row.graph?.authority == null ? '–' : authorityScore(row.graph.authority, locale),
    },
    issues: {
      id: 'findings',
      title: t('findings'),
      numeric: true,
      mobile: true,
      sort: (row) => row.issues.length,
      display: (row) => <IssueCount rules={row.issues} open={() => open(row, 'findings')} />,
    },
    discovery: {
      id: 'discovery',
      title: t('auFoundVia'),
      display: (row) => t(`axFound_${discovery(row)}`),
    },
    canonical: {
      id: 'canonical',
      title: t('auCanonical'),
      display: (row) => (row.facts?.technical ? t(`auCanonical_${row.facts.technical.canonical}`) : '–'),
    },
    // The accessible name starts with the visible count, then says what it counts.
    incoming: {
      id: 'incoming',
      title: t('axIn'),
      mobile: true,
      numeric: true,
      sort: (row) => row.incoming,
      display: (row) => (
        <Button
          variant="link"
          aria-label={number(row.incoming) + ' ' + t('incoming') + ' · ' + pageAddress(row)}
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'links',
              report: auditId,
              url: row.urlId,
              auditSide: 'in',
            })
          }
        >
          {number(row.incoming)}
        </Button>
      ),
    },
    outgoing: {
      id: 'outgoing',
      title: t('axOut'),
      numeric: true,
      sort: (row) => row.outgoing,
      display: (row) => (
        <Button
          variant="link"
          aria-label={number(row.outgoing) + ' ' + t('outgoing') + ' · ' + pageAddress(row)}
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'links',
              report: auditId,
              url: row.urlId,
              auditSide: 'out',
            })
          }
        >
          {number(row.outgoing)}
        </Button>
      ),
    },
    words: {
      id: 'words',
      title: t('auWords'),
      numeric: true,
      display: (row) => number(row.facts?.content?.words),
    },
    h1: { id: 'h1', title: t('axH1'), numeric: true, display: (row) => number(row.facts?.headings) },
    description: {
      id: 'description',
      title: t('axDescriptionChars'),
      numeric: true,
      display: (row) =>
        row.facts?.descriptions === 0 ? (
          <Badge tone="amber">{t('auMissing')}</Badge>
        ) : (
          number(row.facts?.technical?.descriptionChars)
        ),
    },
    language: {
      id: 'language',
      title: t('auLanguage'),
      display: (row) =>
        row.facts?.technical?.lang ?? (row.facts && !row.facts.language ? t('auMissing') : '–'),
    },
    images: {
      id: 'images',
      title: t('auImages'),
      numeric: true,
      display: (row) =>
        row.facts?.technical
          ? number(row.facts.technical.images) +
            (row.facts.missingAlt ? ' · ' + t('axAltMissing', { count: row.facts.missingAlt }) : '')
          : '–',
    },
    schema: {
      id: 'schema',
      title: t('axSchema'),
      display: (row) => row.facts?.structured?.types.slice(0, 3).join(', ') || '–',
    },
  }
  const columns: Column<PageInsight>[] = [
    {
      id: 'path',
      title: t('axUrlTitle'),
      mobile: true,
      sort: (row) => pageAddress(row),
      display: (row) => (
        <div className="ax-page">
          <Button
            variant="link"
            className="audit-url"
            aria-label={t('inspectPage') + ' · ' + pageAddress(row)}
            title={pageAddress(row)}
            onClick={() => open(row)}
          >
            <bdi>{pageAddress(row)}</bdi>
          </Button>
          <span className="sub">
            {row.facts?.title ?? (row.facts?.titles === 0 ? t('axNoTitle') : '')}
          </span>
        </div>
      ),
    },
    ...optional
      .filter((id) => shown.includes(id))
      .filter((id) => {
        const check = measured[id]
        return !check || !query.data?.rows.length || query.data.rows.some(check)
      })
      .map((id) => all[id]),
  ]
  const order = UrlOrder.catch('path').parse(filters.order)
  return (
    <Panel className="audit-table ax-explorer ax-fit">
      <div className="toolbar ax-toolbar audit-filterbar">
        <PageViews />
        <AuditCriterionSelect />
        <AuditSearch key={search.term ?? ''} label={t('axSearchPages')} />
        <FolderFilter />
        <div className="toolbar audit-filterbar-end">
          {query.data && <InspectionPicker rows={query.data.rows} auditId={auditId} />}
          <SavedViews lens="index" />
          <ColumnPicker shown={shown} change={choose} />
        </div>
      </div>
      {query.data ? (
        <>
          {figures && <SelectionFigures stats={figures} />}
          <DataTable
            caption={t('auditPages')}
            rows={query.data.rows}
            columns={columns}
            identify={(row) => row.urlId}
            serverSort={{
              column: order,
              descending: filters.direction === 'desc',
              change: (column, desc) =>
                update({ order: UrlOrder.parse(column), direction: desc ? 'desc' : 'asc' }),
            }}
            empty={<NoRows />}
          />
          <AuditPages total={query.data.total} />
        </>
      ) : (
        <>
          {query.status}
          {page > 1 && <Button onClick={() => update({ page: 1 })}>{t('firstPage')}</Button>}
        </>
      )}
    </Panel>
  )
}
