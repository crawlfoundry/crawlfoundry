import { useLayoutEffect, useRef, useState } from 'react'
import { Badge, Button, DataTable, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import type { Connection, RecordedVitalsQuery, VitalPageResult } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { SourceError } from './source-info.tsx'
import { range } from './analytics-labels.ts'
import { useAuditSearch } from './audit-state.tsx'
import { comparePages, eligiblePaths, type Grouping } from './audit-performance-data.ts'
import { displayVital } from './audit-vitals.ts'
import { VitalStatus } from './visitor-vitals.tsx'
import { previousAccount } from './source-measurement.ts'
import { measuredWindow } from './monitor-report-data.ts'

type Group = ReturnType<typeof comparePages>['groups'][number]

const tokens = {
  year: 'apTokenYear',
  n: 'apTokenN',
  id: 'apTokenId',
  slug: 'apTokenSlug',
} as const

export function PerformanceGroups({
  source,
  canRefresh,
  metric,
}: {
  source: Connection
  canRefresh: boolean
  metric: VitalMetric
}) {
  const { site, generation, t, locale } = usePage()
  const { provider, snapshot, id, fetchedAt } = source
  if (
    !site.modules?.includes('monitoring') ||
    (provider !== 'tracking' && provider !== 'umami') ||
    source.restored ||
    !fetchedAt ||
    previousAccount(source) ||
    snapshot?.kind !== 'traffic' ||
    !snapshot.measuredThrough
  )
    return null
  const inventory = snapshot.groups.page ?? []
  const paths = eligiblePaths(inventory)
  const key = [generation, site.workspaceId, site.accessRevision, site.revision, id, fetchedAt].join('/')
  return (
    <Panel
      title={t('apGroups')}
      className="audit-table ax-fit"
      tools={
        <span className="sub">
          {range(t, locale, measuredWindow(snapshot.current))} · {t('apUrls', { count: paths.length })}
        </span>
      }
    >
      {paths.length > 0 && (
        <PageReadings
          key={key}
          query={{ id, fetchedAt }}
          paths={paths}
          metric={metric}
          canFetch={canRefresh && !source.failure && !source.loading}
        />
      )}
    </Panel>
  )
}

function PageReadings({
  query,
  paths,
  canFetch,
  metric,
}: {
  query: RecordedVitalsQuery
  paths: string[]
  canFetch: boolean
  metric: VitalMetric
}) {
  const { client, t, locale, search, feed, generation } = usePage()
  const select = useAuditSearch()
  const saved = useSiteQuery(['recorded-vitals', query], (signal) =>
    client.recordedVitals(query, signal),
  )
  const [grouping, regroup] = useState<Grouping>('directory')
  const [scope, choose] = useState('')
  const [status, filter] = useState('all')
  const [allGroups, expandGroups] = useState(false)
  const [allUrls, expandUrls] = useState(false)
  const [pending, setPending] = useState('')
  const [result, receive] = useState<VitalPageResult>()
  const [error, fail] = useState<unknown>()
  const controller = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => controller.current?.abort(), [])
  async function fetchPage(page: string) {
    if (!canFetch || controller.current || feed.getSnapshot().generation !== generation) return
    const request = new AbortController()
    controller.current = request
    const active = () => !request.signal.aborted && feed.getSnapshot().generation === generation
    setPending(page)
    receive(undefined)
    fail(undefined)
    try {
      const read = await client.pageVitals({ ...query, page }, request.signal)
      if (!active()) return
      if (read.ok) await saved.refetch()
      else receive(read)
    } catch (reason) {
      if (active()) fail(reason)
    } finally {
      if (active()) {
        controller.current = null
        setPending('')
      }
    }
  }
  const title = (name: string) =>
    name === 'home'
      ? t('apHome')
      : name === 'root'
        ? t('apRoot')
        : name.replace(
            /\{(year|n|id|slug)\}/g,
            (_, token: keyof typeof tokens) => '{' + t(tokens[token]) + '}',
          )
  return (
    <>
      <div className="toolbar audit-controls">
        <Segments
          label={t('apGroupBy')}
          value={grouping}
          change={(next) => {
            regroup(next)
            choose('')
            expandGroups(false)
            expandUrls(false)
          }}
          options={[
            { value: 'directory', label: t('apByDirectory') },
            { value: 'pattern', label: t('apByPattern') },
          ]}
        />
      </div>
      <ResultPanel query={saved}>
        {({ pages }) => {
          const { rows, groups, measured } = comparePages(paths, pages, metric, grouping)
          const ratings = [
            ['good', rows.filter((r) => r.rating === 'good').length],
            ['medium', rows.filter((r) => r.rating === 'medium').length],
            ['poor', rows.filter((r) => r.rating === 'poor').length],
          ] as const
          const visible = rows.filter(
            (r) =>
              (!scope || scope === r.name) &&
              (status === 'all' ||
                (status === 'affected' ? r.rating === 'poor' || r.rating === 'medium' : !r.rating)),
          )
          return (
            <>
              <div className="toolbar audit-controls">
                <Select
                  label={t('auVitMetric')}
                  value={metric}
                  change={(filter) => select({ filter, page: search.page })}
                  options={VitalMetric.options.map((value) => ({ value, label: value.toUpperCase() }))}
                />
                <span className="sub">{t('apMeasured', { measured, total: paths.length })}</span>
                {measured > 0 && (
                  <span
                    className="ap-split"
                    role="img"
                    aria-label={ratings.map(([k, v]) => k + ' ' + v).join(', ')}
                  >
                    {ratings.map(([key, value]) =>
                      value ? <span key={key} className={key} style={{ flexGrow: value }} /> : null,
                    )}
                  </span>
                )}
                <Button
                  variant="link"
                  icon="refresh"
                  disabled={saved.isFetching || !!pending}
                  onClick={() => {
                    saved.refetch().catch(() => undefined)
                  }}
                >
                  {t('apReload')}
                </Button>
              </div>
              <DataTable
                caption={t('apGroups')}
                rows={allGroups ? groups : groups.slice(0, 8)}
                identify={(row) => row.name}
                empty={null}
                columns={[
                  {
                    id: 'group',
                    title: t('apGroup'),
                    mobile: true,
                    display: (row) => (
                      <Button
                        variant="link"
                        className="audit-url"
                        aria-pressed={scope === row.name}
                        onClick={() => choose(scope === row.name ? '' : row.name)}
                      >
                        <bdi>{title(row.name)}</bdi>
                      </Button>
                    ),
                  },
                  {
                    id: 'coverage',
                    title: t('apCoverage'),
                    mobile: true,
                    numeric: true,
                    display: (row) => row.measured + ' / ' + row.total,
                  },
                  // Rating and spread stay hidden until any URL has a P75.
                  ...(measured === 0
                    ? []
                    : [
                        {
                          id: 'ratings',
                          title: t('vvStatus'),
                          mobile: true,
                          display: (row: Group) =>
                            row.measured === 0 ? (
                              t('vvNoValue')
                            ) : (
                              <div className="actions">
                                <Badge tone="teal">
                                  {t('auVitExcellent')} · {row.good}
                                </Badge>
                                <Badge tone="amber">
                                  {t('auVitMedium')} · {row.medium}
                                </Badge>
                                <Badge tone="red">
                                  {t('auVitPoor')} · {row.poor}
                                </Badge>
                              </div>
                            ),
                        },
                        {
                          id: 'spread',
                          title: t('apSpread'),
                          mobile: true,
                          display: ({ lowest, highest }: Group) =>
                            lowest === null || highest === null
                              ? t('vvNoValue')
                              : lowest === highest
                                ? displayVital(metric, lowest, locale)
                                : t('apSpreadRange', {
                                    low: displayVital(metric, lowest, locale),
                                    high: displayVital(metric, highest, locale),
                                  }),
                        },
                      ]),
                ]}
              />
              {groups.length > 8 && (
                <Button
                  variant="link"
                  aria-expanded={allGroups}
                  onClick={() => expandGroups(!allGroups)}
                >
                  {allGroups ? t('apLess') : t('apMoreGroups', { count: groups.length })}
                </Button>
              )}
              <div className="toolbar audit-controls">
                <Select
                  label={t('apGroup')}
                  value={scope}
                  change={choose}
                  options={[
                    { value: '', label: t('allPages') },
                    ...groups.map(({ name }) => ({ value: name, label: title(name) })),
                  ]}
                />
                <Select
                  label={t('vvStatus')}
                  value={status}
                  change={filter}
                  options={[
                    { value: 'all', label: t('apAll') },
                    { value: 'affected', label: t('apAffected') },
                    { value: 'missing', label: t('vvNoValue') },
                  ]}
                />
                <span role="status">{t('apUrls', { count: visible.length })}</span>
              </div>
              {!!error && <LoadProblem error={error} />}
              {result &&
                !result.ok &&
                (result.issue === 'quota' || result.issue === 'empty' ? (
                  <Notice tone="amber" title={t(result.issue === 'quota' ? 'vvBusy' : 'vvPageEmpty')} />
                ) : (
                  <SourceError issue={result.issue} />
                ))}
              <DataTable
                caption={t('apGroups') + ' · ' + metric.toUpperCase()}
                rows={allUrls ? visible : visible.slice(0, 10)}
                identify={(row) => row.path}
                empty={<p className="audit-foot sub">{t('noHits')}</p>}
                columns={[
                  {
                    id: 'path',
                    title: 'URL',
                    mobile: true,
                    display: (row) => <bdi className="url-path">{row.path}</bdi>,
                  },
                  {
                    id: 'group',
                    title: t('apGroup'),
                    display: (row) => <bdi>{title(row.name)}</bdi>,
                  },
                  {
                    id: 'p75',
                    title: metric.toUpperCase() + ' · P75',
                    mobile: true,
                    display: (row) =>
                      row.p75 !== null ? (
                        <div className="actions">
                          <strong>{displayVital(metric, row.p75, locale)}</strong>
                          <VitalStatus metric={metric} value={row.p75} />
                          <span className="sub">
                            {row.count === null
                              ? t('vvCountUnknown')
                              : t('vvCount', { count: row.count })}
                          </span>
                        </div>
                      ) : row.saved || !canFetch ? (
                        t(row.saved ? 'vvNoValue' : 'apNotSaved')
                      ) : (
                        <Button
                          disabled={!!pending || saved.isFetching}
                          aria-label={t('vvFetch') + ' · ' + row.path}
                          onClick={() => {
                            fetchPage(row.path).catch(() => undefined)
                          }}
                        >
                          {t(pending === row.path ? 'vvFetching' : 'vvFetch')}
                        </Button>
                      ),
                  },
                ]}
              />
              {visible.length > 10 && (
                <Button variant="link" aria-expanded={allUrls} onClick={() => expandUrls(!allUrls)}>
                  {allUrls ? t('apLess') : t('apMoreUrls', { count: visible.length })}
                </Button>
              )}
            </>
          )
        }}
      </ResultPanel>
    </>
  )
}
