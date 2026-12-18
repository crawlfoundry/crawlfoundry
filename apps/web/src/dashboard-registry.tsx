import { useState } from 'react'
import { Button, Dialog, Icon, type SymbolName } from '@crawlfoundry/ui'
import { usePage, type Route } from './context.ts'
import type { Label } from './messages.ts'
import { groupsOf, type Source, type State, type Website } from './dashboard-data.ts'
import { services, serviceLabel, type SampleJob, type Service } from './dashboard-examples.ts'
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
  orders,
  filter,
  jobs,
  states,
}: {
  row: Website
  service: Service
  orders: SampleJob[]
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
  const matches = orders.filter((job) => job.service === service && (!filter || job.state === filter))
  const count = (state: State) =>
    site
      ? !filter || state === filter
        ? siteCount(row, state)
        : 0
      : matches.filter((job) => job.state === state).length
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
  const detail = matches.map((job) => t(job.title)).join(', ')
  return (
    <Button
      variant="link"
      className="db-tag-link"
      title={[row.domain, t(serviceLabel(service)), detail].filter(Boolean).join(' · ')}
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
  rows,
  source,
  states,
  matrix,
  status,
  orders,
  jobs,
  searching,
}: {
  rows: Website[]
  source: Source
  states: State[]
  matrix: boolean
  status: string | undefined
  orders: SampleJob[]
  jobs: ShowJobs
  searching: boolean
}) {
  const { t, openSite, locale } = usePage()
  const [sort, setSort] = useState<Sort>()
  const [detail, show] = useState<Website>()
  const columns: Label[] = matrix
    ? services.map(serviceLabel)
    : source === 'a'
      ? states.map((s) => stateTitle(s, true))
      : [...columnLabels(source), 'jobs']
  const open = (row: Website) => (row.site ? openSite(row.site) : show(row))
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
  function cell(row: Website, index: number, entries: SampleJob[]) {
    const service = services[index]
    if (matrix && service)
      return (
        <ServiceCell
          row={row}
          service={service}
          orders={entries}
          filter={status}
          jobs={jobs}
          states={states}
        />
      )
    if (source === 'a') {
      const state = states[index]
      if (!state || !siteCount(row, state)) return '–'
      const n = siteCount(row, state)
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
      {groupsOf(rows).map((group) => (
        <details open className="db-group" key={group.id + String(searching)}>
          <summary>
            <Icon name="next" />
            {group.name}
            <span>{group.rows.length}</span>
          </summary>
          {(sort ? group.rows.sort(compare) : group.rows).map((row) => {
            const entries = matrix ? orders.filter((o) => o.site === row) : []
            return (
              <div key={row.id} className="db-row">
                <Button className="db-site" variant="link" title={row.domain} onClick={() => open(row)}>
                  <span className="db-monogram" aria-hidden="true" data-viz="neutral">
                    {row.domain[0]?.toUpperCase()}
                  </span>
                  <strong>
                    {row.site?.displayName && <span>{row.site.displayName}</span>}
                    {row.domain}
                  </strong>
                </Button>
                {columns.map((label, i) => (
                  <div className="db-cell" key={label}>
                    <span className="db-cell-label">{t(label)}</span>
                    {cell(row, i, entries)}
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
          })}
        </details>
      ))}
      {detail && (
        <Dialog title={detail.domain} closeLabel={t('close')} close={() => show(undefined)}>
          <div className="stack">
            <p>
              {t('dbExamples')} · {detail.organization}
            </p>
            {(['b', 'g'] as const).map((key) => (
              <section key={key} className="stack compact">
                <h2>{t(key === 'b' ? 'msVisitors' : 'dbSearch')}</h2>
                {detail[key] ? (
                  <dl className="db-facts">
                    {columnLabels(key).map((name, i) => (
                      <div key={name}>
                        <dt>{t(name)}</dt>
                        <dd>{formatValue(key, i, detail[key]?.values[i], locale)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p>{t('docDisabled')}</p>
                )}
              </section>
            ))}
            <Button onClick={() => jobs(detail)}>{t('dbViewJobs')}</Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
