import { useLayoutEffect, useRef } from 'react'
import { Button, Icon, Panel, type SymbolName, type Tone } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { anchorTypes, type profile, type linkQuality, type Evidence } from './backlinks-analysis.ts'
import type { Translate, Locale } from './messages.ts'

const anchors = {
  brand: 'blBrand',
  topic: 'blTopic',
  generic: 'blGeneric',
  url: 'blUrl',
  empty: 'blNoAnchor',
} as const

const leaders = { domain: 'blTopDomain', to: 'blTopPage', text: 'blTopText' } as const
type Activity = ReturnType<typeof profile>
type Quality = ReturnType<typeof linkQuality>

function monthName(month: string, locale: Locale, short = false) {
  if (month.length === 10) return formatDay(month, locale, !short)
  return new Date(month + '-01T00:00:00Z').toLocaleDateString(locale, {
    month: short ? 'short' : 'long',
    year: short ? '2-digit' : 'numeric',
    timeZone: 'UTC',
  })
}
export function evidenceLabel(filter: Evidence, t: Translate, locale: Locale) {
  if (filter.kind === 'highLoss') return t('blHighLoss')
  if (filter.kind === 'from') return t('blOnlySource')
  if (filter.kind === 'destination') return t('blOnlyTarget')
  if (filter.kind === 'authority')
    return filter.name + ' · 0–' + filter.max.toLocaleString(locale, { maximumSignificantDigits: 15 })
  if (filter.kind === 'anchor') return t(anchors[filter.type])
  if ('value' in filter)
    return t(
      filter.kind === 'domain'
        ? 'blOnlyReferrer'
        : filter.kind === 'text'
          ? 'blOnlyPhrase'
          : 'blOnlyTarget',
    )
  if (filter.month.length === 10)
    return t(filter.kind === 'first' ? 'blDayFirst' : 'blDayLost', {
      day: formatDay(filter.month, locale),
    })
  return t(filter.kind === 'first' ? 'blMonthFirst' : 'blMonthLost', {
    month: monthName(filter.month, locale),
  })
}

type Metric = 'active' | 'domains' | 'new' | 'lost'
export function Counts({
  quality,
  activity,
  partial,
  open,
}: {
  quality: Quality
  activity: Activity
  partial: boolean
  open: (key: Metric) => void
}) {
  const { t, locale } = useSessionPage()
  const items: [Metric, SymbolName, Tone, string, number][] = [
    ['active', 'link', 'teal', t('blActive'), quality.count],
    ['domains', 'globe', 'blue', t('blDomains'), quality.domains],
    ['new', 'up', 'teal', t('blFirst'), activity.first],
    ['lost', 'down', 'red', t('blLost'), activity.lost],
  ]
  return (
    <div className="feature-values bl-counts">
      {items.map(([id, icon, tone, label, value]) => (
        <Button key={id} variant="row" onClick={() => open(id)} disabled={!value}>
          <span className={'tile ' + tone}>
            <Icon name={icon} />
          </span>
          <span>
            <span className="sub">{label}</span>
            <strong>
              {!value && (partial || (id === 'new' && activity.undated))
                ? '–'
                : value.toLocaleString(locale)}
            </strong>
          </span>
        </Button>
      ))}
    </div>
  )
}

export function Profile({
  count,
  activity,
  period,
  open,
}: {
  count: number
  activity: Activity
  period: string
  open: (filter: Evidence) => void
}) {
  const { t, locale } = useSessionPage()
  const { months, anchors: mix, undated, start } = activity
  const scale = Math.max(0, ...months.flatMap((m) => [m.first, m.lost]))
  const timeline = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const chart = timeline.current
    if (chart) chart.scrollLeft = chart.scrollWidth
  }, [months])
  return (
    <div className="feature-pair bl-pair bl-profile">
      <Panel title={t('blMovement')} tools={<span className="sub">{period}</span>}>
        <div className="feature-pad stack compact">
          {scale ? (
            <>
              <div className="bl-key">
                <span>{t('blFirst')}</span>
                <span>{t('blLost')}</span>
              </div>
              <div className="bl-months" ref={timeline}>
                {months.map((m) => (
                  <div key={m.month}>
                    {(['first', 'lost'] as const).map((kind) => {
                      const value = m[kind]
                      const filter = { kind, month: m.month, start }
                      return (
                        <Button
                          variant="row"
                          key={kind}
                          className={'bl-column bl-' + kind}
                          disabled={!value}
                          aria-label={
                            evidenceLabel(filter, t, locale) +
                            ' · ' +
                            (value ? value.toLocaleString(locale) : '–')
                          }
                          onClick={() => open(filter)}
                        >
                          <span>{value ? value.toLocaleString(locale) : '–'}</span>
                          <svg width="20" height="40" viewBox="0 0 20 40" aria-hidden="true">
                            <rect width="20" height={(40 * value) / scale} rx="2" fill="currentColor" />
                          </svg>
                        </Button>
                      )
                    })}
                    <span className="sub">{monthName(m.month, locale, true).replace(/\s+/, '\n')}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p>{t('blNoMovement')}</p>
          )}
          <p className="sub">
            {scale > 0 && t('blMovementNote')} {undated > 0 && t('blNoFirst', { count: undated })}
          </p>
        </div>
      </Panel>
      <Panel title={t('blMix')}>
        <div className="feature-pad stack compact">
          <svg
            className="bl-stack"
            aria-hidden="true"
            viewBox={'0 0 ' + count + ' 1'}
            preserveAspectRatio="none"
          >
            {anchorTypes.map((kind, index) => (
              <rect
                key={kind}
                className={'bl-' + kind}
                width={mix[kind]}
                height={1}
                x={anchorTypes.slice(0, index).reduce((sum, type) => sum + mix[type], 0)}
              />
            ))}
          </svg>
          <div className="bl-types">
            {anchorTypes.map((type) => (
              <Button
                variant="row"
                className={'bl-' + type}
                key={type}
                disabled={!mix[type]}
                onClick={() => open({ kind: 'anchor', type })}
              >
                <span>{t(anchors[type])}</span>
                <span>{mix[type].toLocaleString(locale)}</span>
                <span className="sub">
                  {(mix[type] / count).toLocaleString(locale, {
                    style: 'percent',
                    maximumFractionDigits: 1,
                  })}
                </span>
              </Button>
            ))}
          </div>
          <p className="sub">{t('blClassify')}</p>
        </div>
      </Panel>
    </div>
  )
}

const attributeLabels = { follow: 'blFollow', nofollow: 'blNoFollow', unknown: 'blUnknown' } as const

export function LinkQuality({
  quality,
  open,
  attribute,
}: {
  quality: Quality
  open: (filter: Evidence) => void
  attribute: (value: keyof typeof attributeLabels) => void
}) {
  const { t, locale } = useSessionPage()
  if (!quality.count) return null
  const percent = (ratio: number) =>
    ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  return (
    <div className="feature-pair bl-pair">
      <Panel title={t('blAttributes')} tools={<span className="sub">{t('blActive')}</span>}>
        <div className="feature-pad stack compact">
          <div className="bl-bars">
            {(['follow', 'nofollow', 'unknown'] as const).map((kind) => (
              <Button key={kind} variant="row" disabled={!quality[kind]} onClick={() => attribute(kind)}>
                <strong>{t(attributeLabels[kind])}</strong>
                <progress max={quality.count} value={quality[kind]} aria-hidden="true" />
                <span>{quality[kind].toLocaleString(locale)}</span>
              </Button>
            ))}
          </div>
          <p className="sub">
            {quality.followShare === null
              ? t('blNoAttributes')
              : t('blShare', { value: percent(quality.followShare) })}
          </p>
        </div>
      </Panel>
      <Panel title={t('blConcentration')}>
        <div className="feature-list bl-leaders">
          {(['domain', 'to', 'text'] as const).map((kind) => {
            const group = quality.top[kind]
            return (
              group && (
                <Button variant="row" key={kind} onClick={() => open({ kind, value: group.key })}>
                  <span>
                    <span className="sub">{t(leaders[kind])}</span>
                    {group.key}
                    {kind === 'domain' && (
                      <span className="sub">
                        {t('blSourcePages', { count: new Set(group.links.map((row) => row.from)).size })}
                      </span>
                    )}
                  </span>
                  <strong>
                    {group.active.toLocaleString(locale)} · {percent(group.active / quality.count)}
                  </strong>
                </Button>
              )
            )
          })}
          <p className="feature-pad sub">
            {t(
              quality.count > 1 && (quality.top.domain?.active ?? 0) > quality.count / 2
                ? 'blReviewDomain'
                : 'blReviewPage',
            )}
          </p>
        </div>
      </Panel>
    </div>
  )
}
