import type { ReactNode } from 'react'
import { BarValue, Button, Icon, ShareList } from '@crawlfoundry/ui'
import { usePage, type Route, type Search } from './context.ts'
import type { Label, Locale } from './messages.ts'
import type { Area, Tile } from './overview-data.ts'

export const areas = {
  monitoring: ['monitoring', 'ovAllVisitors', '/uebersicht', 'besucher'],
  googleSearch: ['googleSearch', 'ovAllSearch', '/uebersicht', 'google'],
  rankings: ['rankings', 'ovAllRankings', '/rankings'],
  audit: ['audit', 'goAudit', '/audit'],
  keywords: ['kwTotal', 'ovAllKeywords', '/datenbank'],
  competition: ['ovRivals', 'ovAllRivals', '/domains'],
  visibility: ['visibility', 'ovAllAI', '/uebersicht', 'ki'],
  backlinks: ['backlinks', 'ovAllLinks', '/backlinks'],
} as const satisfies Record<Area, [Label, Label, Route, Search['tab']?]>
const colors = {
  monitoring: 'visitors',
  googleSearch: 'search',
  rankings: 'rankings',
  audit: 'audit',
  keywords: 'rankings',
  competition: 'neutral',
  visibility: 'ai',
  backlinks: 'backlinks',
} as const satisfies Record<Area, string>
export const tint = (area: Area) => ({ 'data-viz': colors[area] })

export function Delta({
  value,
  percent = false,
}: {
  value: number | null | undefined
  percent?: boolean
}) {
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

export function count(value: number | null, locale: Locale) {
  return value == null ? '–' : value.toLocaleString(locale, { maximumFractionDigits: 1 })
}

// The frame every area shares: its name, a short note, the content and the way in.
export function AreaCard({
  area,
  note,
  tools,
  wide = false,
  children,
}: {
  area: Area
  note?: string | undefined
  tools?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  const { site, t, openSite } = usePage()
  const [heading, cta, route, tab] = areas[area]
  function show() {
    const report = area === 'audit' ? site.latest?.auditId : undefined
    // The backlinks tile shows the saved link list, so it opens that list.
    const links: Search = area === 'backlinks' && !tab ? { ansicht: 'bestand' } : {}
    openSite(site, route, tab ? { tab } : report ? { report } : links)
  }
  return (
    <section
      className={'panel ov-tile' + (wide ? ' ov-wide' : '')}
      aria-label={t(heading)}
      {...tint(area)}
    >
      <div className="ov-tile-heading">
        <h2>{t(heading)}</h2>
        {note && <span>{note}</span>}
        {tools}
      </div>
      {children}
      <Button variant="link" className="ov-link" onClick={show}>
        {t(cta)}
        <Icon name="next" />
      </Button>
    </section>
  )
}

export function Rows({ rows }: { rows: Tile['rows'] }) {
  const { locale } = usePage()
  return (
    <ul>
      {rows.map(([label, value, dot], index) => (
        <li key={index}>
          {dot && <span aria-hidden="true" className={'ov-dot ov-' + dot} />}
          <span className="ov-caption" title={label}>
            {label}
          </span>
          {value !== '' && <span>{typeof value === 'string' ? value : count(value, locale)}</span>}
        </li>
      ))}
    </ul>
  )
}

export function BarList({ title, rows }: NonNullable<Tile['list']>) {
  const { t, locale } = usePage()
  const max = Math.max(...rows.map(([, value]) => value))
  return (
    <div className="ov-list">
      <h3>{title}</h3>
      <ShareList
        caption={title}
        head={[t('ovName'), t('ovAmount')]}
        wide={[0]}
        rows={rows.map(([name, value], index) => ({
          id: String(index),
          name,
          title: name,
          cells: [<BarValue key="value" value={value} max={max} label={count(value, locale)} />],
        }))}
      />
    </div>
  )
}
