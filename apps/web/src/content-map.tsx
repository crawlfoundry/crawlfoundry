import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Opportunities, Opportunity } from '@crawlfoundry/contracts/agent/content'
import { urlPath } from '@crawlfoundry/ui'
import { useContentActions } from './content-actions.ts'
import { RowDetail } from './content-detail.tsx'
import { reasonOrder, reasons, useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'
import { Legend } from './domain-view-parts.tsx'
import { useWidth } from './use-width.ts'

type Dot = Opportunity & { score: number; potential: number }
const height = 520
const steps = [0, 25, 50, 100, 200, 300, 500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000]
const colorOf = (row: Opportunity) =>
  row.primary && !row.left ? reasons[row.primary].color : 'var(--viz-good)'
type Box = { x1: number; x2: number; y1: number; y2: number }

// Every page by its score and by what it could bring, with the chosen one beside it.
export function ContentMap({
  data,
  tools,
  open,
  hint,
}: {
  data: Opportunities
  tools: ReactNode
  open: (row: Opportunity) => void
  hint: ReactNode
}) {
  const { t } = usePage()
  const { number } = useFigures()
  const actions = useContentActions()
  const [chosen, choose] = useState<string>()
  const dots = useMemo(
    () => data.items.filter((row): row is Dot => row.score !== null && row.potential !== null),
    [data.items],
  )
  const row = dots.find((dot) => dot.pageId === chosen) ?? dots[0]
  const used = new Set(dots.map((dot) => (dot.left ? null : dot.primary)))
  const hidden = data.total - dots.length
  return (
    <div className={row ? 'cx-map-grid' : undefined}>
      <section className="panel" aria-label={t('coMap')}>
        {tools}
        {row ? (
          <Plot dots={dots} row={row} choose={choose} />
        ) : (
          <div className="cx-none cx-map-none">
            <b>{t('coMapEmpty')}</b>
            <span>{t('coMapEmptyText')}</span>
          </div>
        )}
        {row && (
          <div className="cx-map-foot">
            <Legend
              items={[
                ...reasonOrder
                  .filter((id) => used.has(id))
                  .map((id) => ({ label: t(`coReason_${id}`), color: reasons[id].color })),
                ...(used.has(null) ? [{ label: t('coRunsWell'), color: 'var(--viz-good)' }] : []),
              ]}
            />
            <span>{t('coMapHow')}</span>
            {hidden > 0 && (
              <span>{t('coMapShown', { count: number(dots.length), total: number(data.total) })}</span>
            )}
          </div>
        )}
        {hint}
      </section>
      {row && (
        <aside className="panel">
          <RowDetail key={row.pageId} row={row} open={() => open(row)} actions={actions} />
        </aside>
      )}
    </div>
  )
}

function Plot({ dots, row, choose }: { dots: Dot[]; row: Dot; choose: (id: string) => void }) {
  const { t } = usePage()
  const { number, signed } = useFigures()
  const { ref, width } = useWidth()
  const slim = width < 520
  const [left, right, top, bottom] = [slim ? 38 : 52, 14, 16, 44]
  const nameOf = (dot: Dot) => dot.title ?? urlPath(dot.url ?? '')
  const scene = useMemo(() => {
    if (!width) return null
    const low = Math.min(40, ...dots.map((dot) => dot.score)) - 4
    const most = Math.max(20, ...dots.map((dot) => dot.potential))
    const x = (score: number) => left + ((score - low) / (100 - low)) * (width - left - right)
    const y = (value: number) =>
      height - bottom - 34 - Math.sqrt(value / most) * (height - bottom - top - 74)
    const loudest = Math.max(1, ...dots.map((dot) => dot.clicks ?? 0))
    const size = (clicks: number) =>
      (slim ? 4 : 5) + Math.sqrt(clicks / loudest) * (slim ? 11 : 21) * (dots.length > 150 ? 0.6 : 1)
    const points = dots.map((dot) => ({
      dot,
      cx: x(dot.score),
      cy: y(dot.potential),
      r: size(dot.clicks ?? 0),
    }))
    const lines = steps.filter((value) => value <= most)
    return { low, most, x, y, points, lines: lines.filter((_, i) => i > lines.length - 6 || i === 0) }
  }, [dots, width, slim])
  const labels = useMemo(() => {
    if (!scene || slim) return []
    const { points } = scene
    const placed: Box[] = points.map(({ cx, cy, r }) => ({
      ...{ x1: cx - r, x2: cx + r },
      ...{ y1: cy - r, y2: cy + r },
    }))
    // The names of the four corners keep their place.
    for (const x1 of [left, width - right - 140])
      for (const y1 of [top, height - bottom - 28]) placed.push({ x1, x2: x1 + 140, y1, y2: y1 + 26 })
    const free = (box: Box) =>
      placed.every((o) => box.x2 < o.x1 || box.x1 > o.x2 || box.y2 < o.y1 || box.y1 > o.y2)
    const first = (id: string | null) => Number(id === row.pageId)
    return [...points]
      .sort((a, b) => first(b.dot.pageId) - first(a.dot.pageId) || b.dot.potential - a.dot.potential)
      .slice(0, 60)
      .flatMap(({ dot, cx, cy, r }) => {
        const name = nameOf(dot).split(/[:|–]/)[0]?.trim() ?? ''
        const text = name.length > 32 ? name.slice(0, 31).trimEnd() + '…' : name
        const wide = text.length * 6.6 + 4
        const spots = [
          { x: cx + r + 6, y: cy + 4, anchor: 'start', x1: cx + r + 6 },
          { x: cx - r - 6, y: cy + 4, anchor: 'end', x1: cx - r - 6 - wide },
          { x: cx, y: cy - r - 7, anchor: 'middle', x1: cx - wide / 2 },
          { x: cx, y: cy + r + 15, anchor: 'middle', x1: cx - wide / 2 },
        ] as const
        for (const { x, y, anchor, x1 } of spots) {
          const box = { x1, x2: x1 + wide, y1: y - 12, y2: y + 4 }
          const inside = x1 >= left && box.x2 <= width - 4 && box.y1 >= top && box.y2 <= height - bottom
          if (!text || !inside || !free(box)) continue
          placed.push(box)
          return [{ id: dot.pageId, text, x, y, anchor }]
        }
        return []
      })
  }, [scene, row.pageId, slim, width])
  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = dots[(dots.indexOf(row) + step + dots.length) % dots.length]
    if (!next?.pageId) return
    choose(next.pageId)
    const group = event.currentTarget
    requestAnimationFrame(() =>
      group.querySelector<SVGElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }),
    )
  }
  const bandsX = scene && Math.max(left, scene.x(75))
  const middle = scene && (top + scene.y(0)) / 2 + 40
  return (
    <div className="cx-map" ref={ref}>
      {scene && bandsX !== null && middle !== null && (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          height={height}
          role="group"
          aria-label={t('coMapLabel')}
          onKeyDown={move}
        >
          <rect
            className="first"
            x={left}
            y={top}
            width={Math.max(0, bandsX - left)}
            height={middle - top}
          />
          {scene.lines.map((value) => (
            <g key={value}>
              <line
                className="gridline"
                x1={left}
                x2={width - right}
                y1={scene.y(value)}
                y2={scene.y(value)}
              />
              <text x={left - 8} y={scene.y(value) + 4} textAnchor="end">
                {value ? signed(value) : 0}
              </text>
            </g>
          ))}
          {[10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
            .filter((score) => score > scene.low && (!slim || score % 20 === 0))
            .map((score) => (
              <text key={score} x={scene.x(score)} y={height - bottom + 18} textAnchor="middle">
                {score}
              </text>
            ))}
          <line className="cross" x1={bandsX} x2={bandsX} y1={top} y2={height - bottom} />
          <line className="cross" x1={left} x2={width - right} y1={middle} y2={middle} />
          <text x={left + (width - left - right) / 2} y={height - 6} textAnchor="middle">
            {t('coScore')}
          </text>
          <text className="zone" x={left + 10} y={top + 18}>
            {t('coZoneFirst')}
          </text>
          {!slim && (
            <text className="zone" x={width - right - 8} y={top + 18} textAnchor="end">
              {t('coZoneSmall')}
            </text>
          )}
          <text className="zone" x={left + 10} y={height - bottom - 10}>
            {t('coZoneMerge')}
          </text>
          <text className="zone" x={width - right - 8} y={height - bottom - 10} textAnchor="end">
            {t('coZoneLeave')}
          </text>
          {scene.points.map(({ dot, cx, cy, r }) => {
            const on = dot.pageId === row.pageId
            const text = [
              nameOf(dot),
              t('coScoreOf', { score: dot.score }),
              dot.clicks === null ? '' : t('coClicksCount', { count: number(dot.clicks) }),
              t('coGain', { count: signed(dot.potential) }),
            ]
            return (
              <g
                key={dot.pageId}
                className="bub"
                role="button"
                tabIndex={on ? 0 : -1}
                aria-pressed={on}
                aria-label={text.filter(Boolean).join(', ')}
                onClick={() => dot.pageId && choose(dot.pageId)}
              >
                <title>{text.filter(Boolean).join('\n')}</title>
                <circle cx={cx} cy={cy} r={r} fill={colorOf(dot)} className={on ? 'on' : ''} />
              </g>
            )
          })}
          {labels.map(({ id, text, x, y, anchor }) => (
            <text key={id} className="lab" x={x} y={y} textAnchor={anchor} aria-hidden="true">
              {text}
            </text>
          ))}
        </svg>
      )}
    </div>
  )
}
