import { Button, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { UrlId, type AuditId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { Placement } from '@crawlfoundry/contracts/evidence'
import { LinkFilter } from '@crawlfoundry/contracts/audit-insights'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { AuditDepth } from './audit-depth.tsx'
import { LinkTable } from './audit-link-table.tsx'
import { LinkOverview } from './audit-link-overview.tsx'
import { LinkExplorer } from './audit-link-explorer.tsx'
import {
  type Insight,
  AuditPages,
  AuditSearch,
  AuditUnavailable,
  linkFilters,
  useAuditSearch,
  useInsights,
} from './audit-state.tsx'

const relations = {
  all: 'auAll',
  broken: 'auRelBroken',
  redirect: 'auRelRedirect',
  nofollow: 'auNoFollow',
  noindex: 'auTargetNoindex',
  canonical: 'auTargetCanonical',
  empty: 'auEmptyAnchor',
  weak: 'auTargetWeak',
  sponsored: 'auRelSponsored',
  ugc: 'auRelUgc',
} as const

const linkTips: Partial<Record<LinkFilter, Label>> = {
  noindex: 'auLinkNoindexHint',
  canonical: 'auLinkCanonicalHint',
  empty: 'auLinkTextHint',
  weak: 'auLinkWeakHint',
  redirect: 'auLinkRedirectHint',
  nofollow: 'auLinkNofollowHint',
}
const counts = [
  'all',
  'broken',
  'redirect',
  'nofollow',
  'noindex',
  'canonical',
  'empty',
  'weak',
] as const
const tones = {
  all: 'neutral',
  broken: 'red',
  redirect: 'amber',
  nofollow: 'blue',
  noindex: 'amber',
  canonical: 'blue',
  empty: 'amber',
  weak: 'amber',
} as const

// Every filter shows its share of all link occurrences and narrows the table.
function LinkStats({ result, rel }: { result: Insight<'links'>; rel: LinkFilter }) {
  const { t, locale } = usePage()
  const update = useAuditSearch()
  const totals = result.distribution
  const hint =
    totals && rel !== 'sponsored' && rel !== 'ugc' && totals[rel] === null
      ? rel === 'broken' || rel === 'redirect'
        ? 'auNoHttpNote'
        : 'auLinkLegacy'
      : linkTips[rel]
  return (
    <>
      {totals && (
        <div className="ax-figures">
          {counts.map((key) => {
            const count = totals[key]
            const share = count !== null && totals.all ? (100 * count) / totals.all : 0
            return (
              <Button
                variant="ghost"
                key={key}
                className={'ax-figure ' + tones[key]}
                active={key === rel}
                aria-pressed={key === rel}
                disabled={count === null}
                onClick={() => update({ filter: key === rel ? undefined : key })}
              >
                <strong>{count?.toLocaleString(locale) ?? '–'}</strong>
                <span>
                  {t(
                    key === 'all'
                      ? 'axInternalLinks'
                      : key === 'broken'
                        ? 'auBroken'
                        : key === 'redirect'
                          ? 'auRedirected'
                          : relations[key],
                  )}
                </span>
                <svg
                  className="ax-share"
                  viewBox="0 0 100 4"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <rect width="100" height="4" rx="2" className="ax-share-track" />
                  <rect width={Math.max(share, count ? 2 : 0)} height="4" rx="2" />
                </svg>
              </Button>
            )
          })}
        </div>
      )}
      {hint && <p className="audit-foot sub">{t(hint)}</p>}
    </>
  )
}

type View = 'overview' | 'explorer' | 'all' | 'depth'
// The view is kept in existing URL keys: a page side opens the explorer,
// auditMap "graph" lists all links and "depth" the click depth.
function linkView(search: Search): View {
  if (search.auditSide) return 'explorer'
  if (search.auditMap === 'graph') return 'all'
  if (search.auditMap === 'depth') return 'depth'
  return 'overview'
}

function LinkViews({ auditId, view }: { auditId: AuditId; view: View }) {
  const { t, site, openSite } = usePage()
  const targets: Record<View, Search> = {
    overview: { ansicht: 'links', report: auditId },
    explorer: { ansicht: 'links', report: auditId, auditSide: 'in' },
    all: { ansicht: 'links', report: auditId, auditMap: 'graph' },
    depth: { ansicht: 'links', report: auditId, auditMap: 'depth' },
  }
  return (
    <Segments<View>
      label={t('axLinkViews')}
      value={view}
      options={[
        { value: 'overview', label: t('overview') },
        { value: 'explorer', label: t('axExplorer') },
        { value: 'all', label: t('axAllLinks') },
        { value: 'depth', label: t('auDepth') },
      ]}
      change={(next) => openSite(site, '/audit', targets[next])}
    />
  )
}

function Filters({
  rel,
  distribution,
}: {
  rel: LinkFilter
  distribution: Insight<'links'>['distribution']
}) {
  const { t, search } = usePage()
  const update = useAuditSearch()
  return (
    <div className="toolbar ax-filters">
      <Select
        label={t('auPlacement')}
        value={search.auditArea ?? ''}
        options={[
          { value: '', label: t('auAllAreas') },
          ...Placement.options.map((value) => ({ value, label: t(`place_${value}`) })),
        ]}
        change={(area) => update({ auditArea: area ? Placement.parse(area) : undefined })}
      />
      <Select
        label={t('auLinkFilter')}
        value={rel}
        options={LinkFilter.options
          .filter(
            (value) =>
              value === rel ||
              value === 'sponsored' ||
              value === 'ugc' ||
              distribution?.[value] !== null,
          )
          .map((value) => ({ value, label: t(relations[value]) }))}
        change={(filter) => update({ filter: filter === 'all' ? undefined : filter })}
      />
      <AuditSearch key={search.term ?? ''} label={t('auSearchLinks')} />
    </div>
  )
}

export function AuditLinks({
  auditId,
  sampled,
  run,
}: {
  auditId: AuditId
  sampled: boolean
  run: AuditSummary
}) {
  const { search } = usePage()
  const view = linkView(search)
  const focus = UrlId.optional().safeParse(search.url)
  if (!focus.success) return <AuditUnavailable />
  const filters = linkFilters(search, focus.data)
  return (
    <div className="stack ax-links">
      <div className="toolbar ax-toolbar">
        <LinkViews auditId={auditId} view={view} />
      </div>
      {view === 'overview' && <LinkOverview auditId={auditId} run={run} />}
      {view === 'depth' && (
        <Panel className="audit-table audit-depth-panel">
          <AuditDepth auditId={auditId} sampled={sampled} />
        </Panel>
      )}
      {view === 'explorer' && (
        <>
          {focus.data && <Filters rel={filters.rel} distribution={undefined} />}
          <LinkExplorer
            auditId={auditId}
            focus={focus.data}
            filters={{
              area: filters.area,
              rel: filters.rel,
              term: focus.data ? filters.term : undefined,
            }}
          />
        </>
      )}
      {view === 'all' && <AllLinks auditId={auditId} />}
    </div>
  )
}

// Every stored internal link of the run. Search, filters and paging run on the
// server over the complete set, never only over the rows already loaded.
function AllLinks({ auditId }: { auditId: AuditId }) {
  const { site, t, openSite, search } = usePage()
  const update = useAuditSearch()
  const page = search.page ?? 1
  const { area, term, rel } = linkFilters(search, undefined)
  const query = useInsights(auditId, {
    part: 'links',
    page: String(page),
    ...(term ? { term } : {}),
    ...(area ? { area } : {}),
    ...(rel !== 'all' ? { rel } : {}),
  })
  const result = query.data
  return (
    <Panel className="audit-table ax-all-links">
      <Filters rel={rel} distribution={result?.distribution} />
      {result ? (
        <>
          <LinkStats result={result} rel={rel} />
          <LinkTable
            auditId={auditId}
            rows={result.rows}
            mode="all"
            explore={(url, side) =>
              openSite(site, '/audit', { ansicht: 'links', report: auditId, url, auditSide: side })
            }
            empty={
              <Notice
                title={t('auNoLinks')}
                action={
                  <Button
                    onClick={() => update({ filter: undefined, term: undefined, auditArea: undefined })}
                  >
                    {t('auClearFilter')}
                  </Button>
                }
              />
            }
          />
          <AuditPages total={result.total} links />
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
