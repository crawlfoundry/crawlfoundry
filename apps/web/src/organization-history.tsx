import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ActivityFilter, type ActivityRow, type TimelineCursor } from '@crawlfoundry/contracts/activity'
import {
  Button,
  DataTable,
  Field,
  PageHeader,
  EmptyState,
  GhostTable,
  Notice,
  Panel,
  Select,
  type Column,
} from '@crawlfoundry/ui'
import { displayDate } from './context.ts'
import { websites } from './customers-data.ts'
import { activityLabel, detail, exportActivity } from './organization-activity.ts'
import type { OrganizationPage } from './organization-context.ts'
import { orgApi } from './organization-api.ts'
import { ResultPanel } from './feature-state.tsx'
import { RequestError } from './api.ts'

const filters = {
  all: 'orgLogAll',
  organization: 'orgLogChanges',
  audit: 'orgLogRun',
  work: 'orgLogWork',
  keywords: 'koHistory',
} as const

export function OrganizationHistory(page: OrganizationPage) {
  const { t, view, data, generation, search, locale, go, feed, href } = page
  const o = view.organization
  const org = o.organizationId
  const rows = websites(view, data.sites)
  const sites = new Map(rows.map(({ site }) => [site.workspaceId, site]))
  const selected = rows.find(({ site }) => site.workspaceId === search.filter)?.site
  const inaccessible = !!search.filter && !selected
  const category = ActivityFilter.safeParse(search.status).data ?? 'all'
  const [text, change] = useState('')
  const [term, filter] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => filter(text.trim()), 250)
    return () => clearTimeout(timer)
  }, [text])
  const request = { category, workspaceId: selected?.workspaceId, term: term || undefined }
  const history = useInfiniteQuery({
    queryKey: ['org-timeline', generation, org, o.accessRevision, data.directory?.moduleStamp, request],
    enabled: !inaccessible,
    initialPageParam: undefined as TimelineCursor | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const result = await orgApi(data.identity.session, o).timeline(
        { ...request, before: pageParam },
        signal,
      )
      if (
        result.organizationId !== org ||
        result.rows.some(
          (row) =>
            (row.workspaceId !== null && !sites.has(row.workspaceId)) ||
            (selected && row.workspaceId !== selected.workspaceId),
        )
      )
        throw new RequestError('proxy')
      return result
    },
    getNextPageParam: ({ rows, more }) => {
      const last = rows.at(-1)
      if (!more || !last) return undefined
      const { id, kind, at, workspaceId } = last
      return { id, kind, at, workspaceId }
    },
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
  })
  const { refetch } = history
  const revision = JSON.stringify([
    o.revision,
    rows.map(({ site }) => [site.workspaceId, site.revision]),
  ])
  const lastRevision = useRef(revision)
  useEffect(() => {
    if (lastRevision.current === revision) return
    lastRevision.current = revision
    if (!inaccessible) refetch().catch(feed.fail)
  }, [inaccessible, revision, refetch, feed])
  const narrow = (status: string, filter: string | undefined) =>
    go(
      '/org/aktivitaet',
      { org, status: status === 'all' ? undefined : status, filter: filter || undefined },
      true,
    )
  const clear = () => {
    change('')
    filter('')
    narrow('all', undefined)
  }
  const reset = <Button onClick={clear}>{t('clearFilters')}</Button>
  if (inaccessible) return <Notice icon="shield" title={t('notAvailable')} action={reset} />
  async function download(button: HTMLButtonElement) {
    // Reauthorize the loaded pages. A removed row must never be copied from cache.
    const fresh = await refetch()
    const active = feed.getSnapshot()
    if (
      !fresh.isSuccess ||
      !button.isConnected ||
      active.generation !== generation ||
      active.phase !== 'ready'
    )
      return
    const entries = fresh.data.pages.flatMap((p) => p.rows)
    if (entries.length) exportActivity(page, entries)
  }

  function event(row: ActivityRow) {
    const label = activityLabel(t, row)
    const site = row.workspaceId ? sites.get(row.workspaceId) : undefined
    const context = { from: 'activity' as const, status: search.status, filter: search.filter }
    const address =
      site && row.kind === 'audit'
        ? href('/lauf', { ...context, job: row.id, site: site.workspaceId })
        : site && (row.kind === 'task' || row.kind === 'decision')
          ? href('/action', { ...context, task: row.id, site: site.workspaceId })
          : undefined
    const open =
      site && row.kind === 'audit'
        ? () => page.openSite(site, '/lauf', { ...context, job: row.id })
        : site && (row.kind === 'task' || row.kind === 'decision')
          ? () => page.openSite(site, '/action', { ...context, task: row.id })
          : undefined
    return (
      <div className="org-change">
        {open ? (
          <Button variant="link" href={address} onClick={open}>
            {label}
          </Button>
        ) : (
          <span>{label}</span>
        )}
        {row.kind === 'organization' && row.target && row.target !== site?.domain && (
          <span className="sub">{row.target}</span>
        )}
        <span className="org-log-mobile sub">
          {[site?.domain, row.actor].filter(Boolean).join(' · ')}
        </span>
        {row.kind === 'organization' && (row.before || row.after) && (
          <details>
            <summary>{t('orgEventLabel')}</summary>
            <dl>
              <dt>{t('orgChangedFrom')}</dt>
              <dd>{detail(page, row, row.before)}</dd>
              <dt>{t('orgChangedTo')}</dt>
              <dd>{detail(page, row, row.after)}</dd>
            </dl>
          </details>
        )}
      </div>
    )
  }
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short' })
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' })
  function timestamp(at: number) {
    const stamp = new Date(at)
    const full = displayDate(at, locale)
    const text =
      stamp.toDateString() === today.toDateString()
        ? t('dbToday', { time: clock.format(stamp) })
        : stamp.toDateString() === yesterday.toDateString()
          ? t('dbYesterday') + ', ' + clock.format(stamp)
          : stamp.getFullYear() === today.getFullYear()
            ? date.format(stamp)
            : stamp.toLocaleDateString(locale)
    return (
      <time dateTime={stamp.toISOString()} title={full} aria-label={full}>
        {text}
      </time>
    )
  }
  const columns: Column<ActivityRow>[] = [
    { id: 'event', title: t('orgLogEvent'), mobile: true, display: event },
    {
      id: 'website',
      title: t('orgWorkspace'),
      display: (row) => {
        const site = row.workspaceId ? sites.get(row.workspaceId) : undefined
        return site ? (
          <Button
            variant="link"
            href={href('/uebersicht', { site: site.workspaceId })}
            onClick={() => page.openSite(site)}
          >
            {site.domain}
          </Button>
        ) : (
          '–'
        )
      },
    },
    { id: 'actor', title: t('orgLogWho'), display: (row) => row.actor ?? t('orgLogActorUnknown') },
    {
      id: 'time',
      title: t('orgLogAt'),
      mobile: true,
      numeric: true,
      display: (r) => timestamp(r.at),
    },
  ]
  const filtered = category !== 'all' || selected || term
  return (
    <div className="stack">
      <PageHeader title={t('orgActivity')} />
      <Panel className="table-panel org-history">
        <div className="toolbar">
          <Select
            label={t('orgLogGroup')}
            value={category}
            options={ActivityFilter.options.map((value) => ({ value, label: t(filters[value]) }))}
            change={(value) => narrow(value, search.filter)}
          />
          <Select
            label={t('filterSite')}
            value={selected?.workspaceId ?? ''}
            options={[
              { value: '', label: t('allSites') },
              ...rows.map(({ site }) => ({ value: site.workspaceId, label: site.domain })),
            ]}
            change={(value) => narrow(category, value)}
          />
          <Field
            label={t('orgLogTerm')}
            value={text}
            autoComplete="off"
            maxLength={100}
            change={change}
          />
          <Button
            key={JSON.stringify(request)}
            variant="ghost"
            icon="download"
            title={t('orgLogExport')}
            aria-label={t('orgLogExport')}
            disabled={
              history.isFetching ||
              history.isError ||
              !history.data?.pages[0]?.rows.length ||
              term !== text.trim()
            }
            onClick={(e) => {
              download(e.currentTarget).catch(feed.fail)
            }}
          >
            CSV
          </Button>
        </div>
        <ResultPanel query={history}>
          {(result) => {
            const entries = result.pages.flatMap((p) => p.rows)
            return (
              <>
                <DataTable
                  columns={columns}
                  rows={entries}
                  caption={t('orgActivity')}
                  identify={(r) => [r.kind, r.workspaceId, r.id].join('/')}
                  empty={
                    filtered ? (
                      <Notice icon="history" title={t('noHits')} action={reset} />
                    ) : (
                      <EmptyState
                        state="empty"
                        height={360}
                        backdrop={
                          <GhostTable
                            label={t('orgActivity')}
                            columns={[t('esColDate'), t('esColPerson'), t('esColAction'), t('sites')]}
                            rows={7}
                          />
                        }
                        title={t('orgHistoryEmpty')}
                        action={
                          <Button
                            variant="primary"
                            href={href('/org', { org })}
                            onClick={() => go('/org', { org })}
                          >
                            {t('orgAllSites')}
                          </Button>
                        }
                      />
                    )
                  }
                />
                {entries.length > 0 && (
                  <div className="toolbar org-log-footer">
                    <span className="sub" role="status">
                      {t('orgLogCount', {
                        shown: entries.length,
                        total: result.pages[0]?.total ?? entries.length,
                      })}
                    </span>
                    {entries.some((row) => row.kind === 'audit' || row.kind === 'keywords') && (
                      <span className="sub">{t('orgLogJobHint')}</span>
                    )}
                    {history.hasNextPage && (
                      <Button
                        variant="link"
                        disabled={history.isFetching}
                        onClick={() => {
                          history.fetchNextPage().catch(feed.fail)
                        }}
                      >
                        {t('orgLogMore')}
                      </Button>
                    )}
                  </div>
                )}
              </>
            )
          }}
        </ResultPanel>
      </Panel>
    </div>
  )
}
