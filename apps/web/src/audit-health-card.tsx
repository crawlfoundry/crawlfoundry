import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { Badge, Button, Icon, Panel, type Tone } from '@crawlfoundry/ui'

export type HealthTone = Tone

export type HealthBreakdownRow = {
  key: string
  label: string
  percent: number
  count?: number | undefined
  countLabel?: string | undefined
  tone?: HealthTone | undefined
}

export type HealthHistoryPoint = {
  note?: string | undefined
  runNumber: number
  checkedAt: number
  score: number
  affectedPages?: number | undefined
}

export type HealthFixFirst = {
  label: string
  count: number
  countLabel?: string | undefined
  tone?: HealthTone | undefined
  onClick?: (() => void) | undefined
}

export type HealthCardFacts = {
  crawled: number
  httpErrors: number
  errorPages: number
}

export type HealthCardLabels = {
  title: string
  scoreScale: string
  vsPrevious: string
  tooltipDelta?: string | undefined
  baseline: string
  goalBefore?: string | undefined
  goalPoints: (points: number) => string
  goalAfter: string
  goalReached: string
  zones: {
    weak: string
    fair: string
    good: string
  }
  trendHeading: (runCount: number) => string
  trendDelta: (formattedDelta: string, firstRunNumber: number) => string
  trendEmpty: string
  trendAriaLabel: (runCount: number) => string
  tooltipScore: string
  tooltipAffected: string
  runLabel: (runNumber: number) => string
  pagesCount: (count: number) => string
  kpis: {
    crawled: string
    httpErrors: string
    errorPages: string
  }
  fixFirstKicker: string
  fixFirstAction: string
}

export type HealthCardProps = {
  score: number
  statusLabel: string
  statusTone: HealthTone
  note?: string | undefined
  previousScore?: number | null | undefined
  delta?: number | null | undefined
  facts: HealthCardFacts
  breakdown: HealthBreakdownRow[]
  history: HealthHistoryPoint[]
  fixFirst?: HealthFixFirst | undefined
  labels: HealthCardLabels
  locale?: string | undefined
}

function clampScore(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function scoreTone(score: number): 'teal' | 'amber' | 'red' {
  if (score >= 90) return 'teal'
  if (score >= 70) return 'amber'
  return 'red'
}

function defaultRowTone(percent: number): 'teal' | 'amber' | 'red' {
  if (percent >= 80) return 'teal'
  if (percent >= 50) return 'amber'
  return 'red'
}

function deltaTone(value: number | null): 'teal' | 'red' | 'neutral' {
  if (value === null || value === 0) return 'neutral'
  return value > 0 ? 'teal' : 'red'
}

function formatSigned(value: number, locale: string | undefined) {
  if (value === 0) return '±0'
  const abs = Math.abs(value).toLocaleString(locale)
  return (value > 0 ? '+' : '−') + abs
}

function formatDeltaWithArrow(value: number, locale: string | undefined) {
  if (value === 0) return '±0'
  return `${value > 0 ? '↗' : '↘'} ${formatSigned(value, locale)}`
}

function formatPercent(value: number, locale: string | undefined) {
  const clamped = clampScore(value)
  return (clamped / 100).toLocaleString(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  })
}

function formatAxisDate(times: number[], locale: string | undefined) {
  const day = (time: number) => new Date(time).toDateString()
  const sameDay = times.every((time) => day(time) === day(times[0] ?? 0))
  const formatter = sameDay
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    : new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short' })
  return (time: number) => formatter.format(time)
}

function zoneName(score: number, zones: HealthCardLabels['zones']) {
  if (score >= 90) return zones.good
  if (score >= 70) return zones.fair
  return zones.weak
}

/** Site Audit overview Health Score card combining the zone spectrum cockpit with per-bar issue counts. */
export function HealthCard({
  score,
  statusLabel,
  statusTone,
  previousScore,
  note,
  delta: explicitDelta,
  facts,
  breakdown,
  history,
  fixFirst,
  labels,
  locale,
}: HealthCardProps) {
  const currentScore = clampScore(score)
  const priorDelta =
    previousScore != null
      ? currentScore - clampScore(previousScore)
      : explicitDelta != null
        ? Math.round(explicitDelta)
        : null
  const goalGap = Math.max(0, 90 - currentScore)

  const sortedHistory = useMemo(
    () =>
      [...history]
        .map((point) => ({ ...point, score: clampScore(point.score) }))
        .sort((a, b) => a.checkedAt - b.checkedAt),
    [history],
  )
  const firstPoint = sortedHistory[0]
  const lastPoint = sortedHistory[sortedHistory.length - 1]
  const totalDelta =
    sortedHistory.length >= 2 && firstPoint && lastPoint && !sortedHistory.some((p) => p.note)
      ? lastPoint.score - firstPoint.score
      : null

  const gradientId = useId()
  const hostRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [boxWidth, setBoxWidth] = useState<number>(310)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const width = Math.round(host.clientWidth)
      if (width > 0) setBoxWidth((prev) => (Math.abs(prev - width) < 1 ? prev : width))
    }
    update()
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const width = Math.round(entry.contentRect.width)
      if (width > 0) setBoxWidth((prev) => (Math.abs(prev - width) < 1 ? prev : width))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [sortedHistory.length])

  const vw = Math.max(220, boxWidth)
  const vh = vw >= 340 ? 84 : 76
  const leftPad = 23
  const rightPad = 8
  const topPad = 7
  const bottomPad = 15
  const minY = sortedHistory.some((point) => point.score < 50) ? 0 : 50
  const maxY = 100
  const yTicks = minY === 0 ? [0, 50, 70, 90, 100] : [50, 70, 90, 100]

  const xAt = (index: number) =>
    sortedHistory.length <= 1
      ? leftPad
      : leftPad + ((vw - leftPad - rightPad) * index) / (sortedHistory.length - 1)
  const yAt = (value: number) =>
    topPad + (vh - topPad - bottomPad) * (1 - (value - minY) / (maxY - minY))

  const coords = sortedHistory.map((point, index) => [xAt(index), yAt(point.score)] as const)
  const linePoints = coords.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ')
  const areaPoints =
    sortedHistory.length >= 2
      ? `${xAt(0).toFixed(1)},${yAt(minY).toFixed(1)} ${linePoints} ${xAt(sortedHistory.length - 1).toFixed(1)},${yAt(minY).toFixed(1)}`
      : ''

  const axisTickIndices = useMemo(() => {
    if (sortedHistory.length < 2) return []
    const middle = Math.floor((sortedHistory.length - 1) / 2)
    return [0, middle, sortedHistory.length - 1].filter(
      (index, pos, list) => list.indexOf(index) === pos,
    )
  }, [sortedHistory.length])

  const formatDate = useMemo(
    () =>
      formatAxisDate(
        sortedHistory.map((point) => point.checkedAt),
        locale,
      ),
    [sortedHistory, locale],
  )

  const { clampedActive, activeRun, activeCoord, tipSide } = activePoint()
  function activePoint() {
    const clampedActive =
      activeIndex !== null && activeIndex >= 0 && activeIndex < sortedHistory.length ? activeIndex : null
    const activeRun = clampedActive !== null ? (sortedHistory[clampedActive] ?? null) : null
    const activeCoord = clampedActive !== null ? (coords[clampedActive] ?? null) : null

    // The tooltip sits in the chart corner opposite the active run, set by a class.
    // No measured pixel offsets and no inline styles.
    const tipSide =
      clampedActive !== null && clampedActive >= sortedHistory.length / 2 ? 'at-start' : 'at-end'
    return { clampedActive, activeRun, activeCoord, tipSide }
  }

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current
    if (!svg || sortedHistory.length < 2) return
    const box = svg.getBoundingClientRect()
    if (!box.width) return
    const vbWidth = svg.viewBox.baseVal.width || vw
    const ux = ((event.clientX - box.left) * vbWidth) / box.width
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < sortedHistory.length; i++) {
      const dist = Math.abs(xAt(i) - ux)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    setActiveIndex(best)
  }

  const handleKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (sortedHistory.length < 2) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const current = clampedActive ?? sortedHistory.length - 1
      const step = event.key === 'ArrowRight' ? 1 : -1
      setActiveIndex(Math.max(0, Math.min(sortedHistory.length - 1, current + step)))
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(sortedHistory.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setActiveIndex(null)
    }
  }

  const activePrev =
    clampedActive !== null && clampedActive > 0 ? sortedHistory[clampedActive - 1] : undefined
  const activeRunDelta =
    activeRun && activePrev && !activeRun.note ? activeRun.score - activePrev.score : null

  const hasCounts = breakdown.some((row) => row.countLabel !== undefined || row.count !== undefined)
  const baseRadius = sortedHistory.length > 12 ? 1.8 : 2.5
  const lastRadius = sortedHistory.length > 12 ? 2.8 : 3.4

  return (
    <Panel
      className="ahc-card"
      title={labels.title}
      tools={
        <span className="ahc-title-tools">
          {note && <span className="sub">{note}</span>}
          {priorDelta !== null && (
            <span className={`ahc-delta-text ${deltaTone(priorDelta)}`}>
              {formatDeltaWithArrow(priorDelta, locale)} {labels.vsPrevious}
            </span>
          )}
          <Badge tone={statusTone}>{statusLabel}</Badge>
        </span>
      }
    >
      <div className="ahc-body">
        <div className="ahc-main-split">
          <div className="ahc-left">
            <div className="ahc-score-block">
              <div className="ahc-score-top">
                <strong>{currentScore.toLocaleString(locale)}</strong>
                <small>{labels.scoreScale}</small>
                <span className="ahc-score-goal">
                  {goalGap > 0 ? (
                    <>
                      {labels.goalBefore ? `${labels.goalBefore} ` : null}
                      <b>{labels.goalPoints(goalGap)}</b> {labels.goalAfter}
                    </>
                  ) : (
                    labels.goalReached
                  )}
                </span>
              </div>

              <div className="ahc-spectrum">
                <div className="ahc-spec-track" aria-hidden="true">
                  <span className="ahc-zone-weak" />
                  <span className="ahc-zone-fair" />
                  <span className="ahc-zone-good" />
                  <svg className="ahc-spec-pin-svg" aria-hidden="true">
                    <rect
                      className="ahc-spec-pin-halo"
                      x={`${currentScore}%`}
                      y={0}
                      width={8}
                      height={17}
                      rx={4}
                      transform="translate(-4, 0)"
                    />
                    <rect
                      className="ahc-spec-pin"
                      x={`${currentScore}%`}
                      y={2}
                      width={4}
                      height={13}
                      rx={2}
                      transform="translate(-2, 0)"
                    />
                  </svg>
                </div>
                <div className="ahc-spec-labels">
                  <span className="ahc-spec-l0">0 {labels.zones.weak}</span>
                  <span className="ahc-spec-l70">70 {labels.zones.fair}</span>
                  <span className="ahc-spec-l90">
                    <b>90</b> {labels.zones.good}
                  </span>
                </div>
              </div>
            </div>

            <div className="ahc-trend-wrap">
              <div className="ahc-trend-meta">
                <span>{labels.trendHeading(sortedHistory.length)}</span>
                {totalDelta !== null && firstPoint && (
                  <b className={`ahc-trend-delta ${deltaTone(totalDelta)}`}>
                    {labels.trendDelta(formatSigned(totalDelta, locale), firstPoint.runNumber)}
                  </b>
                )}
              </div>

              {sortedHistory.length >= 2 ? (
                <div ref={hostRef} className="ahc-chart-host">
                  <svg
                    ref={svgRef}
                    className="ahc-chart-svg"
                    viewBox={`0 0 ${vw} ${vh}`}
                    tabIndex={0}
                    role="group"
                    aria-label={labels.trendAriaLabel(sortedHistory.length)}
                    onPointerMove={handlePointerMove}
                    onPointerLeave={() => setActiveIndex(null)}
                    onFocus={() => setActiveIndex((prev) => prev ?? sortedHistory.length - 1)}
                    onBlur={() => setActiveIndex(null)}
                    onKeyDown={handleKeyDown}
                  >
                    <defs>
                      <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                        <stop offset="0" stopColor="var(--viz-source-audit)" stopOpacity="0.42" />
                        <stop offset="1" stopColor="var(--viz-source-audit)" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    {yTicks.map((tick) => {
                      const py = yAt(tick)
                      const dashed = tick === 70 || tick === 90
                      return (
                        <g key={tick}>
                          <line
                            x1={leftPad}
                            x2={vw - rightPad}
                            y1={py.toFixed(1)}
                            y2={py.toFixed(1)}
                            stroke={dashed ? 'var(--viz-axis)' : 'var(--viz-grid)'}
                            strokeWidth={1}
                            strokeDasharray={dashed ? '2.5 2.5' : undefined}
                          />
                          <text
                            x={leftPad - 4}
                            y={(py + 3).toFixed(1)}
                            textAnchor="end"
                            fill="var(--sub)"
                            fontSize={8.5}
                          >
                            {tick.toLocaleString(locale)}
                          </text>
                        </g>
                      )
                    })}
                    <polygon points={areaPoints} fill={`url(#${gradientId})`} />
                    <polyline
                      points={linePoints}
                      fill="none"
                      stroke="var(--viz-source-audit)"
                      strokeWidth={2.4}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    {activeCoord && (
                      <line
                        className="ahc-chart-guide"
                        x1={activeCoord[0].toFixed(1)}
                        x2={activeCoord[0].toFixed(1)}
                        y1={topPad}
                        y2={vh - bottomPad}
                      />
                    )}
                    {sortedHistory.map((point, index) => {
                      const coord = coords[index]
                      if (!coord) return null
                      const isLast = index === sortedHistory.length - 1
                      const isActive = index === clampedActive
                      const r = isActive ? 4.6 : isLast ? lastRadius : baseRadius
                      return (
                        <circle
                          key={`${point.runNumber}-${point.checkedAt}`}
                          className={`ahc-chart-pt ${scoreTone(point.score)}`}
                          cx={coord[0].toFixed(1)}
                          cy={coord[1].toFixed(1)}
                          r={point.note ? Math.max(r, 4) : r}
                          strokeDasharray={point.note ? '2 1' : undefined}
                        >
                          {point.note && <title>{point.note}</title>}
                        </circle>
                      )
                    })}
                    {axisTickIndices.map((index) => {
                      const point = sortedHistory[index]
                      if (!point) return null
                      const anchor =
                        index === 0 ? 'start' : index === sortedHistory.length - 1 ? 'end' : 'middle'
                      return (
                        <text
                          key={index}
                          x={xAt(index).toFixed(1)}
                          y={vh - 2}
                          textAnchor={anchor}
                          fill="var(--sub)"
                          fontSize={8.5}
                        >
                          {formatDate(point.checkedAt)}
                        </text>
                      )
                    })}
                  </svg>
                  <div className={`ahc-tip ${tipSide}`} hidden={activeRun === null} aria-hidden="true">
                    {activeRun && (
                      <>
                        <strong>
                          {labels.runLabel(activeRun.runNumber)} · {formatDate(activeRun.checkedAt)}
                        </strong>
                        <span className="ahc-tip-row">
                          <i className={`ahc-tip-mark ${scoreTone(activeRun.score)}`} />
                          <span>{labels.tooltipScore}</span>
                          <b>
                            {activeRun.score.toLocaleString(locale)} {labels.scoreScale}
                          </b>
                        </span>
                        <span className="ahc-tip-row">
                          <i className={`ahc-tip-mark ${deltaTone(activeRunDelta)}`} />
                          <span>{labels.tooltipDelta ?? labels.vsPrevious}</span>
                          <b>
                            {activeRunDelta === null
                              ? (activeRun.note ?? labels.baseline)
                              : formatSigned(activeRunDelta, locale)}{' '}
                            · {zoneName(activeRun.score, labels.zones)}
                          </b>
                        </span>
                        {activeRun.affectedPages !== undefined && (
                          <span className="ahc-tip-row">
                            <i className="ahc-tip-mark neutral" />
                            <span>{labels.tooltipAffected}</span>
                            <b>{labels.pagesCount(activeRun.affectedPages)}</b>
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <span className="sr" role="status" aria-live="polite">
                    {activeRun
                      ? `${labels.runLabel(activeRun.runNumber)} · ${formatDate(activeRun.checkedAt)}: ${activeRun.score.toLocaleString(locale)} ${labels.scoreScale}`
                      : ''}
                  </span>
                </div>
              ) : (
                <p className="ahc-trend-empty">{labels.trendEmpty}</p>
              )}
            </div>
          </div>

          <div className="ahc-right">
            <div className="ahc-kpis">
              <div className="ahc-kpi">
                <span title={labels.kpis.crawled}>{labels.kpis.crawled}</span>
                <strong>{facts.crawled.toLocaleString(locale)}</strong>
              </div>
              <div className="ahc-kpi">
                <span title={labels.kpis.httpErrors}>{labels.kpis.httpErrors}</span>
                <strong>{facts.httpErrors.toLocaleString(locale)}</strong>
              </div>
              <div className="ahc-kpi">
                <span title={labels.kpis.errorPages}>{labels.kpis.errorPages}</span>
                <strong>{facts.errorPages.toLocaleString(locale)}</strong>
              </div>
            </div>

            <ul className={`ahc-parts${hasCounts ? ' has-counts' : ''}`}>
              {breakdown.map((row) => {
                const pct = clampScore(row.percent)
                const tone = row.tone ?? defaultRowTone(pct)
                const countText =
                  row.countLabel ??
                  (row.count !== undefined ? row.count.toLocaleString(locale) : undefined)
                return (
                  <li key={row.key} className="ahc-part">
                    <span className="ahc-part-name" title={row.label}>
                      {row.label}
                    </span>
                    <svg
                      className={`ahc-meter ${tone}`}
                      viewBox="0 0 100 6"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <rect className="ahc-meter-track" width="100" height="6" rx="3" />
                      {pct > 0 && (
                        <rect className="ahc-meter-fill" width={Math.max(pct, 2)} height="6" rx="3" />
                      )}
                    </svg>
                    <span className="ahc-part-val">{formatPercent(pct, locale)}</span>
                    {hasCounts && (
                      <span className="ahc-part-cnt" title={countText}>
                        {countText ?? ''}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      </div>

      {fixFirst &&
        (fixFirst.onClick ? (
          <Button variant="row" className="ahc-foot" onClick={fixFirst.onClick}>
            <span className={`ahc-foot-mark ${fixFirst.tone ?? 'amber'}`}>
              <i aria-hidden="true" />
              <span>{labels.fixFirstKicker}</span>
            </span>
            <span className="ahc-foot-issue" title={fixFirst.label}>
              {fixFirst.label}
            </span>
            <span className="ahc-foot-pages">
              · {fixFirst.countLabel ?? labels.pagesCount(fixFirst.count)}
            </span>
            <span className="ahc-foot-go">
              <span>{labels.fixFirstAction}</span>
              <Icon name="next" />
            </span>
          </Button>
        ) : (
          <div className="ahc-foot">
            <span className={`ahc-foot-mark ${fixFirst.tone ?? 'amber'}`}>
              <i aria-hidden="true" />
              <span>{labels.fixFirstKicker}</span>
            </span>
            <span className="ahc-foot-issue" title={fixFirst.label}>
              {fixFirst.label}
            </span>
            <span className="ahc-foot-pages">
              · {fixFirst.countLabel ?? labels.pagesCount(fixFirst.count)}
            </span>
          </div>
        ))}
    </Panel>
  )
}
