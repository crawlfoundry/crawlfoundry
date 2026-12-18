import { useState, type ReactNode } from 'react'
import { Button, Placed } from '@crawlfoundry/ui'
import {
  Intent as IntentSchema,
  type BulkFilter,
  type KeywordScatter,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { compact } from './keyword-library-rail.tsx'
import { useStages } from './keyword-library-stages.ts'
import { intentKey } from './keyword-library-table.tsx'

// The opportunity matrix: difficulty against search volume (log scale) as
// bubbles of the folded server grid. The medians split it into four quadrants,
// each a filter for the table below.
export type Quadrant = 'quick' | 'big' | 'niche' | 'hold'
const quadrantKey = {
  quick: 'klQuadQuick',
  big: 'klQuadBig',
  niche: 'klQuadNiche',
  hold: 'klQuadHold',
} as const
const intentTone = {
  informational: 'blue',
  navigational: 'slate',
  commercial: 'purple',
  transactional: 'teal',
  unknown: 'slate',
} as const

export function useScatter(filter: BulkFilter, enabled: boolean) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['keyword-scatter', filter],
    async (signal) => {
      const data = await client.keywordScatter({ filter, color: 'intent' }, signal)
      if (data.workspaceId !== site.workspaceId) throw new Error('forbidden')
      return data
    },
    enabled,
  )
}
// Volume and difficulty ranges of a quadrant, as the address keeps them.
export function quadrantRange(q: Quadrant, median: { volume: number; difficulty: number }) {
  const high = q === 'quick' || q === 'big'
  const easy = q === 'quick' || q === 'niche'
  return {
    volume: high ? [median.volume, null] : [null, Math.max(0, median.volume - 1)],
    difficulty: easy ? [null, Math.max(0, median.difficulty - 1)] : [median.difficulty, null],
  } as const
}

// Ticks of the log volume axis: whole decades, with 2 and 5 between them when
// the range spans few decades.
export function volumeTicks(low: number, high: number) {
  const decades = Math.round(Math.log10(high / low))
  const steps = decades <= 2 ? [1, 2, 5] : [1]
  const ticks: number[] = []
  for (let d = low; d <= high; d *= 10) for (const k of steps) if (d * k <= high) ticks.push(d * k)
  return ticks
}
// The volume and difficulty a cell covers, to light up its rows in the table.
export type CellRange = { volume: [number, number]; difficulty: [number, number] | null }

export function OpportunityMatrix({
  data,
  active,
  pick,
  table,
  enrich,
  light,
}: {
  data: KeywordScatter
  active: Quadrant | undefined
  pick: (q: Quadrant | undefined) => void
  table: ReactNode
  enrich?: ReactNode
  light: (range: CellRange | undefined) => void
}) {
  const { t, locale } = usePage()
  const stages = useStages()
  const n = (v: number) => v.toLocaleString(locale)
  const [hover, setHover] = useState<{
    x: number | null
    y: number
    count: number
    samples: string[]
    lead?: string
  }>()
  const cols = Math.max(1, data.difficulty.length - 1)
  const rows = Math.max(1, data.volume.length - 1)
  const max = Math.max(1, ...data.cells.map((c) => c.count), ...data.pending.map((c) => c.count))
  const w = 640
  const h = 260
  // The lane of keywords without difficulty, left of the grid.
  const lane = data.pending.length ? 44 : 0
  const gap = lane ? 14 : 0
  const x = (col: number) => ((col + 0.5) / cols) * w
  const y = (row: number) => h - ((row + 0.5) / rows) * h
  const lo = Math.log(data.volume[0] ?? 1)
  const hi = Math.log(data.volume.at(-1) ?? 10)
  const vy = (v: number) => h - ((Math.log(Math.max(1, v)) - lo) / Math.max(0.001, hi - lo)) * h
  const mx = data.median ? (data.median.difficulty / 100) * w : w / 2
  const my = data.median ? vy(data.median.volume) : h / 2
  const lead = (value: string) =>
    data.color === 'intent'
      ? IntentSchema.safeParse(value).success
        ? t(intentKey[IntentSchema.parse(value)])
        : t('klIntentUnknown')
      : stages.label(value)
  const tone = (value: string) =>
    data.color === 'intent'
      ? intentTone[IntentSchema.safeParse(value).data ?? 'unknown']
      : stages.tone(value)
  const ticks = data.volume.length ? volumeTicks(data.volume[0] ?? 1, data.volume.at(-1) ?? 10) : []
  function enter(cell: NonNullable<typeof hover>) {
    setHover(cell)
    light({
      volume: [data.volume[cell.y] ?? 0, data.volume[cell.y + 1] ?? 0],
      difficulty:
        cell.x === null ? null : [data.difficulty[cell.x] ?? 0, data.difficulty[cell.x + 1] ?? 100],
    })
  }
  function leave() {
    setHover(undefined)
    light(undefined)
  }
  const head = (
    <div className="km-quads" role="group" aria-label={t('klQuadrants')}>
      {(['quick', 'big', 'niche', 'hold'] as const).map((q) => (
        <Button
          key={q}
          variant="ghost"
          className={'km-quad ' + q}
          aria-pressed={active === q}
          disabled={!data.median}
          onClick={() => pick(active === q ? undefined : q)}
        >
          <span>{t(quadrantKey[q])}</span>
          <b>{n(data.quadrants[q])}</b>
        </Button>
      ))}
      {enrich && <span className="km-enrich">{enrich}</span>}
    </div>
  )
  if (!data.volume.length)
    return (
      <div className="km">
        {head}
        <div className="km-none state empty" role="status">
          <strong>{t('klMatrixNoData')}</strong>
          <span className="sub">{t('klMatrixNoDataHint', { count: n(data.total) })}</span>
        </div>
        {table}
      </div>
    )
  const left = -(lane + gap) - 46
  return (
    <div className="km">
      {head}
      <figure className="km-plot">
        <svg
          viewBox={`${left} -8 ${w - left + 10} ${h + 34}`}
          role="img"
          aria-label={t('klMatrixLabel')}
        >
          {data.median && (
            <>
              <rect
                className={'km-area quick' + (active === 'quick' ? ' on' : '')}
                x={0}
                y={0}
                width={mx}
                height={my}
              />
              <rect
                className={'km-area big' + (active === 'big' ? ' on' : '')}
                x={mx}
                y={0}
                width={w - mx}
                height={my}
              />
              <rect
                className={'km-area niche' + (active === 'niche' ? ' on' : '')}
                x={0}
                y={my}
                width={mx}
                height={h - my}
              />
              <rect
                className={'km-area hold' + (active === 'hold' ? ' on' : '')}
                x={mx}
                y={my}
                width={w - mx}
                height={h - my}
              />
              <line className="km-median" x1={mx} x2={mx} y1={0} y2={h} />
              <line className="km-median" x1={0} x2={w} y1={my} y2={my} />
            </>
          )}
          {lane > 0 && (
            <>
              <rect className="km-lane" x={-(lane + gap)} y={0} width={lane} height={h} rx={6} />
              <text className="km-tick" x={-(lane + gap) + lane / 2} y={h + 16} textAnchor="middle">
                ?
              </text>
            </>
          )}
          {ticks.map((v) => (
            <g key={'v' + v}>
              <line className="km-grid" x1={-(lane + gap)} x2={w} y1={vy(v)} y2={vy(v)} />
              <text className="km-tick" x={-(lane + gap) - 6} y={vy(v) + 3} textAnchor="end">
                {compact(v, locale)}
              </text>
            </g>
          ))}
          {[0, 25, 50, 75, 100].map((d) => (
            <text key={'d' + d} className="km-tick" x={(d / 100) * w} y={h + 16} textAnchor="middle">
              {d}
            </text>
          ))}
          <text className="km-axis" x={w} y={h + 30} textAnchor="end">
            {t('kwDifficulty')} →
          </text>
          {data.pending.map((c) => (
            <circle
              key={'p' + c.y}
              className={'km-dot hollow' + (hover?.x === null && hover.y === c.y ? ' on' : '')}
              cx={-(lane + gap) + lane / 2}
              cy={y(c.y)}
              r={3 + 9 * Math.sqrt(c.count / max)}
              tabIndex={0}
              role="img"
              aria-label={t('klLaneLabel', { count: n(c.count), samples: c.samples.join(', ') })}
              onMouseEnter={() => enter({ ...c, x: null })}
              onMouseLeave={leave}
              onFocus={() => enter({ ...c, x: null })}
              onBlur={leave}
            />
          ))}
          {data.cells.map((c) => (
            <circle
              key={c.x + '-' + c.y}
              className={
                'km-dot look-' + tone(c.lead) + (hover?.x === c.x && hover.y === c.y ? ' on' : '')
              }
              cx={x(c.x)}
              cy={y(c.y)}
              r={3 + 9 * Math.sqrt(c.count / max)}
              tabIndex={0}
              role="img"
              aria-label={t('klCellLabel', { count: n(c.count), samples: c.samples.join(', ') })}
              onMouseEnter={() => enter(c)}
              onMouseLeave={leave}
              onFocus={() => enter(c)}
              onBlur={leave}
            />
          ))}
        </svg>
        {hover && (
          <Placed
            className="km-tip"
            x={hover.x === null ? 0 : x(hover.x) / w}
            y={y(hover.y) / h}
            role="status"
          >
            <b>{t('klCellCount', { count: n(hover.count) })}</b>
            <span className="sub">
              {hover.x === null
                ? t('klLaneName')
                : t('kwDifficulty') +
                  ' ' +
                  data.difficulty[hover.x] +
                  '–' +
                  data.difficulty[hover.x + 1]}{' '}
              · {t('klVolume')} {compact(data.volume[hover.y] ?? 0, locale)}–
              {compact(data.volume[hover.y + 1] ?? 0, locale)}
            </span>
            <span>{hover.samples.join(', ')}</span>
            {hover.lead && <span className="sub">{lead(hover.lead)}</span>}
          </Placed>
        )}
        {lane > 0 && (
          <figcaption className="km-legend sub">
            {t('klLaneHint', { count: n(data.pending.reduce((a, c) => a + c.count, 0)) })}
          </figcaption>
        )}
      </figure>
      {table}
    </div>
  )
}
