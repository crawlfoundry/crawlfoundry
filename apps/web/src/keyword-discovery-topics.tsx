import { useState, type ReactNode } from 'react'
import { Badge, Button, Panel, type Tone } from '@crawlfoundry/ui'
import type { Opportunity, Topic, Topics } from '@crawlfoundry/contracts/keyword-discovery'
import { ChartTip, Meter, useTip, type TipContent } from './audit-statistics-charts.tsx'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

const statusTone: Record<Opportunity['status'], Tone> = {
  high: 'teal',
  medium: 'amber',
  low: 'neutral',
  unmeasured: 'neutral',
}
export const statusLabels: Record<Opportunity['status'], Label> = {
  high: 'kdChanceHigh',
  medium: 'kdChanceMedium',
  low: 'kdChanceLow',
  unmeasured: 'kdChanceOpen',
}
export const nextLabels: Record<Opportunity['next'], Label> = {
  load_metrics: 'kdNextLoad',
  create_content: 'kdNextCreate',
  plan_content: 'kdNextPlan',
  optimize_page: 'kdNextOptimize',
  defend: 'kdNextDefend',
  monitor: 'kdNextMonitor',
}

const box = { width: 640, height: 260, left: 48, right: 16, top: 14, bottom: 34 }
// Volume on a log scale (topics range from tens to hundreds of thousands), difficulty linear.
function scales(topics: Topic[]) {
  const volumes = topics.map((t) => t.volume ?? 0).filter((v) => v > 0)
  const low = Math.floor(Math.log10(Math.max(1, Math.min(...volumes))))
  const high = Math.max(low + 1, Math.ceil(Math.log10(Math.max(10, ...volumes))))
  const count = Math.max(1, ...topics.map((t) => t.count))
  const width = box.width - box.left - box.right
  const height = box.height - box.top - box.bottom
  return {
    x: (difficulty: number) => box.left + (difficulty / 100) * width,
    y: (volume: number) =>
      box.top + height - ((Math.log10(Math.max(1, volume)) - low) / (high - low)) * height,
    r: (n: number) => 5 + 15 * Math.sqrt(n / count),
    ticks: Array.from({ length: high - low + 1 }, (_, i) => 10 ** (low + i)),
  }
}

// Topics by opportunity: volume against difficulty with the ranking beside it.
// Hover or focus explains a topic, a click filters the table below.
export function TopicMap({
  topics,
  load,
}: {
  topics: Topics
  // The metrics button when topics have no volume yet.
  load: ReactNode
}) {
  const { t, locale, search, go, path } = usePage()
  const tip = useTip()
  const [hover, setHover] = useState<string>()
  const ranked = [...topics.topics].sort(
    (a, b) => (b.opportunity.score ?? -1) - (a.opportunity.score ?? -1) || b.count - a.count,
  )
  const plotted = ranked.filter((topic) => topic.volume !== null && topic.difficulty !== null)
  const scale = scales(plotted)
  const selected = search.kwTopic
  const pick = (id: string) =>
    go(path, { ...search, kwTopic: selected === id ? undefined : id, page: undefined })
  const number = (value: number) => value.toLocaleString(locale)
  const content = (topic: Topic): TipContent => ({
    title: topic.name,
    rows: [
      { label: t('kdTopicKeywords'), value: number(topic.count) },
      { label: t('kdVolume'), value: topic.volume === null ? '–' : number(topic.volume) },
      { label: t('kdDifficulty'), value: topic.difficulty === null ? '–' : number(topic.difficulty) },
      {
        label: t('kdChance'),
        value:
          (topic.opportunity.score === null ? '–' : String(topic.opportunity.score)) +
          ' · ' +
          t(statusLabels[topic.opportunity.status]),
        tone: statusTone[topic.opportunity.status],
      },
      { label: t('kdNext'), value: t(nextLabels[topic.opportunity.next]) },
    ],
  })
  const labelled = new Set(
    [...plotted]
      .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
      .slice(0, 4)
      .map((topic) => topic.id),
  )
  const current = topics.topics.find((topic) => topic.id === selected)
  const maxVolume = Math.max(1, ...ranked.map((topic) => topic.volume ?? 0))
  return (
    <Panel
      className="kd-topics"
      title={t('kdTopicsTitle')}
      tools={
        current && (
          <span className="kd-topic-pick">
            <Badge tone={statusTone[current.opportunity.status]}>
              {t('kdChanceLine', {
                score: current.opportunity.score ?? '–',
                status: t(statusLabels[current.opportunity.status]),
              })}
            </Badge>
            <span className="sub">
              {t('kdNext')}: {t(nextLabels[current.opportunity.next])} ·{' '}
              {t('kdParts', {
                volume: current.opportunity.parts.volume ?? '–',
                ease: current.opportunity.parts.ease ?? '–',
                position: current.opportunity.parts.position,
              })}
            </span>
            <Button variant="link" onClick={() => pick(current.id)}>
              {t('kdAllTopics')}
            </Button>
          </span>
        )
      }
    >
      <div className="kd-topics-body">
        <div className="kd-chart" ref={tip.host}>
          {plotted.length ? (
            <svg viewBox={`0 0 ${box.width} ${box.height}`} role="group" aria-label={t('kdTopicsChart')}>
              {scale.ticks.map((tick) => (
                <g key={tick} className="kd-grid">
                  <line x1={box.left} x2={box.width - box.right} y1={scale.y(tick)} y2={scale.y(tick)} />
                  <text className="kd-axis" x={box.left - 6} y={scale.y(tick) + 4} textAnchor="end">
                    {tick.toLocaleString(locale, { notation: 'compact' })}
                  </text>
                </g>
              ))}
              {[0, 30, 60, 100].map((tick) => (
                <text
                  key={tick}
                  className="kd-axis"
                  x={scale.x(tick)}
                  y={box.height - 14}
                  textAnchor="middle"
                >
                  {tick}
                </text>
              ))}
              <text className="kd-axis" x={box.width - box.right} y={box.height - 2} textAnchor="end">
                {t('kdDifficulty')} →
              </text>
              <text className="kd-axis" x={box.left} y={box.top - 2}>
                ↑ {t('kdVolume')}
              </text>
              {plotted.map((topic) => {
                const x = scale.x(topic.difficulty ?? 0)
                const y = scale.y(topic.volume ?? 1)
                const active = hover === topic.id || selected === topic.id
                const dim = !!selected && selected !== topic.id
                return (
                  <g
                    key={topic.id}
                    className={
                      'kd-bubble ' +
                      statusTone[topic.opportunity.status] +
                      (active ? ' active' : '') +
                      (dim ? ' dim' : '')
                    }
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected === topic.id}
                    aria-label={
                      topic.name +
                      ' · ' +
                      t('kdChanceLine', {
                        score: topic.opportunity.score ?? '–',
                        status: t(statusLabels[topic.opportunity.status]),
                      })
                    }
                    {...tip.target(content(topic))}
                    onPointerEnter={(event) => {
                      setHover(topic.id)
                      tip.showAt(content(topic), event.currentTarget)
                    }}
                    onPointerLeave={() => {
                      setHover(undefined)
                      tip.hide()
                    }}
                    onClick={() => pick(topic.id)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      pick(topic.id)
                    }}
                  >
                    <circle cx={x} cy={y} r={scale.r(topic.count)} />
                    {labelled.has(topic.id) && (
                      <text x={x + scale.r(topic.count) + 4} y={y + 4}>
                        {topic.name}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>
          ) : (
            <div className="kd-chart-empty">
              <strong>{t('kdTopicsNeedMetrics')}</strong>
              {load}
            </div>
          )}
          <ChartTip tip={tip} />
        </div>
        <ol className="kd-rank" aria-label={t('kdTopicsRank')}>
          {ranked.slice(0, 12).map((topic) => (
            <li key={topic.id}>
              <Button
                variant="ghost"
                aria-pressed={selected === topic.id}
                active={selected === topic.id}
                onPointerEnter={() => setHover(topic.id)}
                onPointerLeave={() => setHover(undefined)}
                onFocus={() => setHover(topic.id)}
                onBlur={() => setHover(undefined)}
                onClick={() => pick(topic.id)}
              >
                <i className={'kd-dot ' + statusTone[topic.opportunity.status]} aria-hidden="true" />
                <span className="kd-rank-name">{topic.name}</span>
                <span className="sub">{number(topic.count)}</span>
                <Meter value={topic.volume ?? 0} total={maxVolume} tone="neutral" />
                <span className="kd-rank-volume">
                  {topic.volume === null ? '–' : number(topic.volume)}
                </span>
                <b className="kd-rank-score">{topic.opportunity.score ?? '–'}</b>
              </Button>
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  )
}
