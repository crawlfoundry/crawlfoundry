import { Fragment, type ReactNode } from 'react'
import { Button, Check, Icon, Meter, Select, SourcedValue, Table, ToneStack } from '@crawlfoundry/ui'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import {
  Intent as IntentSchema,
  type KeywordStatus,
  type Filter,
  type KeywordRow,
  type KeywordTag,
  type KeywordTotals,
  type Library,
  type LibraryColumn,
} from '@crawlfoundry/contracts/keywords'
import { AiRequests } from './ai-requests.tsx'
import { usePage } from './context.ts'
import {
  currency,
  estimateClicks,
  intentKey,
  monthChange,
  nationalAtPlace,
  rankChange,
  originLabel,
  readingLabel,
} from './keyword-library-data.ts'
import { intentTone } from './keyword-library-filters.tsx'
import { DoubtNote } from './rank-doubt.tsx'
import { StageBar } from './keyword-library-rail.tsx'
import { useStages } from './keyword-library-stages.ts'
import { otherScale } from './supplier-reading.ts'
import { SourcedFigure, SuppliersProvider, useSourceTips } from './supplier-value.tsx'
import { useCompared } from './supplied-figures.ts'
import { LocalSource, LocalValue, shortTown, type ShownTown } from './local-volume-cells.tsx'
import { MonthSpark } from './month-spark.tsx'
import type { Translate } from './messages.ts'

export { intentKey } from './keyword-library-data.ts'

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
  aiRequests: 'kfAiRequests',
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
  'aiRequests',
  'position',
])
// With a town these columns carry its values, the others in national stay as they are.
const inTown = new Set<LibraryColumn>(['change', 'trend', 'cpc'])
const national = new Set<LibraryColumn>(['volume', 'difficulty', 'intent'])
type Shown = LibraryColumn | 'local'
// The town stands right before the national volume, or first without it.
function withTown(columns: LibraryColumn[]): Shown[] {
  const at = Math.max(0, columns.indexOf('volume'))
  return [...columns.slice(0, at), 'local', ...columns.slice(at)]
}
const classOf = (c: Shown) => 'kt-col-' + c + (c === 'local' || numeric.has(c) ? ' num' : '')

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
// other: measured on another scale, so the colours of the leading one would mislead.
export function DifficultyBar({
  value,
  other = false,
}: {
  value: number | null | undefined
  other?: boolean
}) {
  if (value == null) return dash
  const tone = other ? 'other' : value >= 50 ? 'hard' : value >= 25 ? 'mid' : 'easy'
  return (
    <span className={'kt-kd ' + tone}>
      <Meter value={value} />
      <b>{value}</b>
    </span>
  )
}
const unloaded = ({ open = 0, refused = 0 }: KeywordTotals['states']) => open + refused

export function KeywordTable({
  rows,
  columns,
  library,
  town,
  tags,
  order,
  desc,
  picked,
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
  town: ShownTown | undefined
  tags: KeywordTag[]
  order: Filter['order']
  desc: boolean
  // The one supplier whose figures are shown.
  picked?: Filter['supplier']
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
  const { t, locale, site } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const color = new Map(tags.map((g) => [g.name, g.color]))
  const stages = useStages()
  const tips = useSourceTips()
  const { from } = useCompared()
  const all = rows.length > 0 && rows.every(checked)
  // Only while both suppliers measured keywords here.
  const suppliers = library?.suppliers && { leading: library.suppliers.leading, picked }
  const apart = order === 'difficulty' ? rows.findIndex((row) => otherScale(row.metrics, suppliers)) : -1
  // While another order loads the rows of the last one stay, without a line between the scales.
  const divided = rows
    .slice(Math.max(0, apart))
    .every((row) => row.metrics?.value.difficulty == null || otherScale(row.metrics, suppliers))
  const month = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { timeZone: 'UTC' })
  function pageUrl(url?: string | null) {
    return url ? (
      <span className="kt-url" title={url}>
        {new URL(url).pathname}
      </span>
    ) : (
      dash
    )
  }
  const numberCell = (value: number | null | undefined) => (value == null ? dash : n(value))
  const shown: Shown[] = town ? withTown(columns) : columns
  const trendOf = (row: KeywordRow) => (town ? row.local : row.metrics?.value)?.trend ?? []
  const cpcOf = (row: KeywordRow) => (town ? row.local : row.metrics?.value)?.cpc
  // Who measured the demand of a row, and when.
  const fromOf = (row: KeywordRow) =>
    town
      ? row.local?.observedAt
        ? from('dataforseo', row.local.observedAt)
        : undefined
      : row.metrics
        ? tips.from(row.metrics)
        : undefined
  const demand = (town ? library?.local?.demand : library?.demand) ?? []
  const compared = demand[0] && t('klCompared', { count: demand[0].counted })
  const cells: Record<Shown, (row: KeywordRow) => ReactNode> = {
    local: (row) => town && <LocalValue row={row} town={town} />,
    intent: (row) => {
      const m = row.metrics?.value
      return m?.intent ? (
        <SourcedValue
          tip={{ title: t('klIntent'), rows: [tips.line(row.metrics!, t(intentKey[m.intent]))] }}
        >
          <span className={'kt-intent look-' + intentTone[m.intent]}>
            <i />
            {t(intentKey[m.intent])}
          </span>
        </SourcedValue>
      ) : (
        dash
      )
    },
    volume: (row) => (
      <SourcedFigure row={row} field="volume">
        {numberCell(row.metrics?.value.volume)}
      </SourcedFigure>
    ),
    change: (row) => {
      const value = monthChange(trendOf(row))
      if (value === null) return dash
      const months = trendOf(row).slice(-2).reverse()
      return (
        <SourcedValue
          tip={{
            title: t('klMoM'),
            rows: months.map((p) => ({ name: month(p.month), value: n(p.volume) })),
            note: fromOf(row),
          }}
        >
          <Delta value={value} />
        </SourcedValue>
      )
    },
    trend: (row) => <MonthSpark trend={trendOf(row)} from={fromOf(row)} />,
    difficulty: (row) => (
      <SourcedFigure row={row} field="difficulty">
        <DifficultyBar
          value={row.metrics?.value.difficulty}
          other={otherScale(row.metrics, suppliers)}
        />
      </SourcedFigure>
    ),
    cpc: (row) => {
      const price = cpcOf(row) ? currency(cpcOf(row), locale, site.eurPerUsd) : dash
      return town ? (
        <LocalSource
          title={t('dvsPrice')}
          value={cpcOf(row) && currency(cpcOf(row), locale)}
          at={row.local?.observedAt}
        >
          {price}
        </LocalSource>
      ) : (
        <SourcedFigure row={row} field="cpc">
          {price}
        </SourcedFigure>
      )
    },
    competition: (row) => (
      <SourcedFigure row={row} field="competition">
        {numberCell(row.metrics?.value.competition)}
      </SourcedFigure>
    ),
    potential: (row) => {
      const clicks = estimateClicks(row.metrics?.value.volume, 1)
      return clicks === null ? (
        dash
      ) : (
        <SourcedFigure row={row} field="volume" derived>
          {n(clicks)}
        </SourcedFigure>
      )
    },
    aiRequests: (row) => <AiRequests row={row} />,
    position: (row) => {
      const organic = row.position?.organic ?? null
      const change = rankChange(row)
      if (organic === null) return dash
      return (
        <span className="kt-pos">
          <SourcedValue
            tip={{
              title: t('kwPosition'),
              rows: [
                {
                  name:
                    row.position?.source === 'provider'
                      ? supplierNames.dataforseo
                      : t(readingLabel(row.position?.source ?? 'manual')),
                  value: String(organic),
                  date: row.position ? date(row.position.observedAt) : undefined,
                },
              ],
            }}
          >
            <b>{organic}</b>
          </SourcedValue>
          {row.doubt && row.doubt.state !== 'shallow' ? (
            <DoubtNote doubt={row.doubt} />
          ) : change === 'new' ? (
            <span className="kt-move up">{t('klNew')}</span>
          ) : change ? (
            <span className={'kt-move ' + (change > 0 ? 'up' : 'down')}>
              {change > 0 ? '▲' : '▼'}
              {Math.abs(change)}
            </span>
          ) : null}
        </span>
      )
    },
    movement: (row) => {
      const change = rankChange(row)
      return change === null ? dash : change === 'new' ? t('klNew') : <Delta value={change} />
    },
    ranks: () => dash,
    url: (row) => pageUrl(row.position?.url),
    status: (row) => {
      const stage = row.status ?? 'backlog'
      return editable ? (
        <Select
          className={'kt-stage look-' + stages.tone(stage)}
          face={
            <>
              <i />
              {stages.label(stage)}
              <Icon name="expand" />
            </>
          }
          label={t('klStageOf', { phrase: row.phrase })}
          value={stage}
          disabled={busy}
          options={stages.options}
          change={(next) => setStage(row, next)}
        />
      ) : (
        <span className={'kt-stage look-' + stages.tone(stage)}>
          <i />
          {stages.label(stage)}
        </span>
      )
    },
    tags: (row) => {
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
    },
    lists: (row) =>
      row.lists.length ? (
        <span className="kt-text" title={row.lists.join(', ')}>
          {row.lists.join(', ')}
        </span>
      ) : (
        dash
      ),
    topic: (row) => (row.topic ? <span className="kt-text">{row.topic}</span> : dash),
    priority: (row) =>
      row.priority
        ? t(
            row.priority === 'high'
              ? 'klPriorityHigh'
              : row.priority === 'medium'
                ? 'klPriorityMedium'
                : 'klPriorityLow',
          )
        : dash,
    targetPage: (row) => pageUrl(row.targetPage),
    source: (row) => t(originLabel(row.source)),
    quality: (row) => {
      if (!row.metrics) return <span className="kt-quality missing">{t('klQualityMissing')}</span>
      const stale = Date.now() - row.metrics.observedAt > 180 * 86400000
      return (
        <span className={'kt-quality ' + (stale ? 'stale' : 'fresh')}>
          {t(stale ? 'klQualityStale' : 'klQualityFresh')}
        </span>
      )
    },
    measured: (row) => (row.metrics ? date(row.metrics.observedAt) : dash),
    market: (row) => row.market + ' · ' + row.language.toUpperCase(),
    tracked: (row) => (row.tracked ? <Icon name="done" /> : dash),
    created: (row) => date(row.createdAt),
    updated: (row) => date(row.updatedAt),
  }
  function averageDifficulty({ summary, suppliers }: Library) {
    if (summary?.difficulty == null) return dash
    const average = '⌀ ' + n(Math.round(summary.difficulty))
    const count = suppliers?.otherScale
    return count ? <span title={t('dvsScaleSum', { count })}>{average}</span> : average
  }
  // Sum row: totals of the selection, with the coverage instead of misleading sums.
  function sum(column: Shown): ReactNode {
    const lib = library
    if (!lib) return null
    const s = lib.summary
    switch (column) {
      case 'local': {
        const local = lib.local
        if (local?.volume == null) return dash
        const known = n(lib.total - unloaded(local.states))
        return <span title={t('lvCoverage', { known, total: n(lib.total) })}>{n(local.volume)}</span>
      }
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
      case 'change':
        return (
          <span title={compared}>
            <Delta value={monthChange(demand)} />
          </span>
        )
      case 'trend':
        if (demand.length === 1) return t('klListCount', { count: demand[0]!.counted })
        return (
          <MonthSpark
            trend={demand}
            label={compared ? t('klDemand') + ' · ' + compared : t('klDemand')}
            from={compared}
          />
        )
      case 'difficulty':
        return averageDifficulty(lib)
      case 'position':
        return (
          <span title={t('klTopTen')}>
            <b>{n(lib.topTen)}</b> <span className="sub">≤ 10</span>
          </span>
        )
      case 'status':
        return <StageBar stages={lib.stages} label={t('klStage')} />
      case 'aiRequests':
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
  // Which place the values of a column belong to. Only said while a town is chosen.
  const placeOf = (column: Shown) =>
    !town
      ? undefined
      : column === 'local' || inTown.has(column)
        ? town.name
        : national.has(column)
          ? town.country
          : undefined
  function criterionOf(column: Shown): Filter['order'] | undefined {
    if (column === 'local') return 'localVolume'
    if (town && column === 'change') return undefined
    return town && column === 'cpc' ? 'localCpc' : sortOf[column]
  }
  const head = (column: Shown) => {
    const criterion = criterionOf(column)
    const name = t(column === 'local' ? 'klVolume' : columnTitle[column])
    const place = placeOf(column)
    const title = place ? name + ', ' + place : name
    const label = place ? (
      <span className="kt-place" title={title}>
        {name}
        <span className="sub">{shortTown(place)}</span>
      </span>
    ) : (
      name
    )
    if (!criterion) return label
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
        {label}
        <Icon name={active ? (desc ? 'down' : 'up') : 'sort'} />
      </Button>
    )
  }
  return (
    <SuppliersProvider value={suppliers}>
      <div className={'kt' + (suppliers ? ' two' : '')}>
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
              {shown.map((c) => (
                <th key={c} className={classOf(c)}>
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
                {shown.map((c) => (
                  <td key={c} className={classOf(c)}>
                    {sum(c)}
                  </td>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {rows.map((row, at) => (
              <Fragment key={row.id}>
                {divided && at === apart && (
                  <tr className="kt-apart">
                    <td colSpan={shown.length + 2}>{t('dvsScaleRow')}</td>
                  </tr>
                )}
                <tr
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
                    {nationalAtPlace(row, row.metrics?.source) && (
                      <div className="sub">
                        {t('klNationalFigures')} · {row.location}
                      </div>
                    )}
                  </th>
                  {shown.map((c) => (
                    <td key={c} className={classOf(c)}>
                      {cells[c](row)}
                    </td>
                  ))}
                </tr>
              </Fragment>
            ))}
          </tbody>
        </Table>
        {rows.length === 0 && empty}
      </div>
    </SuppliersProvider>
  )
}
