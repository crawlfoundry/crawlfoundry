import { Button, Icon } from '@crawlfoundry/ui'
import { OverviewTrends } from './overview-trend.tsx'
import { Spark } from './dashboard-metrics.tsx'
import { usePage, type Route, type Search } from './context.ts'
import type { Label, Locale } from './messages.ts'
import { overviewTiles, type Area, type OverviewData } from './overview-data.ts'
import { overviewMetrics, type Metric } from './overview-metrics.ts'
import { ProfileTile } from './overview-profile.tsx'

const areas = {
  monitoring: ['monitoring', 'ovAllVisitors', '/uebersicht', 'besucher'],
  googleSearch: ['googleSearch', 'ovAllSearch', '/uebersicht', 'google'],
  rankings: ['rankings', 'ovAllRankings', '/rankings'],
  audit: ['audit', 'goAudit', '/audit'],
  keywords: ['kwTotal', 'ovAllKeywords', '/datenbank'],
  competition: ['ovRivals', 'ovAllRivals', '/domains'],
  visibility: ['visibility', 'ovAllAI', '/uebersicht', 'ki'],
  backlinks: ['backlinks', 'ovAllLinks', '/backlinks'],
} as const satisfies Record<Area, [Label, Label, Route, Search['tab']?]>

function Delta({ value, percent = false }: { value: number | undefined; percent?: boolean }) {
  const { locale } = usePage()
  if (value == null) return null
  const rounded = Math.round(value * 10) / 10
  return (
    <span className={'ov-delta ' + (rounded > 0 ? 'ov-gain' : rounded < 0 ? 'ov-drop' : '')}>
      {!!rounded && <Icon name={rounded > 0 ? 'up' : 'down'} />}
      {rounded.toLocaleString(locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' })}
      {percent ? ' %' : ''}
    </span>
  )
}

function count(value: number | null, locale: Locale) {
  return value == null ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 1 })
}

function Indicator({ item, open }: { item: Metric; open: () => void }) {
  const { locale } = usePage()
  const number = count(item.value, locale)
  return (
    <Button className={'panel ov-metric ov-' + item.icon} onClick={open}>
      <span className="ov-label">
        <span>
          <Icon name={item.icon} />
        </span>
        {item.title}
      </span>
      <span className="ov-total">
        <strong>{number}</strong>
        {item.series && item.series.length > 1 && item.value != null && (
          <Spark values={item.series} area />
        )}
      </span>
      <span className="ov-compare">
        <Delta value={item.change} percent={!!item.percent} />
        <span>{item.source}</span>
      </span>
    </Button>
  )
}

export function OverviewCards({ data }: { data: OverviewData }) {
  const { site, t, locale, openSite } = usePage()
  const metrics = overviewMetrics(t, locale, site, data)
  const tiles = overviewTiles(t, locale, site, data)
  function show(area: Area) {
    const [, , route, tab] = areas[area]
    const report = area === 'audit' ? site.latest?.auditId : undefined
    // The backlinks tile shows the saved link list, so it opens that list.
    const links: Search = area === 'backlinks' ? { ansicht: 'bestand' } : {}
    openSite(site, route, tab ? { tab } : report ? { report } : links)
  }
  return (
    <div className="stack ov-board">
      <div className="ov-metrics">
        {metrics.map((item) => (
          <Indicator key={item.icon} item={item} open={() => show(item.area)} />
        ))}
      </div>
      <OverviewTrends data={data} />
      <div className="ov-tiles">
        {(Object.keys(areas) as Area[]).map((area) => {
          const tile = tiles[area]
          if (!tile) return null
          const [heading, cta] = areas[area]
          return (
            <section className="panel ov-tile" key={area} aria-label={t(heading)}>
              <div className="ov-tile-heading">
                <h2>{t(heading)}</h2>
                {typeof tile !== 'string' && tile.note && <span>{tile.note}</span>}
              </div>
              {typeof tile === 'string' ? (
                <p>{tile}</p>
              ) : (
                <>
                  <div className="ov-stat">
                    <strong>{count(tile.value, locale)}</strong>
                    <span>{tile.unit}</span>
                    <Delta value={tile.change} />
                  </div>
                  <ul>
                    {tile.rows.map(([label, value, dot], index) => (
                      <li key={index}>
                        {dot && <span aria-hidden="true" className={'ov-dot ov-' + dot} />}
                        <span className="ov-caption" title={label}>
                          {label}
                        </span>
                        <span>{typeof value === 'string' ? value : count(value, locale)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <Button variant="link" className="ov-link" onClick={() => show(area)}>
                {t(cta)}
                <Icon name="next" />
              </Button>
            </section>
          )
        })}
        {!data.sample && <ProfileTile />}
      </div>
    </div>
  )
}
