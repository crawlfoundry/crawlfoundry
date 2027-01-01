import { useState, type ReactNode } from 'react'
import { Button, PageTools, Panel, RowButton, Select, Share, State } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DepthBucket, type StructureArea } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { auditTime } from './audit-time.ts'
import { useInsights } from './audit-state.tsx'
import { TaskButton, type TaskDraft } from './audit-finding.tsx'

// The homepage starts every path and has no column of its own.
export const steps = DepthBucket.exclude(['zero']).options
type Step = (typeof steps)[number]
const short: Record<Exclude<Step, 'unreachable'>, string> = {
  one: '1',
  two: '2',
  three: '3',
  fourFive: '4–5',
  sixPlus: '6+',
}
export const stepLabels = {
  zero: 'auDepthZero',
  one: 'auDepthOne',
  two: 'auDepthTwo',
  three: 'auDepthThree',
  fourFive: 'auDepthFourFive',
  sixPlus: 'auDepthSixPlus',
  unreachable: 'auUnreachable',
} as const satisfies Record<DepthBucket, Label>
const stepTone = {
  one: 'teal',
  two: 'teal',
  three: 'teal',
  fourFive: 'amber',
  sixPlus: 'red',
  unreachable: 'neutral',
} as const
const depthTone = (depth: number | null) =>
  depth === null ? 'neutral' : depth <= 3 ? 'teal' : depth <= 5 ? 'amber' : 'red'

export function useAreaText() {
  const { t } = usePage()
  const name = (folder: string | null) =>
    folder === null ? t('fdOtherFolders') : folder === '/' ? t('fdNoFolder') : folder
  // The heaviest problem of the area names its next step.
  const text = (area: StructureArea) => {
    const { buckets, pages, median, before } = area
    const deep = (buckets.fourFive ?? 0) + (buckets.sixPlus ?? 0)
    const lost = buckets.unreachable ?? 0
    const link = { step: t('fdStepLink'), fix: t('fdFixLink') }
    const menu = { step: t('fdStepMenu'), fix: t('fdFixMenu') }
    if (lost === pages) return { says: t('fdAreaLost'), ...link }
    if (lost * 5 >= pages) return { says: t('fdAreaPartLost', { count: lost }), ...link }
    if (median !== null && before?.median != null && median > before.median && median > 2)
      return { says: t('fdAreaDeeper', { median, before: before.median }), ...menu }
    if (deep * 10 >= pages * 3) return { says: t('fdAreaDeep', { count: deep }), ...menu }
    if (area.weakest.length)
      return {
        says: t('fdAreaWeak', { count: Object.values(area.weak).reduce((sum, n) => sum + n, 0) }),
        step: t('fdStepWeak'),
        fix: t('fdFixWeak'),
      }
    if (lost) return { says: t('fdAreaPartLost', { count: lost }), ...link }
    if (deep) return { says: t('fdAreaDeep', { count: deep }), ...menu }
    return { says: t('fdAreaGood'), step: undefined, fix: undefined }
  }
  return { name, text }
}

export function areaTask(
  subject: string,
  goal: string,
  rationale: string[],
  pages: TaskDraft['pages'],
  run: AuditSummary,
): TaskDraft {
  return { subject, goal, rationale: rationale.join('\n'), measuredAt: run.checkedAt, pages }
}
// The folder as part of a task subject, which allows no spaces.
export const folderSubject = (folder: string) =>
  'audit:structure/' + encodeURIComponent(folder).slice(0, 150)

function AreaSheet({
  area,
  run,
  search,
  open,
}: {
  area: StructureArea
  run: AuditSummary
  search: boolean
  open: ((bucket?: DepthBucket) => void) | undefined
}) {
  const { t, locale, site, openSite } = usePage()
  const words = useAreaText()
  const { says, step, fix } = words.text(area)
  const name = words.name(area.folder)
  const n = (value: number) => value.toLocaleString(locale)
  const inspect = (urlId: string) =>
    openSite(site, '/audit', {
      ansicht: 'urls',
      report: run.auditId,
      auditLens: 'links',
      auditDetail: 'links',
      url: urlId,
    })
  return (
    <div className="af-sheet">
      <div className="af-sheet-head">
        <div>
          <h3 title={name}>{name}</h3>
          <p>{says}</p>
        </div>
        <span className="af-value" title={t('fdMedianHint')}>
          <b className={depthTone(area.median)}>{area.median === null ? '–' : n(area.median)}</b>
          <small>
            {area.median === null ? t('fdNoWay') : t('fdClicksWord', { count: area.median })}
          </small>
        </span>
      </div>
      <h4>
        <span>{t('fdSubfolders')}</span>
        <small>{t('fdPagesHead')}</small>
      </h4>
      <ul className="af-lines">
        {area.folders.map((row) => (
          <li key={row.folder}>
            <div>
              <bdi title={row.folder}>{row.folder}</bdi>
              <span>{n(row.pages)}</span>
            </div>
          </li>
        ))}
        {!area.folders.length && <li className="sub">{t('fdNoSubfolders')}</li>}
      </ul>
      <h4 title={t('fdWeakHint')}>
        <span>{t('fdWeakPages')}</span>
        <small>{t('auSearchClicks')}</small>
        <small>{t('fdLinksFrom')}</small>
      </h4>
      <ul className="af-lines three">
        {area.weakest.map((page) => (
          <li key={page.urlId}>
            <RowButton title={pageAddress(page)} onClick={() => inspect(page.urlId)}>
              <bdi>{pageAddress(page)}</bdi>
              <span>{n(page.clicks)}</span>
              <b className={page.sources < 2 ? 'red' : 'amber'}>{n(page.sources)}</b>
            </RowButton>
          </li>
        ))}
        {!area.weakest.length && <li className="sub">{t(search ? 'fdNoWeak' : 'fdWeakNeedsSearch')}</li>}
      </ul>
      <div className="af-sheet-foot">
        <small>{t('fdNext')}</small>
        <strong>{step ?? t('fdNothingToDo')}</strong>
        <div>
          {open && (
            <Button icon="list" onClick={() => open()}>
              {t('fdPageCount', { count: area.pages })}
            </Button>
          )}
          {step && fix && area.folder && (
            <TaskButton
              key={area.folder}
              main={false}
              report={run.auditId}
              draft={areaTask(
                folderSubject(area.folder),
                step + ' · ' + name,
                [says, fix],
                area.weakest,
                run,
              )}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function Matrix({
  areas,
  chosen,
  choose,
  open,
  before,
}: {
  areas: StructureArea[]
  chosen: StructureArea
  choose: (area: StructureArea) => void
  open: (area: StructureArea, bucket?: DepthBucket) => void
  // Shows where the pages of an area were in the last run.
  before: boolean
}) {
  const { t, locale } = usePage()
  const words = useAreaText()
  const n = (value: number) => value.toLocaleString(locale)
  const total = (bucket: Step) => areas.reduce((sum, area) => sum + (area.buckets[bucket] ?? 0), 0)
  const head = (bucket: Step) => (bucket === 'unreachable' ? t('fdNoWay') : short[bucket])
  return (
    <div className="af-matrix" role="table" aria-label={t('fdMatrix')}>
      <div className="af-area head" role="row">
        <span role="columnheader">{t('fdFromHome')}</span>
        {steps.map((bucket) => (
          <span role="columnheader" key={bucket} title={t(stepLabels[bucket])}>
            <b className={stepTone[bucket]}>{head(bucket)}</b>
            <small>{n(total(bucket))}</small>
          </span>
        ))}
      </div>
      {areas.map((area) => {
        const name = words.name(area.folder)
        return (
          <div
            role="row"
            key={area.folder ?? 'rest'}
            className={'af-area' + (area === chosen ? ' on' : '')}
          >
            <span role="rowheader">
              <RowButton aria-pressed={area === chosen} title={name} onClick={() => choose(area)}>
                <strong>{name}</strong>
                <small>{t('fdPageCount', { count: area.pages })}</small>
              </RowButton>
            </span>
            {steps.map((bucket) => {
              const pages = area.buckets[bucket] ?? 0
              const was = area.before?.buckets[bucket]
              const weak = area.weak[bucket] ?? 0
              const title = [
                t('fdCell', { area: name, depth: t(stepLabels[bucket]), count: pages }),
                was === undefined ? '' : t('fdCellBefore', { count: was }),
                weak ? t('fdAreaWeak', { count: weak }) : '',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <span role="cell" key={bucket}>
                  <RowButton
                    title={title}
                    aria-label={title}
                    onClick={() => (pages && area.folder ? open(area, bucket) : choose(area))}
                  >
                    <span className="af-tower">
                      {before && !!was && area.before && (
                        <Share
                          size="height"
                          value={Math.max(4, (100 * was) / area.before.pages)}
                          className="was"
                        />
                      )}
                      {pages > 0 && (
                        <Share
                          size="height"
                          value={Math.max(4, (100 * pages) / area.pages)}
                          className={'now ' + stepTone[bucket]}
                        />
                      )}
                    </span>
                    <b>{pages ? n(pages) : ''}</b>
                    {weak > 0 && (
                      <em aria-hidden="true">
                        {Array.from({ length: Math.min(3, weak) }, (_, i) => (
                          <s key={i} />
                        ))}
                      </em>
                    )}
                  </RowButton>
                </span>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function Legend({ before, search }: { before: boolean; search: boolean }) {
  const { t } = usePage()
  return (
    <ul className="af-legend">
      <li>
        <i className="teal" />
        {t('fdNear')}
      </li>
      <li>
        <i className="amber" />
        {t('fdFar')}
      </li>
      <li>
        <i className="red" />
        {t('fdTooFar')}
      </li>
      <li>
        <i className="neutral" />
        {t('fdNoWay')}
      </li>
      {before && (
        <li>
          <i className="was" />
          {t('fdLastRun')}
        </li>
      )}
      {search && (
        <li>
          <i className="mark" />
          {t('fdWeakPages')}
        </li>
      )}
    </ul>
  )
}

// Areas of the website against the clicks from the homepage, the chosen area beside them.
export function AuditStructure({
  run,
  views,
  children,
}: {
  run: AuditSummary
  views: ReactNode
  children: ReactNode
}) {
  const { t, locale, site, openSite } = usePage()
  const query = useInsights(run.auditId, { part: 'structure' })
  const [picked, pick] = useState<string | null>()
  const [last, setLast] = useState(true)
  const window = query.data
  const areas = window?.areas
  const comparable = !!window?.before && !!areas?.some((area) => area.before)
  // The area that needs work first stands open.
  const chosen =
    areas?.find((area) => area.folder === picked) ??
    areas?.toSorted(
      (a, b) => (b.median ?? 99) * Math.log2(b.pages + 1) - (a.median ?? 99) * Math.log2(a.pages + 1),
    )[0]
  const list = (folder: string | undefined, filter: string | undefined) =>
    openSite(site, '/audit', {
      ansicht: 'links',
      report: run.auditId,
      auditMap: 'depth',
      auditFolder: folder,
      filter,
    })
  return (
    <>
      <PageTools
        end={
          <>
            <StructurePick value="" change={(filter) => filter && list(undefined, filter)} />
            <Button
              icon="compare"
              className="af-toggle"
              active={comparable && last}
              aria-pressed={comparable && last}
              disabled={!comparable}
              title={
                window?.before
                  ? t('fdLastRunHint', { date: auditTime(window.before.checkedAt, locale) })
                  : t('fdLastRunNone')
              }
              onClick={() => setLast(!last)}
            >
              {t('fdLastRun')}
            </Button>
          </>
        }
      >
        {views}
      </PageTools>
      <Panel className="af-board af-structure">
        {areas?.length && chosen && window ? (
          <div className="af-split">
            <div className="af-side">
              <Matrix
                areas={areas}
                chosen={chosen}
                choose={(area) => pick(area.folder)}
                open={(area, bucket) => list(area.folder ?? undefined, bucket)}
                before={comparable && last}
              />
              <Legend before={comparable && last} search={window.search} />
            </div>
            <AreaSheet
              key={chosen.folder ?? 'rest'}
              area={chosen}
              run={run}
              search={window.search}
              open={chosen.folder ? (bucket) => list(chosen.folder!, bucket) : undefined}
            />
          </div>
        ) : (
          <div className="af-none tall">
            {areas ? (
              <State title={t('fdOnlyHome')} />
            ) : window ? (
              <State kind="error" title={t('auDepthUnavailable')} />
            ) : (
              query.status
            )}
          </div>
        )}
      </Panel>
      {children}
    </>
  )
}

export const groupLabels = {
  all: 'fdAllPages',
  oneSource: 'auReachOneSource',
  noContent: 'auReachNoContent',
  orphans: 'fdOrphans',
  authorityHigh: 'fdStrongest',
  authorityLow: 'fdWeakest',
} as const satisfies Record<string, Label>

// Jumps to a list of pages by depth or link strength.
export function StructurePick({
  value,
  change,
  without = [],
}: {
  value: string
  change: (value: string) => void
  without?: string[]
}) {
  const { t } = usePage()
  const known = [
    ...Object.entries(groupLabels).filter(([key]) => !without.includes(key)),
    ...DepthBucket.options.map((key) => [key, stepLabels[key]] as const),
  ] as [string, Label][]
  return (
    <Select
      label={t('fdFindPages')}
      value={value}
      options={[
        ...(value ? [] : [{ value: '', label: t('fdFindPages') }]),
        ...known.map(([key, label]) => ({ value: key, label: t(label) })),
      ]}
      change={change}
    />
  )
}
