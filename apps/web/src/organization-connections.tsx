import { useState } from 'react'
import { RefreshReports } from './report-refresh.tsx'
import { Button, DataTable, Field, Notice, Panel, Select } from '@crawlfoundry/ui'
import { displayDate } from './context.ts'
import { indicator, matches, websites, type MetricSource, type Website } from './customers-data.ts'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { sourceIssue, sourceName } from './source-info.tsx'

function status(row: Website, kind: MetricSource) {
  const values = indicator(row, kind)
  const detail = values?.management
  if (!row.site.modules?.includes(kind === 'g' ? 'googleSearch' : 'monitoring'))
    return { state: 'disabled', label: 'gcDisabled' } as const
  if (!values) return { state: 'missing' } as const
  let issue: Label | undefined
  if (detail?.restored) issue = 'gcPaused'
  else if (detail && !detail.permitted) issue = 'gcFix'
  else if (detail?.failure) issue = sourceIssue[detail.failure]
  else if (values.stale) issue = detail ? 'gcAwaitingReport' : 'scFailed'
  else if (detail?.provider === 'tracking' && !detail.receivedAt) issue = 'gcWaiting'
  else if (!values.fetchedAt) issue = 'gcNoSync'
  return {
    state: issue ? 'review' : 'linked',
    label: issue,
    detail,
    fetchedAt: values.fetchedAt,
  } as const
}

const amount = 20
export function WebsiteConnections({ page }: { page: OrganizationPage }) {
  const { t, view, data, locale, openSite, feed, href } = page
  const [text, search] = useState('')
  const [filter, select] = useState('')
  const [offset, move] = useState(0)
  const [requested, track] = useState<typeof data.identity>()
  const rows = websites(view, data.sites).map((row) => ({
    ...row,
    b: status(row, 'b'),
    g: status(row, 'g'),
  }))
  const filtered = rows.filter(
    ({ site, customer, b, g }) =>
      matches(text, site.domain, site.displayName, customer?.name) &&
      (filter === 'g' || filter === 'b'
        ? (filter === 'g' ? g : b).state === 'missing'
        : filter === 'review'
          ? b.state === 'review' || g.state === 'review'
          : true),
  )
  const current = Math.min(offset, Math.max(0, Math.ceil(filtered.length / amount) - 1))
  type Row = (typeof rows)[number]
  const cell = (row: Row, kind: MetricSource) => {
    const state = row[kind]
    const title = t(kind === 'g' ? 'googleSearch' : 'monitoring')
    const domain = row.site.domain
    if (state.state === 'disabled') return <span className="sub">{t(state.label)}</span>
    const details = state.state === 'missing' ? undefined : state.detail
    const name = details
      ? sourceName(t, details.provider)
      : t(state.state === 'missing' ? 'gcConfigure' : 'gcOpen')
    return (
      <div className="org-source-value">
        <Button
          variant="link"
          aria-label={name + ' · ' + title + ' · ' + domain}
          href={href('/uebersicht', {
            tab: kind === 'g' ? 'google' : 'besucher',
            site: row.site.workspaceId,
          })}
          onClick={() =>
            openSite(row.site, '/uebersicht', { tab: kind === 'g' ? 'google' : 'besucher' })
          }
        >
          {name}
        </Button>
        {state.state === 'review' && state.label && (
          <span className="sub org-source-warn">{t(state.label)}</span>
        )}
        {state.state !== 'missing' && state.fetchedAt !== null && (
          <span className="sub">{t('gcLastRead', { date: displayDate(state.fetchedAt, locale) })}</span>
        )}
        {details?.receivedAt && (
          <span className="sub">{t('gcSignal', { date: displayDate(details.receivedAt, locale) })}</span>
        )}
      </div>
    )
  }
  return (
    <Panel
      className="org-sources"
      title={t('gcOverview')}
      tools={
        <div className="feature-row">
          <RefreshReports
            page={page}
            sites={filtered.slice(current * amount, (current + 1) * amount).map((row) => row.site)}
          />
          <Button
            variant="ghost"
            icon="refresh"
            disabled={requested === data.identity}
            onClick={() => {
              track(data.identity)
              feed.refresh()
            }}
          >
            {t('gcReadStored')}
          </Button>
        </div>
      }
    >
      <div className="toolbar">
        <Field
          label={t('searchSites')}
          value={text}
          autoComplete="off"
          change={(v) => {
            search(v)
            move(0)
          }}
        />
        <Select
          label={t('gcFilter')}
          value={filter}
          options={[
            { value: '', label: t('allSites') },
            { value: 'g', label: t('gcMissingGsc') },
            { value: 'b', label: t('gcMissingVisitors') },
            { value: 'review', label: t('gcActionNeeded') },
          ]}
          change={(v) => {
            select(v)
            move(0)
          }}
        />
        <span className="sub" role="status">
          {t('gcUsage', { count: filtered.length, total: rows.length })}
          {requested && requested !== data.identity ? (
            <span className="sr">{t('gcUpdated')}</span>
          ) : null}
        </span>
      </div>
      <DataTable<Row>
        caption={t('gcOverview')}
        rows={filtered.slice(current * amount, (current + 1) * amount)}
        identify={(r) => r.site.workspaceId}
        columns={[
          {
            id: 'domain',
            mobile: true,
            title: t('orgWorkspace'),
            display: ({ site, customer }) => (
              <div className="org-source-value">
                <Button
                  variant="link"
                  aria-label={t('gcViewWebsite', { domain: site.domain })}
                  href={href('/einstellungen', { s: 'connections', site: site.workspaceId })}
                  onClick={() => openSite(site, '/einstellungen', { s: 'connections' })}
                >
                  {site.domain}
                </Button>
                {customer && <span className="sub">{customer.name}</span>}
              </div>
            ),
          },
          { id: 'traffic', mobile: true, title: t('monitoring'), display: (row) => cell(row, 'b') },
          { id: 'search', mobile: true, title: t('googleSearch'), display: (row) => cell(row, 'g') },
        ]}
        empty={
          <Notice
            title={t('noHits')}
            action={
              <Button
                onClick={() => {
                  select('')
                  search('')
                  move(0)
                }}
              >
                {t('clearFilters')}
              </Button>
            }
          />
        }
      />
      {filtered.length > amount && (
        <div className="toolbar">
          <Button icon="left" disabled={!current} onClick={() => move(current - 1)}>
            {t('orgPrevPage')}
          </Button>
          <span>{t('orgPageNumber', { number: current + 1 })}</span>
          <Button disabled={(current + 1) * amount >= filtered.length} onClick={() => move(current + 1)}>
            {t('orgNextPage')}
          </Button>
        </div>
      )}
    </Panel>
  )
}
