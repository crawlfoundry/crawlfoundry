import { ProfileDetails } from './audit-profiles.tsx'
import type { ReactNode } from 'react'
import { Badge, Button, DataTable, Panel, Segments, Select, type Column } from '@crawlfoundry/ui'
import { StructureFilter, AuditFolder, type PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { StructuredType, type StructuredFacts } from '@crawlfoundry/contracts/evidence'
import { useAuditStats } from './audit-statistics-data.tsx'
import { UrlOrder } from '@crawlfoundry/contracts/reader'
import { usePage, type Search } from './context.ts'
import { NoRows } from './audit-inventory.tsx'
import {
  AuditPages,
  AuditSearch,
  AuditUnavailable,
  inventoryFilters,
  useAuditSearch,
  useInsights,
} from './audit-state.tsx'
import { PageExplorer } from './audit-page-explorer.tsx'
import { PageTree } from './audit-page-tree.tsx'

const structures = {
  all: 'allPages',
  with: 'auWith',
  without: 'auWithout',
  attention: 'auAttention',
  fields: 'auFieldFilter',
  unmeasured: 'auNotChecked',
} as const
const lenses = {
  issues: 'findings',
  index: 'auIndex',
  content: 'auContent',
  links: 'auLinks',
  structure: 'auInventorySchema',
  technical: 'auTech',
  directory: 'auDirectories',
} as const
export type Lens = keyof typeof lenses
export function inventoryLens(lens: Search['auditLens']): Lens {
  const known = (value: string): value is Lens => Object.hasOwn(lenses, value)
  return lens && known(lens) ? lens : 'index'
}

// The sample report still shows its fixed lenses.
export function InventoryLens({ lens, sample = false }: { lens: Lens; sample?: boolean }) {
  const { t } = usePage()
  const update = useAuditSearch()
  const options: Lens[] = sample
    ? ['index', 'content', 'links']
    : ['index', 'content', 'technical', 'links', 'directory', 'structure', 'issues']
  return (
    <Segments
      label={t('auLens')}
      value={lens}
      options={options.map((value) => ({ value, label: t(lenses[value]) }))}
      change={(auditLens) =>
        update({
          auditLens,
          order: undefined,
          direction: undefined,
          filter: undefined,
          ...(auditLens === 'directory' ? { auditFolder: undefined } : {}),
        })
      }
    />
  )
}

// Vocabulary types of the run: pages carrying each type and its typed
// entities. A type filters the list below.
function TypeOverview({ auditId }: { auditId: AuditId }) {
  const { t, locale, search } = usePage()
  const update = useAuditSearch()
  const run = useAuditStats({ part: 'run', auditId })
  const types = run.data?.run.stats?.structuredTypes
  if (!types) return null
  const rows = Object.entries(types)
    .map(([type, value]) => ({ type, ...value }))
    .sort((a, b) => b.pages - a.pages || a.type.localeCompare(b.type))
  return (
    <Panel title={t('auMarkupType')}>
      <ul className="ax-types">
        {rows.map((row) => {
          const parsed = StructuredType.safeParse(row.type)
          const active = parsed.success && search.markup === parsed.data
          return (
            <li key={row.type}>
              <Button
                variant="ghost"
                className="ax-type"
                active={active}
                aria-pressed={active}
                disabled={!parsed.success}
                onClick={() => update({ markup: active ? undefined : parsed.data, term: undefined })}
              >
                <strong>{row.type}</strong>
                <span>
                  {row.pages.toLocaleString(locale)} {t('auTypePages')}
                  {row.occurrences !== null &&
                    ' · ' + row.occurrences.toLocaleString(locale) + ' ' + t('auTypeOccurrences')}
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function TypeSelector({ auditId }: { auditId: AuditId }) {
  const { t, search } = usePage()
  const update = useAuditSearch()
  const run = useAuditStats({ part: 'run', auditId })
  const types = Object.keys(run.data?.run.stats?.structuredTypes ?? {})
    .filter((type) => StructuredType.safeParse(type).success)
    .sort()
  if (!types.length) return null
  return (
    <Select
      label={t('auMarkupType')}
      value={search.markup ?? ''}
      options={[
        { value: '', label: t('auAllTypes') },
        ...types.map((type) => ({ value: type, label: type })),
      ]}
      change={(value) => update({ markup: StructuredType.safeParse(value).data })}
    />
  )
}

function StructureSelector({ profiles }: { profiles: boolean }) {
  const { search, t } = usePage()
  const update = useAuditSearch()
  return (
    <Select
      label={t('auStructureFilter')}
      value={StructureFilter.catch('all').parse(search.filter)}
      options={StructureFilter.options
        .filter((key) => profiles || key !== 'fields')
        .map((value) => ({ value, label: t(structures[value]) }))}
      change={(filter) => update({ filter })}
    />
  )
}

export function AuditFacts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="audit-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '–'}</dd>
        </div>
      ))}
    </dl>
  )
}
function MarkupStatus({ facts }: { facts: StructuredFacts | undefined }) {
  const { t } = usePage()
  if (!facts) return <span className="sub">{t('auNotChecked')}</span>
  if (!facts.blocks) return <span className="sub">{t('auWithout')}</span>
  return (
    <div className="audit-flags">
      {facts.malformed > 0 && (
        <Badge tone="red">
          {t('auFaulty')} · {facts.malformed}
        </Badge>
      )}
      {facts.untyped > 0 && (
        <Badge tone="amber">
          {t('auNoType')} · {facts.untyped}
        </Badge>
      )}
      {facts.skipped > 0 && (
        <Badge tone="amber">
          {t('auSkipped')} · {facts.skipped}
        </Badge>
      )}
      {facts.profiles && facts.profiles.affected > 0 && (
        <Badge tone="amber">
          {t('auFieldFilter')} · {facts.profiles.affected}
        </Badge>
      )}
      {facts.profiles && facts.profiles.limited > 0 && (
        <Badge tone="amber">
          {t('auNotChecked')} · {facts.profiles.limited}
        </Badge>
      )}
      {!facts.malformed &&
        !facts.untyped &&
        !facts.skipped &&
        !facts.profiles?.affected &&
        !facts.profiles?.limited && <Badge tone="teal">{t('auCaptured')}</Badge>}
    </div>
  )
}
function TypeLabels({
  facts,
  compact = false,
}: {
  facts: StructuredFacts | undefined
  compact?: boolean
}) {
  const { t } = usePage()
  if (!facts?.entities) return <>–</>
  return (
    <div className="audit-flags" title={facts.types.join(', ')}>
      {(compact ? facts.types.slice(0, 3) : facts.types).map((type) => (
        <span className="audit-tag" key={type}>
          {type}
        </span>
      ))}
      {compact && facts.types.length > 3 && <span className="sub">+{facts.types.length - 3}</span>}
      {facts.unknown > 0 && (
        <span className="sub">
          {t('auUnknownTypes')} · {facts.unknown}
        </span>
      )}
    </div>
  )
}

// Share of all checked pages, the same bar as on the link filters.
function ShareBar({ value, total }: { value: number; total: number }) {
  const share = total > 0 ? (100 * value) / total : 0
  return (
    <svg className="ax-share" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" height="4" rx="2" className="ax-share-track" />
      <rect width={Math.max(share, value ? 2 : 0)} height="4" rx="2" />
    </svg>
  )
}

function StructuredStats({ auditId }: { auditId: AuditId }) {
  const { t, locale, search } = usePage()
  const update = useAuditSearch()
  const query = useInsights(auditId, { part: 'overview' })
  if (!query.data) return query.status
  const { checked, measured, withMarkup, attention, fieldNotices, fieldCoverage } = query.data.totals
  const values = {
    all: checked,
    with: withMarkup,
    without: measured - withMarkup,
    attention,
    fields: fieldCoverage ? fieldNotices : undefined,
    unmeasured: checked - measured,
  }
  return (
    <>
      <div className="ax-figures">
        {StructureFilter.options
          .filter((key) => values[key] !== undefined)
          .map((key) => {
            const active = (search.filter ?? 'all') === key
            const tone = key === 'attention' || key === 'fields' ? 'amber' : key === 'with' ? 'teal' : ''
            return (
              <Button
                variant="ghost"
                key={key}
                className={'ax-figure ' + tone}
                active={active}
                aria-pressed={active}
                onClick={() => update({ filter: key, term: undefined, kind: undefined })}
              >
                <strong>
                  {key === 'fields'
                    ? t('auFieldShare', { count: fieldNotices ?? 0, total: fieldCoverage ?? 0 })
                    : values[key]?.toLocaleString(locale)}
                </strong>
                <span>{t(structures[key])}</span>
                <ShareBar
                  value={(key === 'fields' ? fieldNotices : values[key]) ?? 0}
                  total={(key === 'fields' ? fieldCoverage : checked) ?? 0}
                />
              </Button>
            )
          })}
      </div>
      {query.data.totals.fieldLimited ? (
        <p className="sub">
          {t('auFieldPartialUrls', { count: query.data.totals.fieldLimited, total: fieldCoverage ?? 0 })}
        </p>
      ) : null}
    </>
  )
}

export function FocusLinks({
  auditId,
  row,
  side,
  children,
}: {
  auditId: AuditId
  row: PageInsight
  side: 'in' | 'out'
  children: ReactNode
}) {
  const { site, t, openSite } = usePage()
  return (
    <Button
      variant="link"
      aria-label={
        t(side === 'in' ? 'incoming' : 'outgoing') +
        ' · ' +
        row.path +
        ' · ' +
        (side === 'in' ? row.incoming : row.outgoing)
      }
      onClick={() =>
        openSite(site, '/audit', { ansicht: 'links', report: auditId, url: row.urlId, auditSide: side })
      }
    >
      {children}
    </Button>
  )
}

type InventoryOptions = { auditId: AuditId; lens: Lens; structured?: boolean }
// The pages tab shows the page explorer or the directory tree. The structured
// data tab keeps its JSON-LD inventory.
export function Inventory(props: InventoryOptions) {
  const { search } = usePage()
  if (
    search.auditFolder &&
    (!AuditFolder.safeParse(search.auditFolder).success || props.lens === 'directory')
  )
    return <AuditUnavailable />
  if (props.structured) return <StructureInventory auditId={props.auditId} />
  if (props.lens === 'directory') return <PageTree auditId={props.auditId} />
  return <PageExplorer auditId={props.auditId} />
}

function StructureInventory({ auditId }: { auditId: AuditId }) {
  const { t, site, search, openSite } = usePage()
  const update = useAuditSearch()
  const page = search.page ?? 1
  const filters = inventoryFilters(search, true)
  const { order, direction } = filters
  const coverage = useInsights(auditId, { part: 'overview' })
  const fieldSupport = coverage.data?.totals.fieldCoverage !== undefined
  const query = useInsights(
    auditId,
    { part: 'inventory', page: String(page), ...filters },
    filters.structure !== 'fields' || fieldSupport,
  )
  const columns: Column<PageInsight>[] = [
    {
      id: 'path',
      title: 'URL',
      mobile: true,
      sort: (row) => row.path,
      display: (row) => (
        <Button
          variant="link"
          className="audit-url"
          aria-label={t('inspectPage') + ' · ' + row.path}
          onClick={() =>
            openSite(site, '/audit', {
              ...search,
              report: auditId,
              url: row.urlId,
              auditDetail: 'structure',
            })
          }
        >
          <bdi>{row.path}</bdi>
        </Button>
      ),
    },
    {
      id: 'blocks',
      title: t('auBlocks'),
      numeric: true,
      display: (row) => row.facts?.structured?.blocks ?? '–',
    },
    {
      id: 'types',
      title: t('auTypes'),
      display: (row) => <TypeLabels facts={row.facts?.structured} compact />,
    },
    {
      id: 'nodes',
      title: t('auEntities'),
      numeric: true,
      display: (row) => row.facts?.structured?.entities ?? '–',
    },
    {
      id: 'result',
      title: t('status'),
      mobile: true,
      display: (row) => <MarkupStatus facts={row.facts?.structured} />,
    },
  ]
  return (
    <>
      <StructuredStats auditId={auditId} />
      <TypeOverview auditId={auditId} />
      <Panel className="audit-table audit-inventory lens-structure ax-fit">
        <div className="toolbar audit-controls">
          <div className="actions audit-filters">
            <StructureSelector profiles={fieldSupport} />
            <TypeSelector auditId={auditId} />
          </div>
          <AuditSearch key={search.term ?? ''} label={t('auPathSearch')} />
        </div>
        {filters.structure === 'fields' && !fieldSupport ? (
          (coverage.status ?? <p className="audit-foot sub">{t('auInventoryUpgrade')}</p>)
        ) : query.data ? (
          <>
            <DataTable
              caption={t(lenses.structure)}
              rows={query.data.rows}
              columns={columns}
              identify={(row) => row.urlId}
              serverSort={{
                column: order,
                descending: direction === 'desc',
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
    </>
  )
}

export function MarkupExplanation({ facts }: { facts: StructuredFacts | undefined }) {
  const { t } = usePage()
  return (
    <Panel title={t('auStructured')} tools={<MarkupStatus facts={facts} />}>
      {facts?.blocks ? (
        <>
          <AuditFacts
            items={[
              [t('auBlocks'), facts.blocks],
              [t('auEntities'), facts.entities],
              [t('auTypes'), <TypeLabels facts={facts} />],
            ]}
          />
          {facts.malformed > 0 && <p className="audit-foot sub">{t('auMalformedHint')}</p>}
          {facts.untyped > 0 && <p className="audit-foot sub">{t('auNoTypeHint')}</p>}
          {facts.skipped > 0 && <p className="audit-foot sub">{t('auSkippedHint')}</p>}
          {facts.unknown > 0 && <p className="audit-foot sub">{t('auUnknownHint')}</p>}
          <ProfileDetails facts={facts} />
        </>
      ) : (
        <p className="audit-foot sub">{t(facts ? 'auNoSchema' : 'auOlderParser')}</p>
      )}
    </Panel>
  )
}
