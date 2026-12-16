import { useEffect, useRef, useState } from 'react'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { UrlKind, UrlOrder } from '@crawlfoundry/contracts/reader'
import { Badge, Button, DataTable, Dialog, Field, Notice, Panel, Select } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { firstIssue, sitePath } from './content-data.ts'
import { contentKind, recommendation, type PageSearch } from './content-signals.ts'
import { Sources, useObservedPages, useSearchData, verifyRun } from './content-source.tsx'
import { usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'

const examples = [
  ['/magazin/gravelbike-test-2026/', 'ctGuide', 'ctCurrent', 'teal', 1960, 'ctNov12'],
  ['/leasing/rechner/', 'ctTool', 'ctCurrent', 'teal', 1310, 'ctNov28'],
  ['/werkstatt/inspektion/', 'ctService', 'ctFalling', 'red', 540, 'ctAug14'],
  ['/e-bikes/trekking/', 'ctCategory', 'description_missing', 'amber', 412, 'ctOct2'],
  ['/leasing/arbeitgeber/', 'ctGuide', 'ctCurrent', 'teal', 190, 'ctNov19'],
  ['', 'ctGuide', 'ctDraft', 'teal', null, 'ctYesterday'],
] as const

export function Examples() {
  const { t, locale, site, openSite } = usePage()
  const rows = examples.map(([path, kind, status, tone, clicks, date]) => ({
    path: path || t('ctExampleArticle'),
    kind: t(kind),
    status: t(status),
    tone,
    clicks: clicks?.toLocaleString(locale) ?? '–',
    date: t(date),
  }))
  return (
    <Panel className="ct-inventory ct-example">
      <div className="toolbar ct-toolbar">
        <span className="ct-chip">
          {t('ctAll')} <span>{rows.length}</span>
        </span>
        <span className="sub">{t('ctExample')}</span>
      </div>
      <DataTable
        rows={rows}
        identify={(row) => row.path}
        caption={t('ctExample')}
        empty={null}
        columns={[
          { id: 'name', title: t('ctContent'), mobile: true, display: (row) => <bdi>{row.path}</bdi> },
          {
            id: 'type',
            title: t('ctType'),
            mobile: true,
            display: (row) => (
              <>
                <span className="ct-kind">{row.kind}</span>
                <details className="ct-example-info">
                  <summary aria-label={row.kind + ' · ' + row.path}>{row.kind}</summary>
                  <span>{row.status}</span>
                  <span>
                    {t('ctClicks')} · {row.clicks}
                  </span>
                  <span>{row.date}</span>
                </details>
              </>
            ),
          },
          {
            id: 'state',
            title: t('ctStatus'),
            display: (row) => <Badge tone={row.tone}>{row.status}</Badge>,
          },
          { id: 'clicks', title: t('ctClicks'), display: (row) => row.clicks },
          { id: 'date', title: t('ctChanged'), numeric: true, display: (row) => row.date },
        ]}
      />
      <footer className="ct-empty">
        <span className="ct-empty-copy">{t('ctEmptyNote', { domain: site.domain })}</span>
        <span className="ct-short-copy">{t('ctEmpty')}</span>
        <Button variant="link" onClick={() => openSite(site, '/audit')}>
          {t('goAudit')}
        </Button>
      </footer>
    </Panel>
  )
}

function Finder({ summary, open }: { summary: AuditSummary; open: (id: UrlId) => void }) {
  const { site, t } = usePage()
  const { pages, status } = useObservedPages(summary)
  const [text, setText] = useState('')
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current?.querySelector('input')?.focus()
  }, [pages])
  if (!pages) return status
  const needle = text.trim().toLowerCase()
  const path = sitePath(text, site.domain, URL.canParse(text) ? site.origin : undefined)
  const exact = pages.find((item) => item.path === path)
  const matches = exact
    ? [exact]
    : URL.canParse(text)
      ? []
      : pages.filter((item) =>
          [item.path, item.facts?.title].some((s) => s?.toLowerCase().includes(needle)),
        )
  const first = matches[0]
  return (
    <form
      className="stack compact ct-finder"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault()
        if (first && matches.length === 1) open(first.urlId)
      }}
    >
      <p className="sub">{t('ctFindNote', { domain: site.domain })}</p>
      <Field label={t('ctFind')} value={text} change={setText} maxLength={1024} />
      <span className="sub" role="status">
        {t('ctFound', { count: matches.length })}
      </span>
      {matches.slice(0, 10).map((page) => (
        <Button key={page.urlId} variant="row" icon="document" onClick={() => open(page.urlId)}>
          <span>
            <bdi>{page.path}</bdi>
            {page.facts?.title && <span className="sub">{page.facts.title}</span>}
          </span>
        </Button>
      ))}
      {matches.length > 10 && <p className="sub">{t('ctNarrow')}</p>}
    </form>
  )
}

function Status({ page, reading }: { page: PageInsight; reading: PageSearch }) {
  const { t } = usePage()
  const issue = firstIssue(page.issues)
  const error = issue && ruleSeverity(issue) === 'error'
  const warning = reading.declining || reading.losingPosition
  const next = recommendation(page, reading)
  const review =
    next.reason === 'ctIsolated'
      ? 'ctNoInbound'
      : next.action === 'ctRefresh'
        ? 'ctCheckRead'
        : 'cleanPages'
  const state =
    issue === 'http_error' && page.status
      ? 'HTTP ' + page.status
      : t(issue ?? (reading.declining ? 'ctFalling' : reading.losingPosition ? 'ctLower' : review))
  return (
    <div className="ct-status">
      <Badge
        tone={
          error || (!issue && warning) ? 'red' : issue || next.action !== 'ctLeave' ? 'amber' : 'teal'
        }
      >
        {state}
        {page.issues.length > 1 && ' +' + (page.issues.length - 1)}
      </Badge>
      <span className="sub">{t(next.action)}</span>
    </div>
  )
}
const filterLabels = {
  all: 'ctAll',
  issues: 'withFindings',
  errors: 'failedPages',
  clean: 'cleanPages',
} as const

export function Inventory({ auditId }: { auditId: AuditId }) {
  const { client, site, t, locale, openSite, search } = usePage()
  const [find, showFinder] = useState(false)
  const { page = 1, kind = 'all', order = 'path', direction = 'asc' } = search
  const filter = { page: String(page), kind, order, direction }
  const query = useSiteQuery(['content', auditId, filter], async (signal) => {
    const [window, inventory] = await Promise.all([
      client.urls(auditId, filter, signal),
      client.insights(auditId, { part: 'inventory', graph: 'yes', ...filter }, signal),
    ])
    const expiresAt = verifyRun(window.run, auditId, site)
    if (
      inventory.part !== 'inventory' ||
      inventory.workspaceId !== site.workspaceId ||
      inventory.auditId !== auditId ||
      inventory.total !== window.total ||
      inventory.rows.length !== window.rows.length ||
      !inventory.rows.every((row) =>
        window.rows.some((item) => item.urlId === row.urlId && item.path === row.path),
      )
    )
      throw new RequestError('not_found')
    return {
      ...inventory,
      expiresAt: Math.min(expiresAt, inventory.expiresAt),
      summary: window.run.summary,
    }
  })
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  const data = useSearchData(query.data?.summary)
  const update = (patch: Partial<typeof search>) =>
    openSite(site, '/content', { report: auditId, kind, order, direction, page: 1, ...patch })
  const open = (url: UrlId) => update({ url, page })
  const performance = (row: PageInsight, clicks: number) => (
    <Button
      variant="link"
      aria-label={
        t('ctPerformance') +
        ' · ' +
        row.path +
        ' · ' +
        t('ctClicks') +
        ' ' +
        clicks.toLocaleString(locale)
      }
      onClick={() => update({ url: row.urlId, page, ansicht: 'leistung' })}
    >
      <span className="ct-compact-clicks">{t('ctClicks')} · </span>
      {clicks.toLocaleString(locale)}
    </Button>
  )
  if (expired) return <LoadProblem error={new RequestError('detail_expired')} />
  return (
    <Panel className="ct-inventory">
      <div className="toolbar ct-toolbar">
        <div className="actions" role="group" aria-label={t('pageSelection')}>
          {UrlKind.options.map((value) => (
            <Button
              key={value}
              active={value === kind}
              aria-pressed={value === kind}
              variant="ghost"
              onClick={() => update({ kind: value })}
            >
              {t(filterLabels[value])}
              {value === kind && query.data && <span>{query.data.total}</span>}
            </Button>
          ))}
        </div>
        <Select
          label={t('pageSelection')}
          value={kind}
          change={(kind) => update({ kind })}
          options={UrlKind.options.map((value) => ({
            value,
            label:
              t(filterLabels[value]) + (value === kind && query.data ? ' · ' + query.data.total : ''),
          }))}
        />
        {query.data && !query.isError && (
          <Button icon="search" onClick={() => showFinder(true)}>
            {t('ctCheckURL')}
          </Button>
        )}
      </div>
      <ResultPanel query={query}>
        {({ rows, total, summary }) => {
          const pages = Math.ceil(total / 20)
          return (
            <>
              <DataTable
                rows={rows}
                identify={(row) => row.urlId}
                caption={t('ctInventory') + ' · ' + site.domain}
                empty={
                  <Notice
                    title={t('noHits')}
                    action={<Button onClick={() => update({ kind: 'all' })}>{t('clearFilters')}</Button>}
                  />
                }
                serverSort={{
                  column: order,
                  descending: direction === 'desc',
                  change: (key, desc) =>
                    update({ order: UrlOrder.parse(key), direction: desc ? 'desc' : 'asc' }),
                }}
                columns={[
                  {
                    id: 'path',
                    title: t('ctContent'),
                    mobile: true,
                    sort: (row) => row.path,
                    display: (row) => {
                      const reading = data.values(row.path)
                      return (
                        <div className="ct-name">
                          <Button variant="link" onClick={() => open(row.urlId)}>
                            <bdi>{row.path}</bdi>
                          </Button>
                          {row.facts?.title && <bdi className="sub">{row.facts.title}</bdi>}
                          {reading.row && (
                            <div className="ct-compact-clicks">
                              {performance(row, reading.row.clicks)}
                            </div>
                          )}
                        </div>
                      )
                    },
                  },
                  { id: 'type', title: t('ctType'), display: (row) => t(contentKind(row)) },
                  {
                    id: 'findings',
                    title: t('ctStatus'),
                    mobile: true,
                    sort: (row) => row.issues.length,
                    display: (row) => <Status page={row} reading={data.values(row.path)} />,
                  },
                  {
                    id: 'clicks',
                    title: t('ctClicks'),
                    numeric: true,
                    display: (row) => {
                      const reading = data.values(row.path)
                      const previous = reading.previous
                      const period = data.report?.previous?.period
                      return reading.row ? (
                        <>
                          {performance(row, reading.row.clicks)}
                          {previous && period && (
                            <div
                              className="sub"
                              title={t('ctPrevious', { ...period, count: previous.clicks })}
                            >
                              {t('before')} · {previous.clicks.toLocaleString(locale)}
                            </div>
                          )}
                        </>
                      ) : (
                        '–'
                      )
                    },
                  },
                  {
                    id: 'date',
                    title: t('ctChecked'),
                    numeric: true,
                    display: () =>
                      new Date(summary.checkedAt).toLocaleDateString(locale, {
                        day: 'numeric',
                        month: 'short',
                      }),
                  },
                ]}
              />
              {pages > 1 && (
                <div className="toolbar">
                  <span className="sub" role="status">
                    {t('pagePosition', { page, pages, total })}
                  </span>
                  <Button disabled={page <= 1} onClick={() => update({ page: page - 1 })}>
                    {t('back')}
                  </Button>
                  <Button disabled={page >= pages} onClick={() => update({ page: page + 1 })}>
                    {t('next')}
                  </Button>
                </div>
              )}
              <Sources summary={summary} data={data} />
              {find && (
                <Dialog
                  dismissible
                  title={t('ctCheckURL')}
                  closeLabel={t('close')}
                  close={() => showFinder(false)}
                >
                  <Finder summary={summary} open={open} />
                </Dialog>
              )}
            </>
          )
        }}
      </ResultPanel>
      {query.isError && page > 1 && (
        <div className="toolbar">
          <Button onClick={() => update({ page: 1 })}>{t('firstPage')}</Button>
        </div>
      )}
    </Panel>
  )
}
