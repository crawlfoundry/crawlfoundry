import type { ReactNode } from 'react'
import { Button, Check, Icon, Meter, Select, Table, ToneStack } from '@crawlfoundry/ui'
import {
  Intent as IntentSchema,
  type KeywordStatus,
  type Filter,
  type KeywordRow,
  type KeywordTag,
  type Library,
  type LibraryColumn,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import {
  currency,
  estimateClicks,
  monthChange,
  rankChange,
  originLabel,
} from './keyword-library-data.ts'
import { StageBar } from './keyword-library-rail.tsx'
import { useStages } from './keyword-library-stages.ts'
import type { Translate } from './messages.ts'

// The keyword table of the database: dense rows with demand, trend, difficulty
// and position, a sum row with the coverage of the selection, inline status and
// server sorting. Empty figures show a dash, never a zero.
type Key = Parameters<Translate>[0]
export const columnTitle: Record<LibraryColumn, Key> = {
  intent: 'klIntent',
  volume: 'klVolume',
  change: 'klMoM',
  trend: 'klTwelveMonths',
  difficulty: 'kwDifficulty',
  cpc: 'klCpc',
  competition: 'klCompetition',
  potential: 'klPotential',
  position: 'kwPosition',
  movement: 'klMovement',
  ranks: 'klRanking',
  url: 'klURL',
  status: 'klStage',
  tags: 'klTags',
  lists: 'klLists',
  topic: 'klTopic',
  priority: 'klPriority',
  targetPage: 'klTargetPage',
  source: 'krOrigin',
  quality: 'klQuality',
  measured: 'klMeasuredAt',
  market: 'klMarket',
  tracked: 'klTracked',
  created: 'klCreated',
  updated: 'klUpdated',
}
const sortOf: Partial<Record<LibraryColumn, Filter['order']>> = {
  intent: 'intent',
  volume: 'volume',
  change: 'momentum',
  difficulty: 'difficulty',
  cpc: 'cpc',
  competition: 'competition',
  potential: 'volume',
  position: 'position',
  status: 'status',
  topic: 'topic',
  priority: 'priority',
  created: 'created',
  updated: 'changed',
}
const numeric = new Set<LibraryColumn>([
  'volume',
  'change',
  'difficulty',
  'cpc',
  'competition',
  'potential',
  'position',
])
export const intentKey = {
  informational: 'klInfo',
  navigational: 'klBrand',
  commercial: 'kwIntentCommercial',
  transactional: 'kwIntentTransactional',
} as const satisfies Record<IntentSchema, Key>
const intentTone = {
  informational: 'blue',
  navigational: 'slate',
  commercial: 'purple',
  transactional: 'teal',
} as const

const dash = <span className="kt-nil">–</span>
export function Delta({ value }: { value: number | null }) {
  if (value === null) return dash
  const tone = value > 0 ? 'up' : value < 0 ? 'down' : 'flat'
  return (
    <span className={'kt-delta ' + tone}>
      {value > 0 ? '▲' : value < 0 ? '▼' : '·'}
      {Math.abs(value)} %
    </span>
  )
}
export function DifficultyBar({ value }: { value: number | null | undefined }) {
  if (value == null) return dash
  const tone = value >= 50 ? 'hard' : value >= 25 ? 'mid' : 'easy'
  return (
    <span className={'kt-kd ' + tone}>
      <Meter value={value} />
      <b>{value}</b>
    </span>
  )
}
// Twelve months of demand as a line with area, colored by its direction.
// A small course. With names per point every point shows its value on hover.
export function Spark({
  values,
  label,
  names,
}: {
  values: number[]
  label: string
  names?: string[] | undefined
}) {
  if (values.length < 2) return dash
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pts = values.map(
    (v, i) =>
      [(56 * i) / (values.length - 1), max === min ? 9 : 16 - (14 * (v - min)) / (max - min)] as const,
  )
  const line = pts.map(([x, y]) => x.toFixed(1) + ',' + y.toFixed(1)).join(' ')
  const first = values[0] ?? 0
  const last = values.at(-1) ?? 0
  const tone = last > first * 1.05 ? 'up' : last < first * 0.95 ? 'down' : 'flat'
  return (
    <svg className={'kt-spark ' + tone} viewBox="-1 -1 58 19" role="img" aria-label={label}>
      <title>{label}</title>
      <polygon points={'0,17 ' + line + ' 56,17'} />
      <polyline points={line} />
      {names &&
        pts.map(([x, y], i) => (
          <g key={i} className="kt-spark-point">
            <rect x={x - 28 / values.length} y={-1} width={56 / values.length} height={19} />
            <circle cx={x} cy={y} r={2.2} />
            <title>{names[i]}</title>
          </g>
        ))}
    </svg>
  )
}

export function KeywordTable({
  rows,
  columns,
  library,
  tags,
  order,
  desc,
  checked,
  tick,
  lit,
  everything,
  chooseEverything,
  sort,
  open,
  setStage,
  busy,
  editable,
  empty,
}: {
  rows: KeywordRow[]
  columns: LibraryColumn[]
  library: Library | undefined
  tags: KeywordTag[]
  order: Filter['order']
  desc: boolean
  checked: (row: KeywordRow) => boolean
  tick: (rows: KeywordRow[], on: boolean) => void
  // Rows behind the hovered point of the matrix.
  lit?: ((row: KeywordRow) => boolean) | undefined | false
  everything: boolean
  chooseEverything: (on: boolean) => void
  sort: (order: Filter['order'], desc: boolean) => void
  open: (row: KeywordRow) => void
  setStage: (row: KeywordRow, status: KeywordStatus) => void
  busy: boolean
  editable: boolean
  empty: ReactNode
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const color = new Map(tags.map((g) => [g.name, g.color]))
  const stages = useStages()
  const all = rows.length > 0 && rows.every(checked)
  const month = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { timeZone: 'UTC' })
  function cell(row: KeywordRow, column: LibraryColumn): ReactNode {
    const m = row.metrics?.value
    switch (column) {
      case 'intent':
        return m?.intent ? (
          <span className={'kt-intent look-' + intentTone[m.intent]}>
            <i />
            {t(intentKey[m.intent])}
          </span>
        ) : (
          dash
        )
      case 'volume':
        return m?.volume == null ? dash : n(m.volume)
      case 'change':
        return <Delta value={m ? monthChange(m.trend) : null} />
      case 'trend': {
        const points = (m?.trend ?? []).slice(-12)
        const first = points[0]
        const last = points.at(-1)
        const volumes = points.map((p) => p.volume)
        return (
          <Spark
            values={volumes}
            names={points.map((p) => month(p.month) + ' · ' + n(p.volume))}
            label={
              first && last
                ? t('klTrendLabel', {
                    from: month(first.month),
                    to: month(last.month),
                    volume: n(last.volume),
                    min: n(Math.min(...volumes)),
                    max: n(Math.max(...volumes)),
                  })
                : ''
            }
          />
        )
      }
      case 'difficulty':
        return <DifficultyBar value={m?.difficulty} />
      case 'cpc':
        return m?.cpc ? currency(m.cpc, locale) : dash
      case 'competition':
        return m?.competition == null ? dash : n(m.competition)
      case 'potential': {
        const clicks = estimateClicks(m?.volume, 1)
        return clicks === null ? dash : n(clicks)
      }
      case 'position': {
        const organic = row.position?.organic ?? null
        const change = rankChange(row)
        if (organic === null) return dash
        return (
          <span className="kt-pos">
            <b>{organic}</b>
            {change === 'new' ? (
              <span className="kt-move up">{t('klNew')}</span>
            ) : change ? (
              <span className={'kt-move ' + (change > 0 ? 'up' : 'down')}>
                {change > 0 ? '▲' : '▼'}
                {Math.abs(change)}
              </span>
            ) : null}
          </span>
        )
      }
      case 'movement': {
        const change = rankChange(row)
        return change === null ? dash : change === 'new' ? t('klNew') : <Delta value={change} />
      }
      case 'ranks':
        return dash
      case 'url':
        return row.position?.url ? (
          <span className="kt-url" title={row.position.url}>
            {new URL(row.position.url).pathname}
          </span>
        ) : (
          dash
        )
      case 'status': {
        const stage = row.status ?? 'backlog'
        return editable ? (
          <span className={'kt-stage look-' + stages.tone(stage)}>
            <i />
            <Select
              label={t('klStageOf', { phrase: row.phrase })}
              value={stage}
              disabled={busy}
              options={stages.options}
              change={(next) => setStage(row, next)}
            />
          </span>
        ) : (
          <span className={'kt-stage look-' + stages.tone(stage)}>
            <i />
            {stages.label(stage)}
          </span>
        )
      }
      case 'tags': {
        const list = row.tags ?? []
        if (!list.length) return dash
        return (
          <span className="kt-tags">
            {list.slice(0, 1).map((tag) => (
              <span key={tag} className={'kt-tag look-' + (color.get(tag) ?? 'slate')}>
                {tag}
              </span>
            ))}
            {list.length > 1 && (
              <span className="kt-tag more" title={list.slice(1).join(', ')}>
                +{list.length - 1}
              </span>
            )}
          </span>
        )
      }
      case 'lists':
        return row.lists.length ? (
          <span className="kt-text" title={row.lists.join(', ')}>
            {row.lists.join(', ')}
          </span>
        ) : (
          dash
        )
      case 'topic':
        return row.topic ? <span className="kt-text">{row.topic}</span> : dash
      case 'priority':
        return row.priority
          ? t(
              row.priority === 'high'
                ? 'klPriorityHigh'
                : row.priority === 'medium'
                  ? 'klPriorityMedium'
                  : 'klPriorityLow',
            )
          : dash
      case 'targetPage':
        return row.targetPage ? (
          <span className="kt-url" title={row.targetPage}>
            {new URL(row.targetPage).pathname}
          </span>
        ) : (
          dash
        )
      case 'source':
        return t(originLabel(row.source))
      case 'quality': {
        if (!row.metrics) return <span className="kt-quality missing">{t('klQualityMissing')}</span>
        const stale = Date.now() - row.metrics.observedAt > 180 * 86400000
        return (
          <span className={'kt-quality ' + (stale ? 'stale' : 'fresh')}>
            {t(stale ? 'klQualityStale' : 'klQualityFresh')}
          </span>
        )
      }
      case 'measured':
        return row.metrics ? date(row.metrics.observedAt) : dash
      case 'market':
        return row.market + ' · ' + row.language.toUpperCase()
      case 'tracked':
        return row.tracked ? <Icon name="done" /> : dash
      case 'created':
        return date(row.createdAt)
      case 'updated':
        return date(row.updatedAt)
    }
  }
  // Sum row: totals of the selection, with the coverage instead of misleading sums.
  function sum(column: LibraryColumn): ReactNode {
    const lib = library
    if (!lib) return null
    const s = lib.summary
    switch (column) {
      case 'intent': {
        const intents = lib.intents
        if (!intents) return null
        const counted = IntentSchema.options.reduce((a, i) => a + (intents[i] ?? 0), 0)
        if (!counted) return dash
        return (
          <ToneStack
            className="kt-mix"
            label={t('klIntent')}
            parts={IntentSchema.options.map((i) => ({
              key: i,
              tone: 'look-' + intentTone[i],
              value: intents[i] ?? 0,
              title: t(intentKey[i]) + ': ' + n(intents[i] ?? 0),
            }))}
          />
        )
      }
      case 'volume':
        return s?.volume == null ? (
          dash
        ) : (
          <span title={t('klCoverage', { count: n(s.volumeCount), total: n(lib.total) })}>
            {n(s.volume)}
          </span>
        )
      case 'change': {
        const d = lib.demand ?? []
        const last = d.at(-1)
        const prior = d.at(-2)
        return (
          <Delta
            value={
              last && prior && prior.volume
                ? Math.round(((last.volume - prior.volume) * 100) / prior.volume)
                : null
            }
          />
        )
      }
      case 'trend': {
        const d = lib.demand ?? []
        return (
          <Spark
            values={d.map((p) => p.volume)}
            names={d.map((p) => month(p.month) + ' · ' + n(p.volume))}
            label={t('klDemand')}
          />
        )
      }
      case 'difficulty':
        return s?.difficulty == null ? dash : '⌀ ' + n(Math.round(s.difficulty))
      case 'position':
        return (
          <span title={t('klTopTen')}>
            <b>{n(lib.topTen)}</b> <span className="sub">≤ 10</span>
          </span>
        )
      case 'status':
        return <StageBar stages={lib.stages} label={t('klStage')} />
      case 'competition':
      case 'cpc':
      case 'created':
      case 'lists':
      case 'market':
      case 'measured':
      case 'movement':
      case 'potential':
      case 'priority':
      case 'quality':
      case 'ranks':
      case 'source':
      case 'tags':
      case 'targetPage':
      case 'topic':
      case 'tracked':
      case 'updated':
      case 'url':
        return null
    }
  }
  const head = (column: LibraryColumn) => {
    const criterion = sortOf[column]
    const title = t(columnTitle[column])
    if (!criterion) return title
    const active = criterion === order && (column !== 'potential' || order !== 'volume')
    return (
      <Button
        variant="ghost"
        className={'kt-sort' + (active ? ' active' : '')}
        aria-label={t('klSortBy', { column: title })}
        onClick={() =>
          sort(criterion, active ? !desc : column !== 'position' && column !== 'difficulty')
        }
      >
        {title}
        <Icon name={active ? (desc ? 'down' : 'up') : 'sort'} />
      </Button>
    )
  }
  return (
    <div className="kt">
      <Table caption={t('keywordLibrary')}>
        <thead>
          <tr>
            <th className="kt-check">
              {editable && (
                <Check
                  hiddenLabel
                  label={t('klSelectPage')}
                  checked={all}
                  change={() => tick(rows, !all)}
                />
              )}
            </th>
            <th
              className="kt-phrase"
              aria-sort={order === 'phrase' ? (desc ? 'descending' : 'ascending') : undefined}
            >
              <Button
                variant="ghost"
                className={'kt-sort' + (order === 'phrase' ? ' active' : '')}
                aria-label={t('klSortBy', { column: t('keyword') })}
                onClick={() => sort('phrase', order === 'phrase' ? !desc : false)}
              >
                {t('keyword')}
                <Icon name={order === 'phrase' ? (desc ? 'down' : 'up') : 'sort'} />
              </Button>
            </th>
            {columns.map((c) => (
              <th key={c} className={'kt-col-' + c + (numeric.has(c) ? ' num' : '')}>
                {head(c)}
              </th>
            ))}
          </tr>
          {library && rows.length > 0 && (
            <tr className="kt-sum">
              <th className="kt-check">
                {editable && library.total > rows.length && (
                  <Check
                    hiddenLabel
                    label={t('klSelectEverything', { count: n(library.total) })}
                    checked={everything}
                    change={() => chooseEverything(!everything)}
                  />
                )}
              </th>
              <th className="kt-phrase" scope="row">
                {t('klAllCount', { count: n(library.total) })}
              </th>
              {columns.map((c) => (
                <td key={c} className={'kt-col-' + c + (numeric.has(c) ? ' num' : '')}>
                  {sum(c)}
                </td>
              ))}
            </tr>
          )}
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={
                [checked(row) && 'chosen', lit && lit(row) && 'lit'].filter(Boolean).join(' ') ||
                undefined
              }
            >
              <td className="kt-check">
                {editable && (
                  <Check
                    hiddenLabel
                    label={t('klSelectRow', {
                      phrase: row.phrase,
                      market: row.market,
                      device: row.device,
                    })}
                    checked={checked(row)}
                    change={() => tick([row], !checked(row))}
                  />
                )}
              </td>
              <th className="kt-phrase" scope="row">
                <Button
                  variant="ghost"
                  onClick={() => open(row)}
                  title={t('klOpenDetail', { phrase: row.phrase })}
                >
                  {row.phrase}
                </Button>
              </th>
              {columns.map((c) => (
                <td key={c} className={'kt-col-' + c + (numeric.has(c) ? ' num' : '')}>
                  {cell(row, c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
      {rows.length === 0 && empty}
    </div>
  )
}
