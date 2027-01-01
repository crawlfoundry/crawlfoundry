import { useRef, useState, type ReactNode } from 'react'
import {
  Button,
  type Column,
  DataTable,
  Icon,
  Pager,
  Panel,
  RowButton,
  Segments,
  Select,
  Share,
  State,
} from '@crawlfoundry/ui'
import { AuditId } from '@crawlfoundry/contracts/access'
import {
  ChangeState,
  comparedFindings,
  completeComparison,
  healthBreak,
  levelCounts,
  runHealth,
  ruleChangeLimit,
  type RunDetail,
  type RunPoint,
  type RunStats,
} from '@crawlfoundry/contracts/audit-stats'
import { pageAddress, Rule } from '@crawlfoundry/contracts/evidence'
import { LoadProblem, advice } from './evidence.tsx'
import { RequestError } from './api.ts'
import { useNarrow } from './window-frame.tsx'
import { displayDate, usePage } from './context.ts'
import type { Label } from './messages.ts'
import { auditTime } from './audit-time.ts'
import { useAuditSearch } from './audit-state.tsx'
import { httpErrors, useAuditStats, type Stat } from './audit-statistics-data.tsx'
import { DetailHeading } from './audit-detail-layout.tsx'
import { ChartSpace } from './audit-evidence.tsx'
import { firstSentence, ruleSubject, TaskButton } from './audit-finding.tsx'
import { NextStep } from './audit-finding-page.tsx'
import { pagerText } from './overview-pager.ts'

type Compared = Stat<'compare'>
type Part = ChangeState | 'open'
const parts = ['new', 'fixed', 'unchanged', 'open'] as const
const partLabels = {
  new: 'fdNew',
  fixed: 'fdFixed',
  unchanged: 'fdSame',
  open: 'axNotComparable',
} as const satisfies Record<Part, Label>
const partTone = { new: 'red', fixed: 'teal', unchanged: '', open: '' } as const

type Metric = {
  key: Label
  value: (run: RunDetail, stats: RunStats | null) => number | null
  positive?: boolean
}
const levels = (stats: RunStats | null) => stats && levelCounts(stats.rules)
const metrics: Metric[] = [
  { key: 'asCrawled', value: (r) => r.pagesChecked, positive: true },
  { key: 'asHealth', value: (_, s) => runHealth(s), positive: true },
  { key: 'asFindings', value: (r) => r.findingCount },
  { key: 'errors', value: (_, s) => levels(s)?.error ?? null },
  { key: 'warnings', value: (_, s) => levels(s)?.warning ?? null },
  { key: 'auHints', value: (_, s) => levels(s)?.notice ?? null },
  { key: 'auWithFindings', value: (_, s) => s?.affected ?? null },
  { key: 'asBroken', value: (_, s) => (s ? httpErrors(s) : null) },
  { key: 'asNoindex', value: (_, s) => s?.noindex ?? null },
  { key: 'asNoCanonical', value: (_, s) => s?.canonical.none ?? null },
  { key: 'asHreflangProblems', value: (_, s) => s?.hreflang.problems ?? null },
  { key: 'asOutsideSitemap', value: (_, s) => s?.sitemap?.outside ?? null },
  { key: 'asWeak', value: (_, s) => s?.links?.weak ?? null },
  { key: 'fdDepthMedian', value: (_, s) => s?.depth?.median ?? null },
  { key: 'asWithMarkup', value: (_, s) => s?.markup.with ?? null, positive: true },
]

// One rule in both runs. open: findings whose page the other run did not check alike.
type Row = {
  rule: Rule
  before: number | null
  after: number | null
  counts: Record<ChangeState, number> | null
  openBefore: number
  openAfter: number
  failed: number
  sampledOut: number
}
const openOf = (row: Row) => row.openBefore + row.openAfter
const countOf = (row: Row, part: Part) => (part === 'open' ? openOf(row) : (row.counts?.[part] ?? 0))

function compareRules(data: Compared): Row[] {
  const { keep } = comparedFindings(data.before, data.after)
  const keys = new Set([
    ...Object.keys(data.before.stats?.rules ?? {}),
    ...Object.keys(data.after.stats?.rules ?? {}),
    ...Object.keys(data.pages ?? {}),
  ])
  return [...keys].flatMap((key) => {
    const rule = Rule.safeParse(key).data
    if (!rule) return []
    const known = keep(rule)
    const pages = data.pages?.[rule]
    const counts =
      data.pages && known
        ? { new: pages?.new ?? 0, fixed: pages?.fixed ?? 0, unchanged: pages?.unchanged ?? 0 }
        : null
    const before = data.before.stats ? (data.before.stats.rules[rule] ?? 0) : null
    const after = data.after.stats ? (data.after.stats.rules[rule] ?? 0) : null
    const row = {
      rule,
      before,
      after,
      counts,
      openBefore: Math.max(0, (before ?? 0) - (counts ? counts.fixed + counts.unchanged : 0)),
      openAfter: Math.max(0, (after ?? 0) - (counts ? counts.new + counts.unchanged : 0)),
      failed: pages?.failed ?? 0,
      sampledOut: pages?.sampledOut ?? 0,
    }
    return before || after || (counts && (counts.new || counts.fixed || counts.unchanged)) ? [row] : []
  })
}
const sumOf = (rows: Row[], value: (row: Row) => number) =>
  rows.reduce((total, row) => total + value(row), 0)

// Why two runs cannot be compared as a whole.
export const samePages = ({ before, after, common }: Compared) =>
  common?.pages === before.pagesChecked && common.pages === after.pagesChecked
export const whyApart = (data: Compared) =>
  !data.pages
    ? 'fdWhyDetails'
    : healthBreak(data.before, data.after) !== undefined
      ? 'fdWhyRules'
      : samePages(data)
        ? 'fdWhyFindings'
        : 'fdWhyPages'

// Name and day of a run where the time has no room.
export function runShort(run: RunPoint, t: ReturnType<typeof usePage>['t'], locale: 'de' | 'en') {
  const day = { day: '2-digit', month: 'short' } as const
  const time = { hour: '2-digit', minute: '2-digit' } as const
  const date = new Intl.DateTimeFormat(locale, run.number ? day : { ...day, ...time })
  return [run.number && t('fdRun', { number: run.number }), date.format(run.checkedAt)]
    .filter(Boolean)
    .join(', ')
}
// What both runs checked alike when they cannot be compared as a whole.
export function sharedBasis(data: Compared) {
  const { keep } = comparedFindings(data.before, data.after)
  return !completeComparison(data) && Rule.options.some(keep) ? data.common : null
}
export function runName(run: RunPoint, t: ReturnType<typeof usePage>['t'], locale: 'de' | 'en') {
  return run.number ? t('fdRun', { number: run.number }) : displayDate(run.checkedAt, locale)
}

type Flow = { before: RunPoint; after: RunPoint; rows: Row[] }
// The findings of the older run on the left, of the newer one on the right. What stays runs through.
function Stream({
  before,
  after,
  rows,
  part,
  choose,
}: Flow & { part: Part; choose: (part: Part) => void }) {
  const { t, locale } = usePage()
  const height = 292
  const fixed = sumOf(rows, (row) => countOf(row, 'fixed'))
  const same = sumOf(rows, (row) => countOf(row, 'unchanged'))
  const added = sumOf(rows, (row) => countOf(row, 'new'))
  const openBefore = sumOf(rows, (row) => row.openBefore)
  const openAfter = sumOf(rows, (row) => row.openAfter)
  const left = fixed + same + openBefore
  const right = added + same + openAfter
  const n = (value: number) => value.toLocaleString(locale)
  return (
    <ChartSpace height={height}>
      {(width) => {
        const head = 26
        const gap = 9
        const bar = 12
        let scale = (height - head - 2 * gap) / Math.max(1, left, right)
        const tall = (value: number) => (value ? Math.max(3, value * scale) : 0)
        // A thin band still needs the height of its label.
        const room = (value: number) => (value ? Math.max(17, tall(value)) + gap : 0)
        for (let i = 0; i < 8; i++)
          scale *=
            (height - head) /
            Math.max(
              height - head,
              room(fixed) + room(same) + room(openBefore) - gap,
              room(added) + room(same) + room(openAfter) - gap,
            )
        const y = {
          fixed: head,
          sameLeft: head + room(fixed),
          added: head,
          sameRight: head + room(added),
        }
        const openLeft = y.sameLeft + room(same)
        const openRight = y.sameRight + room(same)
        const end = width - bar
        const middle = width / 2
        const reach = width * 0.42
        const stub = width * 0.16
        const label = (top: number, value: number) => top + Math.max(12, tall(value)) / 2 + 4
        // Below a band that is thinner than its label, otherwise in its middle.
        const beside = (top: number, value: number) =>
          tall(value) < 14 ? top + tall(value) + 12 : label(top, value)
        const flow = (from: number, to: number, size: number) =>
          `M${bar} ${from}C${middle} ${from} ${middle} ${to} ${end} ${to}V${to + size}C${middle} ${to + size} ${middle} ${from + size} ${bar} ${from + size}Z`
        const group = (id: Part) => ({
          className: 'af-flow ' + id + (part === id ? ' on' : ''),
          onClick: () => choose(id),
        })
        return (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={t('fdFlow', { fixed, same, added, open: openBefore + openAfter })}
          >
            <defs>
              <linearGradient id="af-leaves" x1="0" x2="1">
                <stop offset="0" className="good" stopOpacity="0.34" />
                <stop offset="1" className="good" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="af-comes" x1="0" x2="1">
                <stop offset="0" className="bad" stopOpacity="0" />
                <stop offset="1" className="bad" stopOpacity="0.36" />
              </linearGradient>
              <pattern
                id="af-hatch"
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width="6" height="6" className="soft" />
                <line x1="0" y1="0" x2="0" y2="6" className="hatch" />
              </pattern>
            </defs>
            <text x="0" y="12" className="af-text">
              <tspan className="strong">{n(left)}</tspan> {runName(before, t, locale)}
            </text>
            <text x={width} y="12" textAnchor="end" className="af-text">
              {runName(after, t, locale)} <tspan className="strong">{n(right)}</tspan>
            </text>
            {same > 0 && (
              <g {...group('unchanged')}>
                <path d={flow(y.sameLeft, y.sameRight, tall(same))} className="band" />
                <rect x="0" y={y.sameLeft} width={bar} height={tall(same)} rx="3" />
                <rect x={end} y={y.sameRight} width={bar} height={tall(same)} rx="3" />
                <text
                  x={middle}
                  y={label((y.sameLeft + y.sameRight) / 2, same)}
                  textAnchor="middle"
                  className="af-text strong"
                >
                  {t('fdSameCount', { count: same })}
                </text>
              </g>
            )}
            {fixed > 0 && (
              <g {...group('fixed')}>
                <rect x={bar} y={y.fixed} width={reach} height={tall(fixed)} fill="url(#af-leaves)" />
                <rect x="0" y={y.fixed} width={bar} height={tall(fixed)} rx="3" />
                <text x={bar + 10} y={beside(y.fixed, fixed)} className="af-text strong">
                  {t('fdFixedCount', { count: fixed })}
                </text>
              </g>
            )}
            {added > 0 && (
              <g {...group('new')}>
                <rect
                  x={end - reach}
                  y={y.added}
                  width={reach}
                  height={tall(added)}
                  fill="url(#af-comes)"
                />
                <rect x={end} y={y.added} width={bar} height={tall(added)} rx="3" />
                <text
                  x={end - 10}
                  y={beside(y.added, added)}
                  textAnchor="end"
                  className="af-text strong"
                >
                  {t('fdNewCount', { count: added })}
                </text>
              </g>
            )}
            {openBefore + openAfter > 0 && (
              <g {...group('open')}>
                {openBefore > 0 && (
                  <rect
                    x="0"
                    y={openLeft}
                    width={stub}
                    height={tall(openBefore)}
                    fill="url(#af-hatch)"
                    rx="3"
                  />
                )}
                {openAfter > 0 && (
                  <rect
                    x={width - stub}
                    y={openRight}
                    width={stub}
                    height={tall(openAfter)}
                    fill="url(#af-hatch)"
                    rx="3"
                  />
                )}
                {openBefore > 0 && (
                  <text
                    x={stub + 8}
                    y={Math.min(height - 3, label(openLeft, openBefore))}
                    className="af-text"
                  >
                    {n(openBefore)}
                  </text>
                )}
                {openAfter > 0 && (
                  <text
                    x={width - stub - 8}
                    y={Math.min(height - 3, label(openRight, openAfter))}
                    textAnchor="end"
                    className="af-text"
                  >
                    {n(openAfter)}
                  </text>
                )}
              </g>
            )}
          </svg>
        )
      }}
    </ChartSpace>
  )
}

function Balance({
  before,
  after,
  rows,
  part,
  choose,
}: Flow & { part: Part; choose: (part: Part) => void }) {
  const { t, locale } = usePage()
  const note = (id: Part) => {
    if (id === 'open') return t('fdOpenNote')
    const top = rows.toSorted((a, b) => countOf(b, id) - countOf(a, id))[0]
    return top && countOf(top, id) ? t('fdMostly', { rule: t(top.rule) }) : t('fdNoneOfThem')
  }
  return (
    <div className="af-balance">
      <div className="af-parts" role="group" aria-label={t('fdShow')}>
        {parts.map((id) => (
          <RowButton key={id} aria-pressed={part === id} onClick={() => choose(id)}>
            <i className={'af-swatch ' + id} aria-hidden="true" />
            <span>
              <strong>{t(partLabels[id])}</strong>
              <small title={note(id)}>{note(id)}</small>
            </span>
            <b className={partTone[id]}>
              {sumOf(rows, (row) => countOf(row, id)).toLocaleString(locale)}
            </b>
          </RowButton>
        ))}
      </div>
      <div className="af-stream">
        <Stream before={before} after={after} rows={rows} part={part} choose={choose} />
      </div>
    </div>
  )
}

function RuleTable({ data, rows, part }: { data: Compared; rows: Row[]; part: Part }) {
  const { t, locale, site, openSite } = usePage()
  const update = useAuditSearch()
  const n = (value: number | null) => value?.toLocaleString(locale) ?? '–'
  const top = Math.max(1, ...rows.map((row) => Math.max(countOf(row, 'new'), countOf(row, 'fixed'))))
  // Large values are squeezed, so small ones stay visible.
  const size = (value: number) => (value ? Math.max(3, 100 * Math.sqrt(value / top)) : 0)
  const strong = (id: Part) => (id === part ? 'on' : '')
  const open = (row: Row) => {
    if (!row.counts) return
    const first =
      part !== 'open' && row.counts[part] ? part : ChangeState.options.find((id) => row.counts![id])
    update({
      entry: data.before.auditId,
      report: data.after.auditId,
      rule: row.rule,
      filter: first ?? 'new',
    })
  }
  const why = (row: Row) =>
    !openOf(row)
      ? undefined
      : row.failed || row.sampledOut
        ? t('axSampleChange', { failed: row.failed, sampledOut: row.sampledOut })
        : t('fdOpenWhy')
  const sorted = rows.toSorted(
    (a, b) => countOf(b, part) - countOf(a, part) || (b.after ?? 0) - (a.after ?? 0),
  )
  const columns: Column<Row>[] = [
    {
      id: 'rule',
      title: t('auIssue'),
      mobile: true,
      display: (row) =>
        row.counts ? (
          <Button variant="link" className="af-rule" onClick={() => open(row)}>
            {t(row.rule)}
          </Button>
        ) : (
          t(row.rule)
        ),
    },
    {
      id: 'before',
      title: runName(data.before, t, locale),
      numeric: true,
      display: (row) => <span className="sub">{n(row.before)}</span>,
    },
    {
      id: 'scale',
      title: t('fdFixedAndNew'),
      mobile: true,
      header: (
        <span className="af-scale-head">
          <span>{t('fdFixed')}</span>
          <span>{t('fdNew')}</span>
        </span>
      ),
      display: (row) =>
        row.counts ? (
          <span className="af-scale" title={t('fdScaleHint', row.counts)}>
            <span className={strong('fixed')}>
              <b className="teal">{n(row.counts.fixed)}</b>
              <Share value={size(row.counts.fixed)} className="bar teal" />
            </span>
            <span className={strong('new')}>
              <Share value={size(row.counts.new)} className="bar red" />
              <b className="red">{n(row.counts.new)}</b>
            </span>
          </span>
        ) : (
          <span className="af-fresh" title={t(data.pages ? 'fdWhyRules' : 'asCompareCounts')}>
            {t(data.pages && !row.before ? 'fdNewRule' : 'axNotComparable')}
          </span>
        ),
    },
    {
      id: 'same',
      title: t('fdSame'),
      numeric: true,
      display: (row) => (
        <span className={'af-aside ' + strong('unchanged')}>{n(row.counts?.unchanged ?? null)}</span>
      ),
    },
    {
      id: 'open',
      title: t('fdUnchecked'),
      numeric: true,
      display: (row) => (
        <span className={'af-aside ' + strong('open')} title={why(row)}>
          {n(openOf(row))}
        </span>
      ),
    },
    {
      id: 'after',
      title: runName(data.after, t, locale),
      numeric: true,
      mobile: true,
      display: (row) => <strong>{n(row.after)}</strong>,
    },
  ]
  return (
    <Panel
      className="af-board af-rules"
      title={t(`fdRules_${part}`)}
      tools={
        <Button
          icon="link"
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'history',
              entry: data.before.auditId,
              report: data.after.auditId,
              auditLens: 'links',
            })
          }
        >
          {t('auLinkChanges')}
        </Button>
      }
    >
      <DataTable
        caption={t('fdRulesTable')}
        rows={sorted}
        identify={(row) => row.rule}
        empty={<State kind="success" title={t('fdNoRules')} />}
        columns={columns}
        pick={open}
      />
    </Panel>
  )
}

type Figure = {
  key: Label
  before: number | null
  after: number | null
  positive: boolean
  // Null when both runs measured alike, otherwise the reason against a comparison.
  reason: string | null
  hint?: string
}
function useFigures(data: Compared): Figure[] {
  const { t, locale } = usePage()
  // Values of a page only need the same pages and the same checks in both runs. Counts of
  // findings also need every finding checked on both sides.
  const alike = samePages(data) && healthBreak(data.before, data.after) === undefined
  const complete = completeComparison(data)
  const shared = sharedBasis(data)
  const n = (count: number | null) => count?.toLocaleString(locale) ?? '–'
  type Common = NonNullable<Compared['common']>['before']
  const common: Partial<Record<Label, (side: Common) => number | null>> = {
    asHealth: (side) => side.health,
    asFindings: (side) => side.findings,
    errors: (side) => side.levels.error,
    warnings: (side) => side.levels.warning,
    auHints: (side) => side.levels.notice,
    auWithFindings: (side) => side.affected,
  }
  return metrics.map(({ key, value, positive = false }) => {
    const field = common[key]
    if (shared && field)
      return {
        key: key === 'asFindings' ? 'fdSharedFindings' : key,
        positive,
        before: field(shared.before),
        after: field(shared.after),
        reason: null,
        hint: t('fdSharedHint', {
          before: n(value(data.before, data.before.stats)),
          first: runName(data.before, t, locale),
          after: n(value(data.after, data.after.stats)),
          second: runName(data.after, t, locale),
        }),
      }
    return {
      key,
      positive,
      before: value(data.before, data.before.stats),
      after: value(data.after, data.after.stats),
      reason: (field ? complete : alike) || key === 'asCrawled' ? null : t(whyApart(data)),
    }
  })
}

// Values that belong to no single rule.
function Figures({ data }: { data: Compared }) {
  const { t, locale } = usePage()
  const n = (value: number | null) => value?.toLocaleString(locale) ?? '–'
  const difference = ({ before, after, positive, reason, hint }: Figure) => {
    if (reason)
      return (
        <span className="sub" title={reason}>
          –
        </span>
      )
    if (before === null || after === null) return <span title={t('fdNotMeasured')}>–</span>
    const value = after - before
    if (!value)
      return (
        <span className="sub" title={hint}>
          0
        </span>
      )
    return (
      <b className={value > 0 === positive ? 'teal' : 'red'} title={hint}>
        {value.toLocaleString(locale, { signDisplay: 'always' })}
      </b>
    )
  }
  return (
    <Panel className="af-board af-figures" title={t('fdFigures')}>
      <DataTable
        caption={t('fdFigures')}
        rows={useFigures(data)}
        identify={(row) => row.key}
        empty={null}
        columns={[
          {
            id: 'key',
            title: t('asMetric'),
            mobile: true,
            display: (row) => <span title={row.hint}>{t(row.key)}</span>,
          },
          {
            id: 'before',
            title: runName(data.before, t, locale),
            numeric: true,
            mobile: true,
            display: (row) => (
              <span className="sub" title={row.hint}>
                {n(row.before)}
              </span>
            ),
          },
          {
            id: 'after',
            title: runName(data.after, t, locale),
            numeric: true,
            mobile: true,
            display: (row) => <span title={row.hint}>{n(row.after)}</span>,
          },
          {
            id: 'difference',
            title: t('asDifference'),
            numeric: true,
            mobile: true,
            display: difference,
          },
        ]}
      />
    </Panel>
  )
}

function Comparison({ data }: { data: Compared }) {
  const { t } = usePage()
  const rows = compareRules(data)
  const [chosen, choose] = useState<Part>()
  const part = chosen ?? parts.find((id) => rows.some((row) => countOf(row, id))) ?? 'new'
  return (
    <>
      <Board>
        {data.pages ? (
          <Balance before={data.before} after={data.after} rows={rows} part={part} choose={choose} />
        ) : (
          <div className="af-none">
            <State icon="history" title={t('fdOnlyCounts')} description={t('asCompareCounts')} />
          </div>
        )}
      </Board>
      <RuleTable data={data} rows={rows} part={part} />
      <Figures data={data} />
    </>
  )
}

const changes = {
  new: ['fdFine', 'fdAffected', 'red'],
  fixed: ['fdAffected', 'fdFixed', 'teal'],
  unchanged: ['fdAffected', 'fdAffected', 'amber'],
} as const

// All pages of one rule in both runs, with the next step beside them.
function RulePages({ data, row }: { data: Compared; row: Row }) {
  const { t, locale, search, site, openSite } = usePage()
  const update = useAuditSearch()
  const rule = row.rule
  const counts = row.counts!
  const state = ChangeState.catch('new').parse(search.filter)
  const page = search.page ?? 1
  const listing = useAuditStats({
    part: 'changes',
    before: data.before.auditId,
    after: data.after.auditId,
    rule,
    state,
    page: String(page),
  })
  const [was, now, tone] = changes[state]
  const open = (urlId: string) =>
    openSite(site, '/audit', { ansicht: 'urls', report: data.after.auditId, url: urlId })
  const top = Math.max(1, counts.new, counts.fixed, counts.unchanged, openOf(row))
  const step = firstSentence(t(advice(rule)))
  return (
    <>
      <DetailHeading
        parent={{
          name: t('fdComparison'),
          to: { ansicht: 'vergleich', entry: data.before.auditId, report: data.after.auditId },
        }}
        title={t(rule)}
        main={
          counts.new + counts.unchanged > 0 && (
            <TaskButton
              report={data.after.auditId}
              draft={{
                subject: ruleSubject(rule),
                goal: t(rule),
                rationale: t(advice(rule)),
                measuredAt: data.after.checkedAt,
                pages: state === 'fixed' ? [] : (listing.data?.rows ?? []),
              }}
            />
          )
        }
      />
      <div className="af-page">
        <Panel
          className="af-board"
          title={t('fdPagesHead')}
          tools={
            <Segments
              label={t('fdShow')}
              value={state}
              options={ChangeState.options.map((value) => ({
                value,
                label: t(partLabels[value]) + ' · ' + counts[value].toLocaleString(locale),
              }))}
              change={(filter) => update({ rule, filter })}
            />
          }
        >
          {listing.data ? (
            <>
              <div className="af-table">
                <DataTable
                  caption={t(partLabels[state])}
                  rows={listing.data.rows}
                  identify={(entry) => entry.urlId}
                  empty={<State title={t('asNoPages')} />}
                  pick={(entry) => open(entry.urlId)}
                  columns={[
                    {
                      id: 'path',
                      title: t('fdPage'),
                      mobile: true,
                      display: (entry) => (
                        <Button
                          variant="link"
                          className="af-path"
                          title={pageAddress(entry)}
                          onClick={() => open(entry.urlId)}
                        >
                          <bdi>{pageAddress(entry)}</bdi>
                        </Button>
                      ),
                    },
                    {
                      id: 'was',
                      title: runName(data.before, t, locale),
                      mobile: true,
                      display: () => <span className="sub">{t(was)}</span>,
                    },
                    {
                      id: 'now',
                      title: runName(data.after, t, locale),
                      mobile: true,
                      display: () => <b className={tone}>{t(now)}</b>,
                    },
                  ]}
                />
              </div>
              {listing.data.total > ruleChangeLimit && (
                <Pager
                  page={page}
                  pageSize={ruleChangeLimit}
                  total={listing.data.total}
                  sizes={[]}
                  change={(next) => update({ rule, filter: state, page: next.page })}
                  text={pagerText(t, locale)}
                />
              )}
            </>
          ) : (
            <div className="af-none tall">{listing.status}</div>
          )}
        </Panel>
        <NextStep
          text={{
            step,
            steps: [...(counts.new ? [t('fdStartNew')] : []), t(advice(rule)), t('fdCheckAgain')],
            done: t('fdFixedMeans'),
          }}
          proof={{
            title: t('fdBothRuns'),
            chart: (
              <ul className="af-bars">
                {parts.map((id) => (
                  <li key={id}>
                    <span>{t(partLabels[id])}</span>
                    <span className="track">
                      <Share value={(100 * countOf(row, id)) / top} className={'af-swatch ' + id} />
                    </span>
                    <b>{countOf(row, id).toLocaleString(locale)}</b>
                  </li>
                ))}
              </ul>
            ),
          }}
        >
          {openOf(row) > 0 && (
            <p>
              <Icon name="help" />
              {row.failed || row.sampledOut
                ? t('axSampleChange', { failed: row.failed, sampledOut: row.sampledOut })
                : t('fdOpenWhy')}
            </p>
          )}
        </NextStep>
      </div>
    </>
  )
}

function useSelectedRun(value: string | undefined, runs: RunPoint[]) {
  const id = AuditId.safeParse(value).data
  const known = runs.find((r) => r.auditId === id)
  const query = useAuditStats({ part: 'run', auditId: id as AuditId }, !!id && !known)
  if (value === undefined || known) return { run: known }
  if (!id) return { status: <LoadProblem error={new RequestError('not_found')} /> }
  if (query.data && query.data.run.auditId !== id)
    return { status: <LoadProblem error={new RequestError('not_found')} /> }
  return { run: query.data?.run, status: query.status }
}

// The two chosen runs, the older one first. Without a choice the last two.
function usePair() {
  const { search } = usePage()
  const series = useAuditStats({ part: 'series' })
  const recent = series.data?.runs ?? []
  const left = useSelectedRun(search.entry, recent)
  const right = useSelectedRun(search.report, recent)
  if (!series.data) return { status: series.status }
  if (search.entry && !left.run) return { status: left.status }
  if (search.report && !right.run) return { status: right.status }
  const runs = [...recent]
  for (const run of [left.run, right.run])
    if (run && !runs.some((r) => r.auditId === run.auditId)) runs.push(run)
  if (runs.length < 2) return { runs }
  const after = right.run ?? runs.find((r) => r.auditId !== left.run?.auditId)!
  const before = left.run ?? runs.find((r) => r.auditId !== after.auditId)!
  const [older, newer] = [before, after].sort((a, b) => a.checkedAt - b.checkedAt) as [
    RunPoint,
    RunPoint,
  ]
  return { runs, pair: { older, newer } }
}

// The first panel names both runs and keeps them in place while the figures load.
function Board({ children }: { children: ReactNode }) {
  const { t } = usePage()
  return (
    <Panel className="af-board af-changes" title={t('fdChanged')} tools={<CompareRuns />}>
      {children}
    </Panel>
  )
}

function CompareRuns() {
  const { t, locale, site, openSite } = usePage()
  const { runs, pair } = usePair()
  const panel = useRef<HTMLElement>(null)
  const narrow = useNarrow(panel, 560)
  const day = (run: RunPoint) => displayDate(run.checkedAt, locale)
  const longName = (run: RunPoint) =>
    [
      run.number ? t('fdRun', { number: run.number }) : '',
      // Two runs of one day also need the time.
      runs!.some((other) => other !== run && day(other) === day(run))
        ? auditTime(run.checkedAt, locale)
        : day(run),
    ]
      .filter(Boolean)
      .join(', ')
  const options = (runs ?? []).map((run) => ({
    value: run.auditId,
    label: narrow ? runShort(run, t, locale) : longName(run),
  }))
  if (runs && !pair) return null
  const choose = (entry: string, report: string) =>
    openSite(site, '/audit', { ansicht: 'vergleich', entry, report })
  const side = (
    label: Label,
    value: string | undefined,
    other: string | undefined,
    change: (id: string) => void,
  ) => (
    <Select
      label={t(label)}
      value={value ?? ''}
      disabled={!pair}
      options={pair ? options.filter((option) => option.value !== other) : [{ value: '', label: '–' }]}
      change={change}
    />
  )
  return (
    <span
      className="af-runs"
      ref={(node) => {
        panel.current = node?.closest<HTMLElement>('.panel') ?? null
      }}
    >
      {side('fdOlder', pair?.older.auditId, pair?.newer.auditId, (id) =>
        choose(id, pair!.newer.auditId),
      )}
      <Icon name="right" />
      {side('fdNewer', pair?.newer.auditId, pair?.older.auditId, (id) =>
        choose(pair!.older.auditId, id),
      )}
    </span>
  )
}

export function AuditCompare() {
  const { pair, runs, status } = usePair()
  const { t } = usePage()
  if (pair)
    return (
      <ComparedRuns
        key={pair.older.auditId + pair.newer.auditId}
        before={pair.older.auditId}
        after={pair.newer.auditId}
      />
    )
  return (
    <Board>
      <div className="af-none tall">
        {runs ? (
          <State icon="history" title={t('asCompareNeedsTwo')} description={t('fdNeedsTwo')} />
        ) : (
          status
        )}
      </div>
    </Board>
  )
}

function ComparedRuns({ before, after }: { before: AuditId; after: AuditId }) {
  const { search } = usePage()
  const query = useAuditStats({ part: 'compare', before, after })
  const rule = search.entry && search.report ? Rule.safeParse(search.rule).data : undefined
  if (!query.data) {
    const waiting = <div className="af-none tall">{query.status}</div>
    return rule ? <Panel className="af-board">{waiting}</Panel> : <Board>{waiting}</Board>
  }
  const data = query.data
  if (!rule) return <Comparison data={data} />
  const row = compareRules(data).find((entry) => entry.rule === rule)
  return row?.counts ? (
    <RulePages key={rule} data={data} row={row} />
  ) : (
    <NoRulePages data={data} rule={rule} />
  )
}

function NoRulePages({ data, rule }: { data: Compared; rule: Rule }) {
  const { t } = usePage()
  return (
    <>
      <DetailHeading
        parent={{
          name: t('fdComparison'),
          to: { ansicht: 'vergleich', entry: data.before.auditId, report: data.after.auditId },
        }}
        title={t(rule)}
      />
      <Panel className="af-board">
        <div className="af-none tall">
          <State
            icon="history"
            title={t('axNotComparable')}
            description={t(data.pages ? 'fdOpenWhy' : 'asCompareCounts')}
          />
        </div>
      </Panel>
    </>
  )
}
