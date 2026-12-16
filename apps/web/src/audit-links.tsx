import { useState } from 'react'
import { Badge, Button, DataTable, Icon, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { UrlId, type AuditId } from '@crawlfoundry/contracts/access'
import { Placement } from '@crawlfoundry/contracts/evidence'
import { LinkFilter, type LinkInsight } from '@crawlfoundry/contracts/audit-insights'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { LinkGraph } from './audit-graph.tsx'
import { AuditDepth } from './audit-depth.tsx'
import { AuditAnchors } from './audit-anchors.tsx'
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
        <div className="audit-stat-row audit-link-stats">
          {counts.map((key) => {
            const count = totals[key]
            return (
              <Button
                variant="ghost"
                key={key}
                active={key === rel}
                aria-pressed={key === rel}
                disabled={count === null}
                onClick={() => update({ filter: key === rel ? 'all' : key })}
              >
                <span>
                  {t(
                    key === 'all'
                      ? 'auOccurrences'
                      : key === 'broken'
                        ? 'auBroken'
                        : key === 'redirect'
                          ? 'auRedirected'
                          : relations[key],
                  )}
                </span>
                <strong>{count?.toLocaleString(locale) ?? '–'}</strong>
              </Button>
            )
          })}
        </div>
      )}
      {hint && <p className="audit-foot sub">{t(hint)}</p>}
    </>
  )
}

const identity = (row: LinkInsight) =>
  JSON.stringify([
    row.source.urlId,
    row.target.urlId,
    row.placement,
    row.requested,
    row.flags,
    row.anchor,
    row.emptyAnchor,
  ])
function Flags({ row }: { row: LinkInsight }) {
  const { t } = usePage()
  const attributes = ['nofollow', 'sponsored', 'ugc'].filter((_, index) => row.flags & (1 << index))
  return (
    <div className="audit-flags">
      <span className="audit-tag">{t(`place_${row.placement}`)}</span>
      {row.targetNoindex && <span className="audit-tag">noindex</span>}
      {row.weak && <span className="audit-tag">{t('auTargetWeak')}</span>}
      {attributes.map((key) => (
        <span className="audit-tag" key={key}>
          {key}
        </span>
      ))}
    </div>
  )
}

function LinkAddress({ row, side }: { row: LinkInsight; side: 'in' | 'out' }) {
  const { t } = usePage()
  const update = useAuditSearch()
  const page = side === 'out' ? row.source : row.target
  return (
    <div className="audit-address">
      <Button
        variant="link"
        className="audit-url"
        aria-label={t(side === 'in' ? 'auSideIn' : 'auSideOut', { path: page.path })}
        onClick={() => update({ auditSide: side, url: page.urlId })}
      >
        <bdi>{page.path}</bdi>
      </Button>
      {side === 'in' && row.canonical && (
        <div className="sub">
          {t('auCanonical')} · <bdi>{row.canonicalPath ?? t('auCanonical_external')}</bdi>
        </div>
      )}
      {side === 'in' && row.requested && (
        <div className="sub">
          {t('auOriginal')} <bdi>{row.requested}</bdi>
        </div>
      )}
    </div>
  )
}

function LinkModes({ auditId }: { auditId: AuditId }) {
  const { t, site, openSite, search } = usePage()
  const update = useAuditSearch()
  return (
    <div className="toolbar audit-controls audit-link-modes">
      <Segments
        label={t('auLinkDisplay')}
        value={search.auditMap ?? 'table'}
        options={[
          { value: 'table', label: t('auTable') },
          { value: 'graph', label: t('auGraphView') },
          { value: 'depth', label: t('auDepth') },
        ]}
        change={(mode) => {
          const auditMap = mode === 'graph' || mode === 'depth' ? mode : undefined
          if (mode === 'depth' || search.auditMap === 'depth')
            openSite(site, '/audit', { ansicht: 'links', report: auditId, auditMap })
          else update({ auditMap, page: search.page })
        }}
      />
      {search.auditMap !== 'depth' && (
        <Button
          variant="link"
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'urls',
              report: auditId,
              auditLens: 'links',
              auditCriterion: 'no_sources',
            })
          }
        >
          {t('auNoSourcesAction')}
        </Button>
      )}
    </div>
  )
}

export function AuditLinks({ auditId, sampled }: { auditId: AuditId; sampled: boolean }) {
  const { search } = usePage()
  if (search.auditMap === 'depth')
    return (
      <Panel className="audit-table audit-depth-panel">
        <LinkModes auditId={auditId} />
        <AuditDepth auditId={auditId} sampled={sampled} />
      </Panel>
    )
  const focus = UrlId.optional().safeParse(search.url)
  if (!focus.success || (!focus.data && search.auditSide)) return <AuditUnavailable />
  return <Links auditId={auditId} focus={focus.data} />
}

function Links({ auditId, focus }: { auditId: AuditId; focus: UrlId | undefined }) {
  const { site, t, openSite, search, locale } = usePage()
  const update = useAuditSearch()
  const page = search.page ?? 1
  const filters = linkFilters(search, focus)
  const { area: auditArea, term, side, rel } = filters
  const query = useInsights(auditId, {
    part: 'links',
    page: String(page),
    ...filters,
  })
  const result = query.data
  const [anchorsOpen, setAnchorsOpen] = useState(false)
  return (
    <>
      {focus && (
        <Panel
          className="audit-focus"
          title={<bdi>{result?.focus?.path ?? t('auFocused')}</bdi>}
          tools={
            <div className="actions">
              <Button
                variant="link"
                onClick={() =>
                  openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: focus })
                }
              >
                {t('pageDetails')}
              </Button>
              <Button
                variant="ghost"
                icon="close"
                onClick={() => update({ url: undefined, auditSide: undefined })}
              >
                {t('auResetFocus')}
              </Button>
            </div>
          }
        >
          <div className="toolbar">
            <Segments
              label={t('auDirection')}
              value={side ?? 'in'}
              options={[
                { value: 'in', label: t('incoming') },
                { value: 'out', label: t('outgoing') },
              ]}
              change={(auditSide) => update({ auditSide })}
            />
          </div>
        </Panel>
      )}
      <Panel className="audit-table audit-links">
        <LinkModes auditId={auditId} />
        <div className="toolbar audit-controls">
          <Select
            label={t('auPlacement')}
            value={auditArea ?? ''}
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
                  result?.distribution?.[value] !== null,
              )
              .map((value) => ({ value, label: t(relations[value]) }))}
            change={(filter) => update({ filter })}
          />
          <AuditSearch key={term ?? ''} label={t('auSearchLinks')} />
        </div>
        {result ? (
          <>
            <LinkStats result={result} rel={rel} />
            <AuditAnchors anchors={result.anchors} open={anchorsOpen} toggle={setAnchorsOpen} />
            {search.auditMap === 'graph' && result.rows.length > 0 && (
              <LinkGraph key={[page, term, auditArea, side, focus, rel].join(':')} rows={result.rows} />
            )}
            <DataTable
              caption={t('auGraph')}
              rows={result.rows}
              identify={identity}
              empty={
                <Notice
                  title={t('auNoLinks')}
                  description={t('auLinkNote')}
                  action={
                    <Button
                      onClick={() => openSite(site, '/audit', { ansicht: 'links', report: auditId })}
                    >
                      {t('auClearFilter')}
                    </Button>
                  }
                />
              }
              columns={[
                {
                  id: 'connection',
                  title: t('auSourcePage') + ' → ' + t('auTargetPage'),
                  mobile: true,
                  display: (row) => (
                    <div className="audit-connection">
                      <LinkAddress row={row} side="out" />
                      <Icon name="right" />
                      <LinkAddress row={row} side="in" />
                      <div className="audit-narrow sub">
                        {row.emptyAnchor ? t('auEmptyAnchor') : row.anchor && <bdi>{row.anchor}</bdi>}{' '}
                        <Flags row={row} />
                        {row.status !== null && 'HTTP ' + row.status}
                      </div>
                    </div>
                  ),
                },
                {
                  id: 'anchor',
                  title: t('auAnchor'),
                  display: (r) => <bdi>{r.emptyAnchor ? t('auEmptyAnchor') : (r.anchor ?? '–')}</bdi>,
                },
                {
                  id: 'placement',
                  title: t('auPlacement') + ' · rel',
                  display: (row) => <Flags row={row} />,
                },
                {
                  id: 'status',
                  title: t('httpShort'),
                  numeric: true,
                  display: (r) =>
                    r.status === null ? (
                      t('notMeasured')
                    ) : r.status >= 400 ? (
                      <Badge tone="red">{r.status}</Badge>
                    ) : (
                      r.status
                    ),
                },
                {
                  id: 'count',
                  title: t('auOccurrences'),
                  numeric: true,
                  mobile: true,
                  display: (r) => r.count.toLocaleString(locale),
                },
              ]}
            />
            <AuditPages total={result.total} links />
            <p className="audit-foot sub">
              {t('auLinkNote')} {result.distribution && t('auLinkScope')}
            </p>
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
