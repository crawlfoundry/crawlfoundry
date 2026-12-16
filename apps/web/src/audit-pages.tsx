import { InspectionPicker } from './google-index-picker.tsx'
import { ProfileDetails } from './audit-profiles.tsx'
import type { ReactNode } from 'react'
import { Badge, Button, DataTable, Panel, Segments, Select, type Column } from '@crawlfoundry/ui'
import { StructureFilter, AuditFolder, type PageInsight } from '@crawlfoundry/contracts/audit-insights'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { StructuredFacts } from '@crawlfoundry/contracts/evidence'
import { UrlKind, UrlOrder } from '@crawlfoundry/contracts/reader'
import { usePage, type Search } from './context.ts'
import { SavedViews } from './audit-preferences.tsx'
import {
  AuditCriterionSelect,
  Directories,
  FolderFilter,
  InventoryStatsRow,
  NoRows,
} from './audit-inventory.tsx'
import {
  AuditPages,
  AuditSearch,
  AuditUnavailable,
  inventoryFilters,
  useAuditSearch,
  useInsights,
} from './audit-state.tsx'

const kinds = {
  all: 'allPages',
  errors: 'failedPages',
  issues: 'withFindings',
  clean: 'cleanPages',
} as const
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

export function PageKind() {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <Select
      label={t('pageSelection')}
      value={search.kind ?? 'all'}
      options={UrlKind.options.map((value) => ({ value, label: t(kinds[value]) }))}
      change={(kind) => update({ kind })}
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
function TypeLabels({ facts }: { facts: StructuredFacts | undefined }) {
  const { t } = usePage()
  if (!facts?.entities) return <>–</>
  return (
    <div className="audit-flags">
      {facts.types.map((type) => (
        <span className="audit-tag" key={type}>
          {type}
        </span>
      ))}
      {facts.unknown > 0 && (
        <span className="sub">
          {t('auUnknownTypes')} · {facts.unknown}
        </span>
      )}
    </div>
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
    <Panel className="audit-structure" title="JSON-LD">
      <p>{t('auStructureIntro')}</p>
      {query.data.totals.fieldLimited ? (
        <p>
          {t('auFieldPartialUrls', { count: query.data.totals.fieldLimited, total: fieldCoverage ?? 0 })}
        </p>
      ) : null}
      <div className="audit-stat-row">
        {StructureFilter.options
          .filter((key) => values[key] !== undefined)
          .map((key) => (
            <Button
              variant="ghost"
              key={key}
              active={(search.filter ?? 'all') === key}
              aria-pressed={(search.filter ?? 'all') === key}
              onClick={() => update({ filter: key, term: undefined, kind: undefined })}
            >
              <span>{t(structures[key])}</span>
              <strong>
                {key === 'fields'
                  ? t('auFieldShare', { count: fieldNotices ?? 0, total: fieldCoverage ?? 0 })
                  : values[key]?.toLocaleString(locale)}
              </strong>
            </Button>
          ))}
      </div>
    </Panel>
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
function InventoryControls({
  lens,
  structured = false,
  profiles = false,
  children,
}: {
  children?: ReactNode
  lens: Lens
  structured?: boolean
  profiles?: boolean
}) {
  const { t, search } = usePage()
  return (
    <>
      {!structured && (
        <div className="toolbar audit-controls audit-lenses">
          <InventoryLens lens={lens} />
          <SavedViews lens={lens} />
          {children}
        </div>
      )}
      <FolderFilter />
      <div className="toolbar audit-controls">
        <div className="actions audit-filters">
          {!structured && <PageKind />}
          {lens === 'structure' ? <StructureSelector profiles={profiles} /> : null}
          {!structured && <AuditCriterionSelect />}
        </div>
        <AuditSearch key={search.term ?? ''} label={t('auPathSearch')} />
      </div>
    </>
  )
}
export function Inventory(props: InventoryOptions) {
  const { search } = usePage()
  if (
    search.auditFolder &&
    (!AuditFolder.safeParse(search.auditFolder).success || props.lens === 'directory')
  )
    return <AuditUnavailable />
  if (props.lens === 'directory')
    return (
      <Directories auditId={props.auditId}>
        <InventoryControls lens="directory" />
      </Directories>
    )
  return <PageInventory {...props} lens={props.lens} />
}

function PageInventory({
  auditId,
  lens,
  structured = false,
}: InventoryOptions & { lens: Exclude<Lens, 'directory'> }) {
  const { t, site, search, openSite } = usePage()
  const update = useAuditSearch()
  const page = search.page ?? 1
  const filters = inventoryFilters(search, lens === 'structure')
  const { order, direction } = filters
  const coverage = useInsights(auditId, { part: 'overview' }, lens === 'structure')
  const fieldSupport = coverage.data?.totals.fieldCoverage !== undefined
  const query = useInsights(
    auditId,
    {
      part: 'inventory',
      page: String(page),
      ...filters,
      ...(lens === 'index' || lens === 'links' ? { graph: 'yes' } : {}),
    },
    filters.structure !== 'fields' || fieldSupport,
  )
  const open = (row: PageInsight) =>
    openSite(site, '/audit', {
      ...search,
      report: auditId,
      url: row.urlId,
      auditDetail: lens === 'structure' ? 'structure' : undefined,
    })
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
          onClick={() => open(row)}
        >
          <bdi>{row.path}</bdi>
        </Button>
      ),
    },
  ]
  const depth: Column<PageInsight> = {
    id: 'depth',
    title: t('auDepth'),
    numeric: true,
    display: (row) => (row.graph ? (row.graph.depth ?? t('auUnreachable')) : '–'),
  }
  const findings: Column<PageInsight> = {
    id: 'findings',
    title: t('findings'),
    numeric: true,
    mobile: true,
    sort: (row) => row.issues.length,
    display: (row) => (
      <Button
        variant="link"
        onClick={() => open(row)}
        aria-label={t('findings') + ' · ' + row.path + ' · ' + row.issues.length}
      >
        {row.issues.length}
      </Button>
    ),
  }
  const status: Column<PageInsight> = {
    id: 'status',
    title: t('httpShort'),
    mobile: true,
    numeric: true,
    sort: (row) => row.status ?? -1,
    display: (row) =>
      row.status === null ? (
        t('notMeasured')
      ) : row.status >= 400 ? (
        <Badge tone="red">{row.status}</Badge>
      ) : (
        row.status
      ),
  }
  const incoming: Column<PageInsight> = {
    id: 'incoming',
    title: t('incoming'),
    mobile: true,
    numeric: true,
    sort: (row) => row.incoming,
    display: (row) => (
      <FocusLinks auditId={auditId} row={row} side="in">
        {row.incoming}
      </FocusLinks>
    ),
  }
  const outgoing: Column<PageInsight> = {
    id: 'outgoing',
    title: t('outgoing'),
    mobile: true,
    numeric: true,
    sort: (row) => row.outgoing,
    display: (row) => (
      <FocusLinks auditId={auditId} row={row} side="out">
        {row.outgoing}
      </FocusLinks>
    ),
  }
  let note = t('auIndexNote')
  switch (lens) {
    case 'index':
      columns.push(
        status,
        {
          id: 'noindex',
          title: 'noindex',
          display: (row) =>
            row.facts ? row.facts.noindex ? <Badge tone="amber">{t('yes')}</Badge> : t('no') : '–',
        },
        {
          id: 'canonical',
          title: t('auCanonical'),
          display: (row) =>
            row.facts?.technical
              ? t(`auCanonical_${row.facts.technical.canonical}`)
              : (row.facts?.canonicals ?? '–'),
        },
        {
          id: 'nofollow',
          title: 'nofollow',
          display: (row) =>
            row.facts?.technical ? t(row.facts.technical.nofollow ? 'yes' : 'no') : '–',
        },
        depth,
        findings,
      )
      break
    case 'content':
      note = t('auInventoryContentNote')
      columns.push(
        {
          id: 'title',
          title: t('auTitle'),
          mobile: true,
          display: (row) => row.facts?.title ?? (row.facts?.titles === 0 ? t('auMissing') : '–'),
        },
        {
          id: 'titleLength',
          title: t('auCharacters'),
          numeric: true,
          display: (row) => row.facts?.technical?.titleChars ?? '–',
        },
        {
          id: 'meta',
          title: t('auMetaCount'),
          numeric: true,
          display: (row) => row.facts?.descriptions ?? '–',
        },
        {
          id: 'h1',
          title: 'H1',
          numeric: true,
          mobile: true,
          display: (row) => row.facts?.headings ?? '–',
        },
        {
          id: 'lang',
          title: t('auLanguage'),
          display: (row) =>
            row.facts?.technical?.lang ?? (row.facts ? t(row.facts.language ? 'yes' : 'no') : '–'),
        },
        {
          id: 'words',
          title: t('auWords'),
          numeric: true,
          display: (row) => row.facts?.content?.words ?? '–',
        },
        {
          id: 'paragraphs',
          title: t('auParagraphs'),
          numeric: true,
          display: (row) => row.facts?.content?.paragraphs ?? '–',
        },
      )
      break
    case 'technical':
      note = t('auTechNotice')
      columns.push(
        {
          id: 'language',
          title: t('auLangCode'),
          mobile: true,
          display: (row) =>
            row.facts?.technical?.lang ?? (row.facts && !row.facts.language ? t('auMissing') : '–'),
        },
        {
          id: 'alternates',
          title: 'hreflang',
          numeric: true,
          display: (row) => row.facts?.technical?.alternates ?? '–',
        },
        {
          id: 'viewport',
          title: t('auViewportShort'),
          display: (row) =>
            row.facts?.technical ? t(row.facts.technical.viewport ? 'yes' : 'no') : '–',
        },
        {
          id: 'images',
          title: t('auImages'),
          numeric: true,
          mobile: true,
          display: (row) => row.facts?.technical?.images ?? '–',
        },
        {
          id: 'alt',
          title: t('auAltShort'),
          numeric: true,
          display: (row) => row.facts?.missingAlt ?? '–',
        },
        {
          id: 'size',
          title: t('auSizeShort'),
          numeric: true,
          display: (row) => row.facts?.technical?.unsizedImages ?? '–',
        },
        {
          id: 'scripts',
          title: t('auScriptShort'),
          numeric: true,
          display: (row) => row.facts?.technical?.scripts ?? '–',
        },
      )
      break
    case 'links':
      note = t('auInventoryLinksNote')
      columns.push(
        incoming,
        outgoing,
        {
          id: 'sources',
          title: t('auSources'),
          numeric: true,
          display: (row) => row.graph?.sources ?? '–',
        },
        {
          id: 'targets',
          title: t('auTargets'),
          numeric: true,
          display: (row) => row.graph?.destinations ?? '–',
        },
        depth,
      )
      break
    case 'structure':
      note = t('auStructureHelp')
      columns.push(
        {
          id: 'blocks',
          title: t('auBlocks'),
          numeric: true,
          display: (row) => row.facts?.structured?.blocks ?? '–',
        },
        {
          id: 'types',
          title: t('auTypes'),
          display: (row) => <TypeLabels facts={row.facts?.structured} />,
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
      )
      break
    case 'issues':
      note = t('auInventoryLinksNote')
      columns.push(status, findings, { ...incoming, mobile: false }, { ...outgoing, mobile: false })
      break
  }
  return (
    <>
      {structured && <StructuredStats auditId={auditId} />}
      <Panel className={'audit-table audit-inventory lens-' + lens}>
        <InventoryControls lens={lens} structured={structured} profiles={fieldSupport}>
          {lens === 'index' && query.data && (
            <InspectionPicker rows={query.data.rows} auditId={auditId} />
          )}
        </InventoryControls>
        {filters.structure === 'fields' && !fieldSupport ? (
          (coverage.status ?? <p className="audit-foot sub">{t('auInventoryUpgrade')}</p>)
        ) : query.data ? (
          <>
            <InventoryStatsRow lens={lens} stats={query.data.stats} />
            <DataTable
              caption={t(lenses[lens])}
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
            <p className="audit-foot sub">{note}</p>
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
