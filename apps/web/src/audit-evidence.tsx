import { useLayoutEffect, useState, type ReactNode } from 'react'
import type { AuditPriority } from '@crawlfoundry/contracts/audit-insights'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import { rateVital, vitalLimits } from '@crawlfoundry/contracts/vitals'
import { ChartFrame } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { ChartTip, useTip, type Tip } from './audit-statistics-charts.tsx'

// Draws at its own width. The height is known before, so nothing below moves.
export function ChartSpace({
  height,
  children,
}: {
  height: number
  children: (width: number, tip: Tip) => ReactNode
}) {
  const tip = useTip()
  const { host } = tip
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const own = host.current
    if (!own) return
    const measure = () => setWidth(own.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(own)
    return () => observer.disconnect()
  }, [host])
  return (
    <ChartFrame ref={host} minHeight={height} className="af-space as-tip-host">
      {width > 0 && children(width, tip)}
      <ChartTip tip={tip} />
    </ChartFrame>
  )
}

export function columnPath(x: number, y: number, width: number, height: number) {
  const r = Math.min(3, width / 2, height)
  return `M${x} ${y + height}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + width - r}Q${x + width} ${y} ${x + width} ${y + r}V${y + height}Z`
}
export const seconds = (ms: number, locale: string) =>
  (ms / 1000).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' s'

type Named = { key: string; label: string; value: number; shown?: string }
// A few named values as rows with a bar.
function NamedBars({ rows, height, label }: { rows: Named[]; height: number; label: string }) {
  const { locale } = usePage()
  const top = Math.max(1, ...rows.map((row) => row.value))
  return (
    <ChartSpace height={height}>
      {(width, tip) => {
        const each = Math.min(44, height / rows.length)
        const from = (height - each * rows.length) / 2
        const room = width - 58
        return (
          <svg width={width} height={height} role="img" aria-label={label}>
            {rows.map((row, i) => (
              <g
                key={row.key}
                transform={`translate(0 ${from + i * each})`}
                {...tip.target({
                  title: row.label,
                  rows: [{ label, value: row.value.toLocaleString(locale), tone: 'purple' }],
                })}
              >
                <rect width={width} height={each} fill="transparent" />
                <text y={each / 2 - 5} className="af-text">
                  {row.label.length * 6.6 > room
                    ? row.label.slice(0, Math.max(4, Math.floor(room / 6.6) - 1)) + '…'
                    : row.label}
                </text>
                <rect y={each / 2 + 2} width={room} height="8" rx="4" className="af-track" />
                {row.value > 0 && (
                  <rect
                    y={each / 2 + 2}
                    width={Math.max(3, (room * row.value) / top)}
                    height="8"
                    rx="4"
                    className="af-own"
                  />
                )}
                <text x={width} y={each / 2 + 10} textAnchor="end" className="af-text strong">
                  {row.shown ?? row.value.toLocaleString(locale)}
                </text>
              </g>
            ))}
          </svg>
        )
      }}
    </ChartSpace>
  )
}

// One column per affected page, the most clicked first.
function ClickColumns({ item, height }: { item: AuditPriority; height: number }) {
  const { t, locale } = usePage()
  const top = Math.max(1, ...item.spread)
  const label = t('fdClicksPerPage')
  return (
    <ChartSpace height={height}>
      {(width, tip) => {
        const base = height - 22
        const step = width / Math.max(12, item.spread.length)
        const bar = Math.min(24, step - 2)
        return (
          <svg width={width} height={height} role="img" aria-label={label}>
            <line x1="0" x2={width} y1={base} y2={base} className="af-axis" />
            {item.spread.map((clicks, i) => {
              const tall = Math.max(2, (clicks / top) * (base - 18))
              const page = item.pages[i]
              return (
                <g
                  key={i}
                  {...tip.target({
                    title:
                      page?.clicks === clicks ? pageAddress(page) : t('fdPageNumber', { number: i + 1 }),
                    rows: [
                      {
                        label: t('auSearchClicks'),
                        value: clicks.toLocaleString(locale),
                        tone: 'purple',
                      },
                    ],
                  })}
                >
                  <rect x={i * step} width={step} height={base} fill="transparent" />
                  <path
                    d={columnPath(i * step + (step - bar) / 2, base - tall, bar, tall)}
                    className="af-own"
                  />
                  {(i === 0 || (i < 3 && step > 26)) && (
                    <text
                      x={Math.max(14, i * step + step / 2)}
                      y={base - tall - 6}
                      textAnchor="middle"
                      className="af-text strong"
                    >
                      {clicks.toLocaleString(locale)}
                    </text>
                  )}
                </g>
              )
            })}
            <text y={height - 5} className="af-text">
              {t('fdPagesShown', { shown: item.spread.length, total: item.affected })}
            </text>
          </svg>
        )
      }}
    </ChartSpace>
  )
}

// The way from the homepage to the first affected page, in the last run and now.
function PathSteps({ item, height }: { item: AuditPriority; height: number }) {
  const { t } = usePage()
  const page = item.pages[0]!
  const before = page.before ?? 1
  const after = page.after ?? null
  const longest = Math.min(9, Math.max(before, after ?? before + 1))
  return (
    <ChartSpace height={height}>
      {(width) => {
        const step = (width - 44) / longest
        const rows = [
          { key: 'before', name: t('fdBefore'), clicks: before as number | null, tone: 'teal' },
          { key: 'now', name: t('fdNow'), clicks: after, tone: 'red' },
        ]
        return (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={
              after === null
                ? t('fdWayLost', { before, page: pageAddress(page) })
                : t('fdWayLonger', { before, after, page: pageAddress(page) })
            }
          >
            {rows.map(({ key, name, clicks, tone }, k) => {
              const y = height * (k ? 0.74 : 0.28)
              const steps = clicks === null ? Math.min(longest, before) : Math.min(clicks, longest)
              const end = 10 + step * steps
              return (
                <g key={key} className={'af-way ' + tone}>
                  <text x="0" y={y - 17} className="af-text">
                    <tspan className="strong">{name}</tspan>
                    <tspan dx="8">
                      {clicks === null ? t('fdNoWay') : t('fdClickCount', { count: clicks })}
                    </tspan>
                  </text>
                  <line x1="10" x2={end} y1={y} y2={y} className={clicks === null ? 'gap' : ''} />
                  {Array.from({ length: steps + 1 }, (_, i) =>
                    clicks === null && i > 0 && i < steps ? null : (
                      <circle
                        key={i}
                        cx={10 + step * i}
                        cy={y}
                        r={i === steps ? 7 : 5}
                        className={i === steps ? 'goal' : ''}
                      />
                    ),
                  )}
                  <text x="4" y={y + 24} className="af-text">
                    {t('fdHome')}
                  </text>
                  <text
                    x={end}
                    y={y + 24}
                    textAnchor={end > width - 90 ? 'end' : 'middle'}
                    dx={end > width - 90 ? 8 : 0}
                    className="af-text"
                  >
                    {steps > 1 || width > 320 ? t('fdPage') : ''}
                  </text>
                </g>
              )
            })}
          </svg>
        )
      }}
    </ChartSpace>
  )
}

// Every measured page of the template as a dot, before and now.
function LoadDots({
  item,
  height,
}: {
  item: Extract<AuditPriority, { kind: 'loading' }>
  height: number
}) {
  const { t, locale } = usePage()
  const good = vitalLimits[item.metric][0]
  const top = Math.max(good * 2, ...item.times.flat()) * 1.04
  return (
    <ChartSpace height={height}>
      {(width, tip) => {
        const floor = height - 22
        const x = (ms: number) => 6 + (ms / top) * (width - 14)
        const unit = [500, 1000, 2000, 5000, 10000, 20000].find((size) => top / size <= 6) ?? 50000
        const ticks = Array.from({ length: Math.floor(top / unit) + 1 }, (_, i) => i * unit)
        const rows = [
          { key: 0, name: t('fdBefore'), middle: item.beforeMs },
          { key: 1, name: t('fdNow'), middle: item.afterMs },
        ] as const
        return (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={t('fdLoadLabel', { count: item.times.length })}
          >
            <rect x={x(0)} width={x(good) - x(0)} height={floor} rx="4" className="af-good" />
            <line x1={x(good)} x2={x(good)} y1="0" y2={floor} className="af-limit" />
            {ticks.map((ms) => (
              <text
                key={ms}
                x={x(ms)}
                y={height - 5}
                textAnchor={ms ? 'middle' : 'start'}
                className="af-text"
              >
                {(ms / 1000).toLocaleString(locale) + ' s'}
              </text>
            ))}
            {rows.map(({ key, name, middle }) => {
              const y = floor * (key ? 0.78 : 0.32)
              const placed: [number, number][] = []
              return (
                <g key={key}>
                  <text x={x(0) + 6} y={y - 24} className="af-text">
                    <tspan className="strong">{name}</tspan>
                    <tspan dx="6">{t('fdMiddle', { time: seconds(middle, locale) })}</tspan>
                  </text>
                  {item.times.map((pair, i) => {
                    const cx = x(pair[key])
                    let dy = 0
                    for (let n = 0; n < 5; n++) {
                      dy = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 6
                      if (!placed.some(([a, b]) => Math.hypot(a - cx, b - dy) < 6.5)) break
                    }
                    placed.push([cx, dy])
                    return (
                      <circle
                        key={i}
                        cx={cx}
                        cy={y + dy}
                        r="3.6"
                        className={'af-dot ' + rateVital(item.metric, pair[key])}
                        {...tip.target({
                          title: t('fdPageNumber', { number: i + 1 }),
                          rows: [
                            { label: t('fdBefore'), value: seconds(pair[0], locale) },
                            { label: t('fdNow'), value: seconds(pair[1], locale) },
                          ],
                        })}
                      />
                    )
                  })}
                </g>
              )
            })}
          </svg>
        )
      }}
    </ChartSpace>
  )
}

// What the homepage reaches on the left, the cut off pages on the right.
function IslandMap({
  item,
  height,
}: {
  item: Extract<AuditPriority, { kind: 'island' }>
  height: number
}) {
  const { t, locale } = usePage()
  const label = t('fdIslandLabel', { reached: item.reached, count: item.affected })
  return (
    <ChartSpace height={height}>
      {(width) => {
        const land = width * 0.4
        const y = height / 2 - 4
        const largest = Math.min(60, height / 2 - 26)
        const radius = Math.max(
          20,
          largest * Math.sqrt(item.affected / Math.max(item.reached, item.affected)),
        )
        const at = width * 0.74
        return (
          <svg width={width} height={height} role="img" aria-label={label}>
            <path
              d={`M0 6H${land - 22}C${land + 6} ${height * 0.22} ${land - 20} ${height * 0.44} ${land - 4} ${height * 0.6}C${land + 4} ${height * 0.78} ${land - 24} ${height - 8} ${land - 28} ${height - 8}H0Z`}
              className="af-land"
            />
            <text x="14" y={y} className="af-text strong big">
              {item.reached.toLocaleString(locale)}
            </text>
            <text x="14" y={y + 18} className="af-text">
              {t('fdReachable')}
            </text>
            <line x1={land} x2={at - radius - 6} y1={y} y2={y} className="af-gap" />
            <circle cx={at} cy={y} r={radius} className="af-island" />
            <text x={at} y={y + 6} textAnchor="middle" className="af-text strong big">
              {item.affected.toLocaleString(locale)}
            </text>
            <text
              x={at}
              y={Math.min(height - 4, y + radius + 18)}
              textAnchor="middle"
              className="af-text"
            >
              {t('fdNoWay')}
            </text>
          </svg>
        )
      }}
    </ChartSpace>
  )
}

const folderName = (folder: string, t: ReturnType<typeof usePage>['t']) =>
  folder === '/' ? t('fdNoFolder') : folder

export function evidenceTitle(item: AuditPriority, t: ReturnType<typeof usePage>['t']) {
  switch (item.kind) {
    case 'menu':
      return t('fdWayTitle')
    case 'loading':
      return t(item.metric === 'ttfb' ? 'fdResponseTitle' : 'fdContentTitle', {
        device: t(item.device === 'desktop' ? 'dvDesktop' : 'dvMobile'),
      })
    case 'duplicate':
      return t('fdPairTitle')
    case 'island':
      return t('fdIslandTitle')
    case 'index':
    case 'rule':
      return t(item.clicks ? 'fdClicksPerPage' : 'fdAreasTitle')
  }
}

// One picture per finding, drawn only from what the crawl and Search Console know.
export function Evidence({ item, height }: { item: AuditPriority; height: number }) {
  const { t } = usePage()
  if (item.kind === 'menu') return <PathSteps item={item} height={height} />
  if (item.kind === 'loading') return <LoadDots item={item} height={height} />
  if (item.kind === 'island') return <IslandMap item={item} height={height} />
  if (item.kind === 'duplicate')
    return (
      <NamedBars
        height={height}
        label={t('fdPairTitle')}
        rows={item.pages
          .slice(0, 4)
          .map((page) => ({ key: page.urlId, label: pageAddress(page), value: page.impressions ?? 0 }))}
      />
    )
  if (item.clicks) {
    if (item.spread.length > 5) return <ClickColumns item={item} height={height} />
    const known = item.pages.filter((page) => page.clicks !== null).slice(0, 5)
    return (
      <NamedBars
        height={height}
        label={t('auSearchClicks')}
        rows={known.map((page) => ({ key: page.urlId, label: pageAddress(page), value: page.clicks! }))}
      />
    )
  }
  if (item.kind === 'rule' && item.areas.length)
    return (
      <NamedBars
        height={height}
        label={t('fdAffectedPages')}
        rows={item.areas.map(({ folder, pages }) => ({
          key: folder,
          label: folderName(folder, t),
          value: pages,
        }))}
      />
    )
  return (
    <ChartFrame minHeight={height} className="af-space">
      {null}
    </ChartFrame>
  )
}
