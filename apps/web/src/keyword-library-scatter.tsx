import { useState, type ReactNode } from 'react'
import { Button, Placed } from '@crawlfoundry/ui'
import {
  KeywordStatus,
  Intent as IntentSchema,
  type BulkFilter,
  type KeywordScatter,
} from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { compact, stageTone } from './keyword-library-rail.tsx'
import { intentKey } from './keyword-library-table.tsx'
import { stageLabel } from './keyword-lists-rules.tsx'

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

export function OpportunityMatrix({
  data,
  active,
  pick,
  table,
}: {
  data: KeywordScatter
  active: Quadrant | undefined
  pick: (q: Quadrant | undefined) => void
  table: ReactNode
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const [hover, setHover] = useState<KeywordScatter['cells'][number]>()
  const cols = Math.max(1, data.difficulty.length - 1)
  const rows = Math.max(1, data.volume.length - 1)
  const max = Math.max(1, ...data.cells.map((c) => c.count))
  const w = 640
  const h = 260
  const x = (col: number) => ((col + 0.5) / cols) * w
  const y = (row: number) => h - ((row + 0.5) / rows) * h
  const first = data.difficulty[0] ?? 0
  const last = data.difficulty.at(-1) ?? 100
  const lo = Math.log(data.volume[0] ?? 1)
  const hi = Math.log(data.volume.at(-1) ?? 10)
  const mx = data.median ? ((data.median.difficulty - first) / Math.max(1, last - first)) * w : w / 2
  const my = data.median
    ? h - ((Math.log(Math.max(1, data.median.volume)) - lo) / Math.max(0.001, hi - lo)) * h
    : h / 2
  const lead = (value: string) =>
    data.color === 'intent'
      ? IntentSchema.safeParse(value).success
        ? t(intentKey[IntentSchema.parse(value)])
        : t('klIntentUnknown')
      : KeywordStatus.safeParse(value).success
        ? t(stageLabel[KeywordStatus.parse(value)])
        : value
  const tone = (value: string) =>
    data.color === 'intent'
      ? intentTone[IntentSchema.safeParse(value).data ?? 'unknown']
      : stageTone[KeywordStatus.safeParse(value).data ?? 'backlog']
  const ticks = data.volume.filter((_, i) => i % 6 === 0 || i === data.volume.length - 1)
  if (!data.plotted)
    return (
      <div className="km-none state empty" role="status">
        <strong>{t('klMatrixNoData')}</strong>
        <span className="sub">{t('klMatrixNoDataHint', { count: n(data.total) })}</span>
      </div>
    )
  return (
    <div className="km">
      <div className="km-quads" role="group" aria-label={t('klQuadrants')}>
        {(['quick', 'big', 'niche', 'hold'] as const).map((q) => (
          <Button
            key={q}
            variant="ghost"
            className={'km-quad ' + q}
            aria-pressed={active === q}
            onClick={() => pick(active === q ? undefined : q)}
          >
            <span>{t(quadrantKey[q])}</span>
            <b>{n(data.quadrants[q])}</b>
          </Button>
        ))}
        <span className="km-note sub">
          {t('klPlotted', { count: n(data.plotted), total: n(data.total) })}
        </span>
      </div>
      <figure className="km-plot">
        <svg viewBox={`-46 -8 ${w + 56} ${h + 34}`} role="img" aria-label={t('klMatrixLabel')}>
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
          {ticks.map((v) => {
            const ty = h - ((Math.log(Math.max(1, v)) - lo) / Math.max(0.001, hi - lo)) * h
            return (
              <text key={'v' + v} className="km-tick" x={-6} y={ty + 3} textAnchor="end">
                {compact(v, locale)}
              </text>
            )
          })}
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <text key={'d' + f} className="km-tick" x={f * w} y={h + 16} textAnchor="middle">
              {Math.round(first + f * (last - first))}
            </text>
          ))}
          <text className="km-axis" x={w} y={h + 30} textAnchor="end">
            {t('kwDifficulty')} →
          </text>
          {data.cells.map((c) => (
            <circle
              key={c.x + '-' + c.y}
              className={'km-dot look-' + tone(c.lead) + (hover === c ? ' on' : '')}
              cx={x(c.x)}
              cy={y(c.y)}
              r={3 + 11 * Math.sqrt(c.count / max)}
              tabIndex={0}
              role="img"
              aria-label={t('klCellLabel', { count: n(c.count), samples: c.samples.join(', ') })}
              onMouseEnter={() => setHover(c)}
              onMouseLeave={() => setHover(undefined)}
              onFocus={() => setHover(c)}
              onBlur={() => setHover(undefined)}
            />
          ))}
        </svg>
        {hover && (
          <Placed className="km-tip" x={x(hover.x) / w} y={y(hover.y) / h} role="status">
            <b>{t('klCellCount', { count: n(hover.count) })}</b>
            <span className="sub">
              {t('kwDifficulty')} {data.difficulty[hover.x]}–{data.difficulty[hover.x + 1]} ·{' '}
              {t('klVolume')} {compact(data.volume[hover.y] ?? 0, locale)}–
              {compact(data.volume[hover.y + 1] ?? 0, locale)}
            </span>
            <span>{hover.samples.join(', ')}</span>
            <span className="sub">{lead(hover.lead)}</span>
          </Placed>
        )}
      </figure>
      {table}
    </div>
  )
}
