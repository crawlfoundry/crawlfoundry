import { useId } from 'react'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { DepthBucket, ReachFilter } from '@crawlfoundry/contracts/audit-insights'
import { Button, DataTable, State } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { AuditPages, AuditUnavailable, useAuditSearch, useInsights } from './audit-state.tsx'

const ranks = { authorityHigh: 'auAuthorityHigh', authorityLow: 'auAuthorityLow' } as const
const reaches = ReachFilter.exclude(['authorityHigh', 'authorityLow']).options
const reachLabels = {
  noContent: 'auReachNoContent',
  oneSource: 'auReachOneSource',
} as const
const reachNext = {
  orphans: 'auReachNextOrphans',
  noContent: 'auReachNextNoContent',
  oneSource: 'auReachNextOneSource',
  authorityHigh: 'auAuthorityNextHigh',
  authorityLow: 'auAuthorityNextLow',
} as const

// Relative percentile within this crawl, shown with one decimal like the contract.
export function authorityScore(value: number, locale: string) {
  return value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

const labels = {
  zero: 'auDepthZero',
  one: 'auDepthOne',
  two: 'auDepthTwo',
  three: 'auDepthThree',
  fourFive: 'auDepthFourFive',
  sixPlus: 'auDepthSixPlus',
  unreachable: 'auUnreachable',
} as const

export function AuditDepth({ auditId, sampled }: { auditId: AuditId; sampled: boolean }) {
  const { search } = usePage()
  const reach = ReachFilter.safeParse(search.filter)
  if (reach.success) return <DepthRows auditId={auditId} sampled={sampled} reach={reach.data} />
  const bucket = DepthBucket.optional().safeParse(search.filter)
  if (!bucket.success) return <AuditUnavailable />
  return <DepthRows auditId={auditId} sampled={sampled} selected={bucket.data} />
}

function DepthRows({
  auditId,
  sampled,
  selected,
  reach,
}: {
  auditId: AuditId
  sampled: boolean
  selected?: DepthBucket | undefined
  reach?: ReachFilter
}) {
  const { site, t, openSite, search, locale } = usePage()
  const change = useAuditSearch()
  const heading = useId()
  const rankHeading = useId()
  const query = useInsights(auditId, {
    part: 'depth',
    ...(reach ? { filter: reach } : { bucket: selected }),
    page: String(search.page ?? 1),
  })
  if (!query.data)
    return (
      <>
        {query.status}
        {(search.page ?? 1) > 1 && <Button onClick={() => change({ page: 1 })}>{t('firstPage')}</Button>}
      </>
    )
  const stats = query.data.distribution
  if (!stats) return <State kind="error" title={t('auDepthUnavailable')} />
  const number = (value: number) => value.toLocaleString(locale)
  const candidates = stats.orphanCandidates
  const rated = stats.authorityPages
  const ranked = reach === 'authorityHigh' || reach === 'authorityLow'
  type Row = (typeof stats.rows)[number]
  const authority =
    rated === undefined
      ? []
      : [
          {
            id: 'authority',
            title: t('auAuthority'),
            numeric: true,
            mobile: ranked,
            display: (row: Row) => (row.authority == null ? '–' : authorityScore(row.authority, locale)),
          },
        ]
  return (
    <>
      <div className="audit-depth">
        <section>
          <div className="audit-depth-head">
            <h3>{t('auDepthChart')}</h3>
            <Button
              variant="link"
              disabled={!selected && !reach}
              onClick={() => change({ filter: undefined })}
            >
              {t('auDepthAll')}
            </Button>
          </div>
          {DepthBucket.options.map((bucket) => {
            const count = stats.buckets[bucket]
            const label = t(labels[bucket])
            return (
              <Button
                key={bucket}
                variant="row"
                className="audit-depth-row"
                aria-pressed={selected === bucket}
                disabled={!count}
                onClick={() => change({ filter: selected === bucket ? undefined : bucket })}
              >
                <span>{label}</span>
                <svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
                  <rect x="0" y="0" width={(100 * count) / stats.checked} height="8" />
                </svg>
                <strong>{t('auDepthRows', { count })}</strong>
              </Button>
            )
          })}
        </section>
        <section className="stack compact">
          <dl className="audit-inventory-stats">
            {(
              [
                ['auDepthMedian', stats.median],
                ['auDepthP90', stats.p90],
                ['auDepthMax', stats.max],
              ] as const
            ).map(([label, count]) => (
              <div key={label}>
                <dt>{t(label)}</dt>
                <dd>{number(count)}</dd>
              </div>
            ))}
          </dl>
          <p>
            {t('auDepthReachable', {
              reached: stats.checked - stats.buckets.unreachable,
              total: stats.checked,
              p90: stats.p90,
            })}
          </p>
          <p className="sub">{t('auDepthBody')}</p>
          {stats.noSources > 0 && (
            <Button
              variant="link"
              onClick={() =>
                openSite(site, '/audit', {
                  report: auditId,
                  ansicht: 'urls',
                  auditLens: 'links',
                  auditCriterion: 'no_sources',
                })
              }
            >
              {t('auDepthNoSources', { count: stats.noSources })}
            </Button>
          )}
          {candidates !== undefined && (
            <div className="stack compact">
              <h3 id={heading}>{t('auLinkStrength')}</h3>
              <p className="sub">{t('auReachBody')}</p>
              <div className="actions" role="group" aria-labelledby={heading}>
                {reaches.map((value) =>
                  value === 'orphans' && candidates === null ? null : (
                    <Button
                      key={value}
                      variant="ghost"
                      active={reach === value}
                      aria-pressed={reach === value}
                      disabled={value === 'orphans' && !candidates && reach !== value}
                      onClick={() => change({ filter: reach === value ? undefined : value })}
                    >
                      {value === 'orphans'
                        ? t('auReachOrphans', { count: candidates ?? 0 })
                        : t(reachLabels[value])}
                    </Button>
                  ),
                )}
              </div>
              {candidates === null && <p className="sub">{t('auReachObserved')}</p>}
            </div>
          )}
          {rated !== undefined && (
            <div className="stack compact">
              <h3 id={rankHeading}>{t('auAuthority')}</h3>
              <p className="sub">{t('auAuthorityBody')}</p>
              <div className="actions" role="group" aria-labelledby={rankHeading}>
                {(['authorityHigh', 'authorityLow'] as const).map((value) => (
                  <Button
                    key={value}
                    variant="ghost"
                    active={reach === value}
                    aria-pressed={reach === value}
                    disabled={!rated && reach !== value}
                    onClick={() => change({ filter: reach === value ? undefined : value })}
                  >
                    {t(ranks[value])}
                  </Button>
                ))}
              </div>
              <p className="sub">
                {rated
                  ? t('auAuthorityPages', { count: rated, total: stats.checked })
                  : t('auAuthorityUnavailable')}
              </p>
              {sampled && <p className="sub">{t('auAuthoritySample')}</p>}
            </div>
          )}
        </section>
      </div>
      {reach && <p className="audit-foot">{t(reachNext[reach])}</p>}
      <DataTable
        caption={t('auDepth')}
        rows={stats.rows}
        identify={(row) => row.urlId}
        empty={<State title={t('noHits')} />}
        columns={[
          {
            id: 'path',
            title: 'URL',
            mobile: true,
            display: (row) => (
              <Button
                variant="link"
                className="audit-url"
                aria-label={t('inspectPage') + ' · ' + row.path}
                onClick={() =>
                  openSite(site, '/audit', {
                    ...search,
                    report: auditId,
                    ansicht: 'urls',
                    auditLens: 'links',
                    auditDetail: 'links',
                    url: row.urlId,
                  })
                }
              >
                <bdi>{row.path}</bdi>
              </Button>
            ),
          },
          {
            id: 'sitemap',
            title: t('auFromSitemap'),
            display: (row) => (row.fromSitemap ? t('auInSitemap') : '–'),
          },
          {
            id: 'depth',
            title: t('auDepth'),
            numeric: true,
            mobile: true,
            display: (row) => (row.depth === null ? t('auUnreachable') : number(row.depth)),
          },
          {
            id: 'sources',
            title: t('auOtherSources'),
            numeric: true,
            display: (row) =>
              row.sources ? (
                <Button
                  variant="link"
                  aria-label={t('auSideIn', { path: row.path }) + ' · ' + number(row.sources)}
                  onClick={() =>
                    openSite(site, '/audit', {
                      ansicht: 'links',
                      report: auditId,
                      url: row.urlId,
                      auditSide: 'in',
                    })
                  }
                >
                  {number(row.sources)}
                </Button>
              ) : (
                number(0)
              ),
          },
          {
            id: 'contentSources',
            title: t('auContentSources'),
            numeric: true,
            display: (row) => (row.contentSources === undefined ? '–' : number(row.contentSources)),
          },
          {
            id: 'destinations',
            title: t('auOtherTargets'),
            numeric: true,
            display: (row) => number(row.destinations),
          },
          ...authority,
        ]}
      />
      <AuditPages total={stats.total} />
    </>
  )
}
