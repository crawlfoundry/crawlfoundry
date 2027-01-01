import { z } from 'zod'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { AuditFolder, DepthBucket, ReachFilter } from '@crawlfoundry/contracts/audit-insights'
import { Button, DataTable, Panel, State } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { AuditPages, AuditUnavailable, useAuditSearch, useInsights } from './audit-state.tsx'
import { DetailHeading } from './audit-detail-layout.tsx'
import { TaskButton } from './audit-finding.tsx'
import {
  folderSubject,
  groupLabels,
  stepLabels,
  StructurePick,
  useAreaText,
} from './audit-structure.tsx'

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

const adviceKeys = {
  ...reachNext,
  all: 'fdPickGroupText',
  zero: 'fdListNear',
  one: 'fdListNear',
  two: 'fdListNear',
  three: 'fdListNear',
  fourFive: 'fdFixMenu',
  sixPlus: 'fdFixMenu',
  unreachable: 'fdFixLink',
} as const
const stepKeys = {
  orphans: 'fdStepLink',
  noContent: 'fdStepContent',
  oneSource: 'fdStepWeak',
  authorityLow: 'fdStepWeak',
  fourFive: 'fdStepMenu',
  sixPlus: 'fdStepMenu',
  unreachable: 'fdStepLink',
} as const

const Pick = z.enum(['all', ...ReachFilter.options, ...DepthBucket.options])
type Pick = z.infer<typeof Pick>

// The pages behind one field of the structure or one group of link strength, with the next step.
export function DepthPages({ run, sampled }: { run: AuditSummary; sampled: boolean }) {
  const { search } = usePage()
  const pick = Pick.safeParse(search.filter ?? 'all')
  const folder = AuditFolder.optional().safeParse(search.auditFolder)
  if (!pick.success || !folder.success) return <AuditUnavailable />
  return <DepthList run={run} sampled={sampled} pick={pick.data} folder={folder.data} />
}

// What limits the list: how the values came about and which pages have none.
function groupFacts(
  t: ReturnType<typeof usePage>['t'],
  reach: ReachFilter | undefined,
  sampled: boolean,
  stats:
    | {
        authorityPages?: number | undefined
        checked: number
        orphanCandidates?: number | null | undefined
      }
    | null
    | undefined,
) {
  if (!reach) return []
  if (reach !== 'authorityHigh' && reach !== 'authorityLow')
    return stats?.orphanCandidates === null
      ? [t('auReachBody'), t('auReachObserved')]
      : [t('auReachBody')]
  const rated = stats?.authorityPages
  return [
    t('auAuthorityBody'),
    ...(rated === undefined
      ? []
      : [
          rated
            ? t('auAuthorityPages', { count: rated, total: stats.checked })
            : t('auAuthorityUnavailable'),
        ]),
    ...(sampled ? [t('auAuthoritySample')] : []),
  ]
}

function DepthList({
  run,
  sampled,
  pick,
  folder,
}: {
  run: AuditSummary
  sampled: boolean
  pick: Pick
  folder: string | undefined
}) {
  const { site, t, openSite, search, locale } = usePage()
  const change = useAuditSearch()
  const words = useAreaText()
  const auditId = run.auditId
  const reach = ReachFilter.safeParse(pick).data
  const bucket = DepthBucket.safeParse(pick).data
  const query = useInsights(auditId, {
    part: 'depth',
    ...(reach ? { filter: reach } : { bucket }),
    folder,
    page: String(search.page ?? 1),
  })
  const stats = query.data?.distribution
  const number = (value: number) => value.toLocaleString(locale)
  const candidates = stats?.orphanCandidates
  const rated = stats?.authorityPages
  const ranked = reach === 'authorityHigh' || reach === 'authorityLow'
  const label = t(bucket ? stepLabels[bucket] : groupLabels[pick as keyof typeof groupLabels])
  const title = folder ? words.name(folder) + ', ' + label : label
  // All pages of an area share the advice of the area.
  const areas = useInsights(auditId, { part: 'structure' }, pick === 'all' && !!folder).data?.areas
  const area = areas?.find((entry) => entry.folder === folder)
  const whole = area && words.text(area)
  const step = whole
    ? whole.step
    : pick in stepKeys
      ? t(stepKeys[pick as keyof typeof stepKeys])
      : undefined
  const advice = whole ? [whole.says, whole.fix].filter(Boolean).join(' ') : t(adviceKeys[pick])
  type Row = NonNullable<typeof stats>['rows'][number]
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
  const facts = groupFacts(t, reach, sampled, stats)
  return (
    <>
      <DetailHeading
        parent={{ name: t('fdStructure'), to: { ansicht: 'links', report: auditId, auditMap: 'depth' } }}
        title={title}
        run={run}
        main={
          step &&
          !!stats?.total && (
            <TaskButton
              report={auditId}
              draft={{
                subject: folderSubject(folder ?? '') + '/' + pick,
                goal: step + ' · ' + title,
                rationale: advice,
                measuredAt: run.checkedAt,
                pages: stats.rows,
              }}
            />
          )
        }
      />
      <div className="af-page wide">
        <Panel className="af-board" title={t('fdNext')}>
          <div className="af-advice">
            <strong>{step ?? t(pick === 'all' && !whole ? 'fdPickGroup' : 'fdNothingToDo')}</strong>
            <p className="plain">{advice}</p>
            {facts.map((text) => (
              <p key={text} className="plain sub">
                {text}
              </p>
            ))}
          </div>
        </Panel>
        <Panel
          className="af-board audit-table audit-depth-panel"
          title={t('fdPagesHead') + (stats ? ' · ' + number(stats.total) : '')}
          tools={
            <StructurePick
              value={pick}
              without={candidates === null ? ['orphans'] : []}
              change={(filter) => change({ filter })}
            />
          }
        >
          {stats ? (
            <>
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
                    display: (row) =>
                      row.contentSources === undefined ? '–' : number(row.contentSources),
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
          ) : (
            <div className="af-none tall">
              {query.data ? <State kind="error" title={t('auDepthUnavailable')} /> : query.status}
              {query.failed && (search.page ?? 1) > 1 && (
                <Button onClick={() => change({ page: 1 })}>{t('firstPage')}</Button>
              )}
            </div>
          )}
        </Panel>
      </div>
    </>
  )
}
