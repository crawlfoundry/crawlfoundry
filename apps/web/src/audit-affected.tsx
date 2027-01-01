import { useState } from 'react'
import { pageAddress, type Rule, type ProofValue } from '@crawlfoundry/contracts/evidence'
import type { UrlId } from '@crawlfoundry/contracts/access'
import type { FindingPage } from '@crawlfoundry/contracts/reader'
import { Button, Check, DataTable, Panel, type Column, State } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { range } from './analytics-labels.ts'
import { useSearchData } from './content-source.tsx'
import { useFindingActions } from './findings.tsx'
import { InspectionPicker } from './google-index-picker.tsx'
import { SelectionGuide } from './audit-guide.tsx'
import { measured, observation } from './evidence.tsx'
import { useInsights } from './audit-state.tsx'
import { AuditExport } from './audit-export.tsx'

type Props = { result: FindingPage; rule: Rule; embedded?: boolean }

// `waits`: the next rows are on their way and the shown ones stay until then.
export function AffectedUrls({ result, rule, waits, embedded = false }: Props & { waits: boolean }) {
  const { search, site, t, openSite } = usePage()
  const run = result.run.summary
  const to = (cursor?: string) =>
    openSite(site, '/audit', {
      ansicht: embedded ? 'findings' : 'urls',
      report: run.auditId,
      rule,
      cursor,
    })
  return (
    <>
      {!embedded && (
        <div className="toolbar">
          <Button
            variant="link"
            icon="left"
            onClick={() => openSite(site, '/audit', { ansicht: 'findings', report: run.auditId, rule })}
          >
            {t('auBackRule')}
          </Button>
          {result.total > 0 && <AuditExport key={rule} result={run} affected={rule} />}
        </div>
      )}
      <Panel
        title={<span title={t('auAffectedScope')}>{t('auAffectedUrls') + ' · ' + result.total}</span>}
        className={'audit-table audit-affected' + (embedded ? ' af-board' : '')}
        tools={
          embedded ? (
            <Button
              icon="list"
              onClick={() =>
                openSite(site, '/audit', {
                  ansicht: 'urls',
                  report: run.auditId,
                  rule,
                  cursor: search.cursor,
                })
              }
            >
              {t('auAffectedButton')}
            </Button>
          ) : (
            <strong>{t(rule)}</strong>
          )
        }
      >
        {result.findings.length ? (
          <AffectedTable
            key={[run.auditId, rule, search.cursor].join('/')}
            result={result}
            rule={rule}
            embedded={embedded}
          />
        ) : (
          <State title={t('noHits')} />
        )}
        {(search.cursor || result.nextCursor) && (
          <div className="toolbar audit-pagination">
            {search.cursor && <Button onClick={() => to()}>{t('firstPage')}</Button>}
            {result.nextCursor && (
              <Button disabled={waits} onClick={() => to(result.nextCursor ?? undefined)}>
                {t('next')}
              </Button>
            )}
          </div>
        )}
      </Panel>
    </>
  )
}

function AffectedTable({ result, rule, embedded }: Props) {
  const { search, site, t, openSite, locale } = usePage()
  const run = result.run.summary
  const rows = result.findings.map((item) => item.observation)
  const ids = rows.map((row) => row.urlId)
  const labels = useInsights(run.auditId, { part: 'titles', ids: ids.join(',') })
  const titles = new Map(labels.data?.rows.map((row) => [row.urlId, row.title]))
  const searchData = useSearchData(
    site.indicators?.search && site.latest?.auditId === run.auditId ? run : undefined,
  )
  const report = searchData.stale ? null : searchData.report
  const version = result.run.normalization === 1 ? result.run.ruleVersion : null
  const { error, action } = useFindingActions(run.auditId, true, version)
  const [picked, select] = useState<UrlId[]>([])
  const selected = rows.filter((row) => picked.includes(row.urlId))
  const columns: Column<ProofValue>[] = [
    {
      id: 'path',
      title: 'URL',
      mobile: true,
      display: (row) => (
        <div className="audit-picked-url">
          <Check
            label={t('auSelect') + ' · ' + pageAddress(row)}
            hiddenLabel
            checked={picked.includes(row.urlId)}
            change={(on) =>
              select(on ? [...picked, row.urlId] : picked.filter((id) => id !== row.urlId))
            }
          />
          <div>
            <Button
              variant="link"
              className="audit-url"
              title={pageAddress(row)}
              aria-label={t('inspectPage') + ' · ' + pageAddress(row)}
              onClick={() =>
                openSite(site, '/audit', {
                  ansicht: 'urls',
                  report: run.auditId,
                  rule,
                  cursor: search.cursor,
                  url: row.urlId,
                })
              }
            >
              <bdi>{pageAddress(row)}</bdi>
            </Button>
            {/* The titles arrive after the rows and must not push them apart. */}
            {embedded && rule !== 'title_missing' && (
              <bdi className="sub audit-line">{titles.get(row.urlId) ?? '\u00a0'}</bdi>
            )}
            {row.requested && row.requested !== row.path && (
              <span className="sub">
                {t('requestedPath')} <bdi>{row.requested}</bdi>
              </span>
            )}
            {embedded && row.from && (
              <span className="sub">
                {t('linkedFrom')} <bdi>{row.from}</bdi>
                {row.placement ? ' · ' + t(`place_${row.placement}`) : ''}
              </span>
            )}
          </div>
        </div>
      ),
    },
  ]
  if (!embedded)
    columns.push({
      id: 'title',
      title: t('auTitle'),
      display: (row) => <bdi>{titles.get(row.urlId) ?? '–'}</bdi>,
    })
  if (rule !== 'http_error')
    columns.push({
      id: 'status',
      title: t('httpShort'),
      numeric: true,
      display: (row) => row.status ?? '–',
    })
  columns.push({
    id: 'value',
    title: t(observation[rule]),
    numeric: true,
    mobile: true,
    display: (row) => <span className="audit-measure">{measured(row, t)}</span>,
  })
  if (report)
    columns.push({
      id: 'clicks',
      title: t('auSearchClicks'),
      header: (
        <span title={t('auClickScope', { range: range(t, locale, report.current.period) })}>
          {t('auSearchClicks')}
        </span>
      ),
      numeric: true,
      display: (row) =>
        row.host ? '–' : (searchData.values(row.path).row?.clicks.toLocaleString(locale) ?? '–'),
    })
  if (!embedded && rule === 'http_error')
    columns.push(
      {
        id: 'source',
        title: t('linkedFrom'),
        display: (row) => (row.from ? <bdi>{row.from}</bdi> : '–'),
      },
      {
        id: 'placement',
        title: t('auPlacement'),
        display: (row) => (row.placement ? t(`place_${row.placement}`) : '–'),
      },
    )
  columns.push({
    id: 'task',
    title: t('auTaskColumn'),
    mobile: true,
    display: (row) => action(row, true) ?? '–',
  })
  return (
    <>
      {error}
      {/* Titles on their way have their line in every row. A block here would move the rows twice. */}
      {labels.failed && <div className="audit-foot">{labels.status}</div>}
      <div className="toolbar audit-picked-tools">
        <Check
          label={t('auPickPage')}
          checked={selected.length === rows.length}
          change={(on) => select(on ? ids : [])}
        />
        {selected.length > 0 && (
          <>
            <span className="sub">{t('auSelected', { count: selected.length })}</span>
            <AuditExport key={picked.join()} result={run} affected={rule} picked={picked} />
            <SelectionGuide rows={selected} selection />
            <InspectionPicker rows={selected.filter((row) => !row.host)} auditId={run.auditId} />
            {(result.nextCursor || search.cursor) && <span className="sub">{t('auPageOnly')}</span>}
          </>
        )}
      </div>
      <DataTable
        caption={t('auAffectedUrls')}
        identify={(row) => row.urlId}
        rows={rows}
        columns={columns}
        empty={null}
      />
    </>
  )
}
