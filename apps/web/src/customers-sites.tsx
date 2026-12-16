import { useState } from 'react'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { Badge, Button, Icon, Panel, SiteMark, Table } from '@crawlfoundry/ui'
import { displayDate, jobCount, statusTone, underway } from './context.ts'
import { auditSource } from './first-audit.tsx'
import { Pages } from './documents.tsx'
import { customerLabels, pageSize, siteWindow, type SiteRow, type Sort } from './customers-data.ts'
import { fields, heading, MetricTabs, Metric, type Board } from './customers-metrics.tsx'
import type { Source } from './dashboard-data.ts'
import { periodCaption } from './dashboard-metrics.tsx'
import type { OrganizationPage } from './organization-context.ts'

function openReport(page: OrganizationPage, site: WorkspaceOverview, source: Exclude<Source, 'a'>) {
  const zeit = page.search.zeit
  page.openSite(site, '/uebersicht', {
    tab: source === 'b' ? 'besucher' : 'google',
    zeit: zeit === 'all' ? undefined : zeit,
  })
}
export function openJobs(page: OrganizationPage, site: WorkspaceOverview) {
  page.go('/dashboard', { ansicht: 'jobs', org: site.organizationId, filter: site.workspaceId })
}
export function SiteButton({ page, site }: { page: OrganizationPage; site: WorkspaceOverview }) {
  return (
    <Button variant="link" className="site-link cu-name" onClick={() => page.openSite(site)}>
      <SiteMark domain={site.domain} />
      <span className="cell-label">
        <strong>
          <bdi>{site.displayName || site.domain}</bdi>
        </strong>
        {site.displayName && site.displayName !== site.domain && (
          <bdi className="sub">{site.domain}</bdi>
        )}
      </span>
    </Button>
  )
}

type Detail = { board: Board; row: SiteRow }
function Status({
  board: {
    page: { t },
    source,
    example,
  },
  row,
}: Detail) {
  if (example && source === 'a')
    return row.jobs.attention ? (
      <Badge tone="amber">{t('cuAttention')}</Badge>
    ) : row.jobs.active ? (
      <Badge tone="teal">{t('cuActive')}</Badge>
    ) : row.jobs.done ? (
      <Badge>{t('completed')}</Badge>
    ) : (
      <span className="sub">{t('cuNoJobs')}</span>
    )
  if (source === 'a') {
    const latest = row.jobs.latest
    return latest ? (
      <Badge tone={statusTone[latest.status]}>{t(latest.status)}</Badge>
    ) : (
      <span className="sub">{t('cuNoJobs')}</span>
    )
  }
  const reading = row[source]
  if (reading?.stale) return <Badge tone="amber">{t('dbOlder')}</Badge>
  if (reading && reading.values.every((v) => v === null))
    return <span className="sub">{t('cuMissing')}</span>
  if (!reading)
    return (
      <span className="sub">
        {t(
          row.site && !row.site.modules?.includes(source === 'g' ? 'googleSearch' : 'monitoring')
            ? 'cuUnavailable'
            : reading === null
              ? 'cuMissing'
              : 'cuDisconnected',
        )}
      </span>
    )
  if (source === 'g' && row.partial) return <Badge tone="amber">{t('cuPartial')}</Badge>
  if (row.jobs.attention) return <Badge tone="amber">{t('cuAttention')}</Badge>
  if (reading.change === null) return <span className="sub">{t('dbSaved')}</span>
  if (!reading.change) return <span className="sub">{t('cuStable')}</span>
  return (
    <Badge tone={reading.change > 0 ? 'teal' : 'amber'}>
      {t(reading.change > 0 ? 'cuUp' : 'cuDown')}
    </Badge>
  )
}

function Details({ board, row }: Detail) {
  const { source, page, visits } = board
  const { site } = row
  const reading = source === 'a' ? null : row[source]
  return (
    <div className="cu-details">
      <div className="cu-values">
        {fields(source, visits).map((index) => (
          <span key={index}>
            <span className="sub">{page.t(heading(source, visits, index))}</span>
            <Metric row={row} board={board} index={index} graph />
          </span>
        ))}
      </div>
      <div className="feature-row split">
        <span className="sub">
          {source === 'a' && row.jobs.latest
            ? displayDate(row.jobs.latest.createdAt, page.locale)
            : reading
              ? periodCaption(reading, page.locale, page.t)
              : null}
        </span>
        {site &&
          (source === 'a' ? (
            <Button variant="link" onClick={() => openJobs(page, site)}>
              {page.t('jobs')}
            </Button>
          ) : (
            site.modules?.includes(source === 'b' ? 'monitoring' : 'googleSearch') && (
              <Button variant="link" onClick={() => openReport(page, site, source)}>
                {page.t('cuMeasure')}
              </Button>
            )
          ))}
      </div>
    </div>
  )
}

type BoardRows = { start: number; board: Board; rows: SiteRow[]; label: (row: SiteRow) => string }
function SiteList({ start, board, rows, label }: BoardRows) {
  const { source, visits, page } = board
  const { t } = page
  const [sort, setSort] = useState<Sort>()
  const [hidden, hide] = useState<string[]>([])
  const [expanded, expand] = useState<string>()
  const keys = fields(source, visits)
  const groups = siteWindow(rows, source, page.locale, sort, start)
  function header(index: number, title: string) {
    const active = sort?.field === index
    return (
      <th
        scope="col"
        key={index}
        className={index === keys[0] ? 'cu-first' : ''}
        aria-sort={active ? (sort.down ? 'descending' : 'ascending') : undefined}
      >
        <Button
          variant="ghost"
          onClick={() => setSort({ field: index, down: active ? !sort.down : index >= 0 })}
        >
          {title}
          <Icon name={active ? (sort.down ? 'down' : 'up') : 'sort'} />
        </Button>
      </th>
    )
  }
  return (
    <Panel className="cu-table">
      <Table caption={t('cuMetrics')}>
        <thead>
          <tr>
            {header(-1, t('site'))}
            <th scope="col">{t('status')}</th>
            {keys.map((i) => header(i, t(heading(source, visits, i))))}
            <th scope="col">
              <span className="sr">{t('results')}</span>
            </th>
          </tr>
        </thead>
        {groups.map(({ group, items, total }) => {
          const first = items[0]
          if (!first) return null
          const folded = hidden.includes(group)
          return (
            <tbody key={group}>
              <tr className="cu-group">
                <th scope="rowgroup" colSpan={keys.length + 3}>
                  <Button
                    variant="ghost"
                    icon={folded ? 'right' : 'down'}
                    aria-expanded={!folded}
                    onClick={() => hide(folded ? hidden.filter((x) => x !== group) : [...hidden, group])}
                  >
                    <bdi>{label(first)}</bdi>
                    <small>{total}</small>
                  </Button>
                </th>
              </tr>
              {!folded &&
                items.map((row) => (
                  <SiteLine
                    key={row.id}
                    board={board}
                    row={row}
                    open={expanded === row.id}
                    toggle={() => expand(expanded === row.id ? undefined : row.id)}
                  />
                ))}
            </tbody>
          )
        })}
      </Table>
    </Panel>
  )
}
function SiteName({ board: { page }, row }: Detail) {
  const { site } = row
  if (!site)
    return (
      <span className="cu-name">
        <SiteMark domain={row.domain} />
        <bdi>{row.domain}</bdi>
      </span>
    )
  const source = auditSource(site)
  const name = <SiteButton page={page} site={site} />
  if (!source || !site.canStart || site.latest || jobCount(site, underway)) return name
  const { t } = page
  return (
    <div className="fa-row">
      {name}
      {site.origin && !site.httpReady ? (
        <span className="sub">
          {t(source === 'httpsSource' ? 'faHttpsUnavailable' : 'faUnavailable')}
        </span>
      ) : (
        <div className="fa-entry">
          <Button
            className="fa-first"
            variant="link"
            aria-label={t('faOpen', { domain: site.domain, source: t(source) })}
            onClick={() => page.openSite(site, '/audit')}
          >
            {t('faFirst')}
            <Icon name="right" />
          </Button>
          <span className="sub" aria-hidden="true">
            {t(source)}
          </span>
        </div>
      )}
    </div>
  )
}

function SiteLine({ board, row, open, toggle }: Detail & { open: boolean; toggle: () => void }) {
  const { source, page, visits } = board
  const keys = fields(source, visits)
  return (
    <>
      <tr>
        <th scope="row">
          <SiteName board={board} row={row} />
          <span className="cu-mobile">
            <Status board={board} row={row} />
          </span>
        </th>
        <td>
          <Status board={board} row={row} />
        </td>
        {source !== 'a' &&
        !row[source] &&
        row.site?.modules?.includes(source === 'b' ? 'monitoring' : 'googleSearch') ? (
          <td className="cu-first cu-report" colSpan={keys.length}>
            <Button variant="link" onClick={() => row.site && openReport(page, row.site, source)}>
              {page.t('cuMeasure')}
              <Icon name="right" />
            </Button>
          </td>
        ) : (
          keys.map((index, i) => (
            <td key={index} className={i === 0 ? 'cu-first' : ''}>
              <Metric row={row} board={board} index={index} graph />
            </td>
          ))
        )}
        <td>
          <Button
            variant="ghost"
            icon={open ? 'up' : 'down'}
            aria-label={page.t('cuDetail', { domain: row.domain })}
            aria-expanded={open}
            onClick={toggle}
          />
        </td>
      </tr>
      {open && (
        <tr className="cu-expanded">
          <td colSpan={keys.length + 3}>
            <Details board={board} row={row} />
          </td>
        </tr>
      )}
    </>
  )
}

export function Views({
  page: { t },
  cards,
  choose,
}: {
  page: OrganizationPage
  cards: boolean
  choose: (cards: boolean) => void
}) {
  return (
    <div className="segment" role="group" aria-label={t('cuDisplay')}>
      <Button
        variant="ghost"
        icon="list"
        active={!cards}
        aria-pressed={!cards}
        aria-label={t('cuList')}
        title={t('cuList')}
        onClick={() => choose(false)}
      >
        <span className="cu-view-name">{t('cuList')}</span>
      </Button>
      <Button
        variant="ghost"
        icon="grid"
        active={cards}
        aria-pressed={cards}
        aria-label={t('cuCards')}
        title={t('cuCards')}
        onClick={() => choose(true)}
      >
        <span className="cu-view-name">{t('cuCards')}</span>
      </Button>
    </div>
  )
}

export function SiteOverview({
  board,
  rows,
  cards,
  select,
}: {
  board: Board
  rows: SiteRow[]
  cards: boolean
  select: (source: Source) => void
}) {
  const { page } = board
  const current = board.example ? 1 : Math.min(page.search.page ?? 1, Math.ceil(rows.length / pageSize))
  const start = (current - 1) * pageSize
  // Keep the new site in view even when its customer group spans multiple pages.
  const selected = page.search.site
    ? rows.find((row) => row.site?.workspaceId === page.search.site)
    : undefined
  const ordered =
    selected?.site?.offline && !selected.site.latest
      ? [selected, ...rows.filter((row) => row !== selected)]
      : rows
  const name = customerLabels(page.view.customers)
  const label = (row: SiteRow) =>
    row.example?.group ?? (row.customer ? name(row.customer) : board.page.t('cuUnassigned'))
  return (
    <>
      <MetricTabs board={board} rows={rows} select={select} />
      {cards ? (
        <div className="cu-grid">
          {ordered.slice(start, start + pageSize).map((row) => (
            <Panel key={row.id} className="cu-card">
              <div className="feature-row split">
                <SiteName board={board} row={row} />
                <Status row={row} board={board} />
              </div>
              <bdi className="sub">{label(row)}</bdi>
              <Details board={board} row={row} />
            </Panel>
          ))}
        </div>
      ) : (
        <SiteList board={board} start={start} rows={ordered} label={label} key={board.source} />
      )}
      {rows.length > pageSize && (
        <Pages
          page={current}
          total={rows.length}
          limit={pageSize}
          change={(next) =>
            page.go(page.path, {
              ...page.search,
              org: page.view.organization.organizationId,
              page: next,
            })
          }
        />
      )}
    </>
  )
}
