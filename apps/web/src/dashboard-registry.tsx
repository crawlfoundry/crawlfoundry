import { useState } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { usePage, type Route } from './context.ts'
import type { Label } from './messages.ts'
import type { ClientRow } from './customers-data.ts'
import type { Block } from './dashboard-blocks.ts'
import { BlockAction } from './dashboard-clients.tsx'
import type { Source, State, Website } from './dashboard-data.ts'
import { services, serviceLabel, type Service } from './dashboard-services.ts'
import {
  Change,
  JobTag,
  PeriodMarks,
  Spark,
  columnLabels,
  formatValue,
  periodCaption,
  stateTitle,
} from './dashboard-metrics.tsx'

const destinations = {
  audit: '/audit',
  rankings: '/rankings',
  content: '/content',
  visibility: '/ki/tracking',
  backlinks: '/backlinks',
  reports: '/berichte',
} as const satisfies Record<Service, Route>
export const icons: Record<Service, SymbolName> = {
  audit: 'audit',
  rankings: 'trend',
  content: 'pages',
  visibility: 'bot',
  backlinks: 'link',
  reports: 'chart',
}
// The fixed colour of each figure (data-viz). Tools without one stay neutral.
export const serviceViz: Record<Service, string> = {
  audit: 'audit',
  rankings: 'rankings',
  content: 'neutral',
  visibility: 'ai',
  backlinks: 'backlinks',
  reports: 'neutral',
}
type ShowJobs = (row: Website, state?: State, service?: Service) => void

function ServiceCell({
  row,
  service,
  filter,
  jobs,
  states,
}: {
  row: Website
  service: Service
  filter: string | undefined
  jobs: ShowJobs
  states: State[]
}) {
  const { t, openSite } = usePage()
  const site = row.site
  if (site && service !== 'audit') {
    const module = service === 'rankings' ? 'keywords' : service
    if (filter || !site.modules?.includes(module)) return '–'
    return (
      <Button
        variant="link"
        className="db-service"
        aria-label={t('dbOpenTool', { service: t(serviceLabel(service)), domain: row.domain })}
        onClick={() => openSite(site, destinations[service])}
      >
        <Icon name={icons[service]} />
        {t('dbOpen')}
      </Button>
    )
  }
  const count = (state: State) => (site && (!filter || state === filter) ? siteCount(row, state) : 0)
  const state = states.find((s) => count(s) > 0)
  if (!state)
    return site ? (
      <Button variant="link" className="db-service" onClick={() => openSite(site, '/audit')}>
        {t('goAudit')}
      </Button>
    ) : (
      '–'
    )
  const extra = states.reduce((n, s) => n + count(s), 0) - 1
  return (
    <Button
      variant="link"
      className="db-tag-link"
      title={row.domain + ' · ' + t(serviceLabel(service))}
      onClick={() => jobs(row, filter ? state : undefined, service)}
    >
      <JobTag state={state} extra={extra} />
    </Button>
  )
}

function siteCount(row: Website, status: State) {
  return row.counts[status] ?? 0
}

function ReadingCell({ row, source, index }: { row: Website; source: 'b' | 'g'; index: number }) {
  const { t, locale } = usePage()
  const item = row[source]
  if (!item) {
    const disabled =
      row.site?.modules?.includes(source === 'b' ? 'monitoring' : 'googleSearch') === false
    return index === 0 ? (
      <span className="db-muted">
        {t(disabled ? 'dbHidden' : item === null ? 'noData' : 'docDisabled')}
      </span>
    ) : (
      '–'
    )
  }
  return (
    <>
      <span title={periodCaption(item, locale, t)}>
        {formatValue(source, index, item.values[index], locale)}
      </span>
      {index === 0 && <Change value={item.change} />}
      {index === 0 && <PeriodMarks period={item} stale={item.stale} />}
      {index === 1 && <Spark values={item.lines[1]} />}
    </>
  )
}

function SiteJobs({ row, states, jobs }: { row: Website; states: State[]; jobs: ShowJobs }) {
  const { t, openSite } = usePage()
  const state = states.find((s) => siteCount(row, s))
  // The job list knows single websites, so a client only shows its state.
  if ('client' in row) return state ? <JobTag state={state} /> : '–'
  const site = row.site
  if (!state)
    return site ? (
      <Button className="db-audit" variant="link" onClick={() => openSite(site, '/audit')}>
        {t('goAudit')}
      </Button>
    ) : (
      '–'
    )
  return (
    <Button
      variant="link"
      className="db-tag-link"
      title={t('dbSiteJobs', { domain: row.domain })}
      onClick={() => jobs(row)}
    >
      <JobTag state={state} />
    </Button>
  )
}

type Sort = { index: number; desc: boolean }
export function WebsiteGrid({
  blocks,
  note,
  source,
  states,
  matrix,
  status,
  jobs,
  searching,
}: {
  blocks: Block[]
  // The client and organization of a website the blocks do not name.
  note: (row: Website) => string
  source: Source
  states: State[]
  matrix: boolean
  status: string | undefined
  jobs: ShowJobs
  searching: boolean
}) {
  const { t, openSite, locale, go, href, search } = usePage()
  const [sort, setSort] = useState<Sort>()
  const columns: Label[] = matrix
    ? services.map(serviceLabel)
    : source === 'a'
      ? states.map((s) => stateTitle(s, true))
      : [...columnLabels(source), 'jobs']
  const target = (row: ClientRow) => ({ org: row.org, kunde: row.id, zeit: search.zeit })
  // Every live row carries its website, a client its own page.
  const open = (row: Website | ClientRow) =>
    'client' in row ? go('/org/kunden', target(row)) : row.site && openSite(row.site)
  function compare(a: Website, b: Website) {
    if (!sort) return 0
    const direction = sort.desc ? -1 : 1
    if (sort.index < 0) return a.domain.localeCompare(b.domain, locale, { numeric: true }) * direction
    const status = states[sort.index]
    const value = (row: Website) =>
      source === 'a' ? (status ? siteCount(row, status) : null) : row[source]?.values[sort.index]
    const x = value(a),
      y = value(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (x - y) * direction
  }
  function cell(row: Website, index: number) {
    const service = services[index]
    if (matrix && service)
      return <ServiceCell row={row} service={service} filter={status} jobs={jobs} states={states} />
    if (source === 'a') {
      const state = states[index]
      if (!state || !siteCount(row, state)) return '–'
      const n = siteCount(row, state)
      if ('client' in row) return n
      return (
        <Button
          variant="link"
          className="db-job-count"
          onClick={() => jobs(row, state)}
          aria-label={t('dbFilteredJobs', { domain: row.domain, state: t(stateTitle(state)), n })}
        >
          {n}
        </Button>
      )
    }
    return index === 4 ? (
      <SiteJobs row={row} states={states} jobs={jobs} />
    ) : (
      <ReadingCell row={row} source={source} index={index} />
    )
  }
  return (
    <div
      className={'db-grid' + (matrix ? ' db-matrix' : '') + (source === 'a' ? ' db-counts' : '')}
      data-columns={columns.length}
      data-viz={source === 'g' ? 'search' : source === 'b' ? 'visitors' : 'neutral'}
    >
      <div className="db-row db-labels">
        {(['site', ...columns] as Label[]).map((label, i) => {
          if (i && (matrix || label === 'jobs')) return <span key={label}>{t(label)}</span>
          const index = i - 1
          const current = sort?.index === index
          return (
            <Button
              variant="link"
              key={label}
              onClick={() => setSort({ index, desc: current ? !sort.desc : index >= 0 })}
            >
              {t(label)}
              <Icon name={current ? (sort.desc ? 'down' : 'up') : 'switch'} />
            </Button>
          )
        })}
      </div>
      {blocks.map((block) => {
        const lines = (sort ? [...block.rows].sort(compare) : block.rows).map(line)
        if (block.title === undefined) return <div key={block.id}>{lines}</div>
        return (
          <div className="db-block" key={block.id}>
            <details open className="db-group" key={String(searching)}>
              <summary>
                <Icon name="next" />
                {block.title}
                <span>{block.rows.length}</span>
              </summary>
              {lines}
            </details>
            {block.lead && (
              <div className="db-block-tools">
                <BlockAction lead={block.lead} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
  function line(row: Website | ClientRow) {
    const client = 'client' in row
    const sub = client
      ? row.websites
        ? t('siteCount', { count: row.websites })
        : t('dbNoClientSite')
      : note(row)
    return (
      <div key={row.id} className={client ? 'db-row db-client' : 'db-row'}>
        <Button
          className="db-site"
          variant="link"
          title={row.domain}
          href={client ? href('/org/kunden', target(row)) : undefined}
          onClick={() => open(row)}
        >
          <span className="db-monogram" aria-hidden="true" data-viz="neutral">
            {client ? <Icon name="folder" /> : row.domain[0]?.toUpperCase()}
          </span>
          <strong>
            {row.site?.displayName && <span>{row.site.displayName}</span>}
            <bdi>{row.domain}</bdi>
            {sub && <small className="sub">{sub}</small>}
          </strong>
        </Button>
        {columns.map((label, i) => (
          <div className="db-cell" key={label}>
            <span className="db-cell-label">{t(label)}</span>
            {client && !row.websites ? '–' : cell(row, i)}
          </div>
        ))}
        <Button
          className="db-more"
          variant="link"
          icon="next"
          aria-label={t('dbView', { domain: row.domain })}
          onClick={() => open(row)}
        />
      </div>
    )
  }
}
