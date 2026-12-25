import { useState } from 'react'
import { inspectionHint, inspectionLabel, auditedInspectionUrl } from './google-index-data.ts'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'
import type { SavedInspection, IndexObservation } from '@crawlfoundry/contracts/google'
import { Badge, Button, DataTable, Dialog, Field, Notice, Panel, Select } from '@crawlfoundry/ui'
import { useCommand, useSiteQuery, ResultPanel } from './feature-state.tsx'
import { useSource } from './overview-sources.ts'
import { useInspectionDraft } from './search-audit-inspection.ts'
import { displayDate, usePage } from './context.ts'
import { sourceIssue } from './source-info.tsx'
import { RequestError } from './api.ts'
import { exportRows } from './delimited.ts'
import type { Label } from './messages.ts'

const filters = {
  all: 'giAllChecks',
  PASS: 'giStatusPass',
  NEUTRAL: 'giStatusExcluded',
  FAIL: 'giStatusFail',
  missing: 'giNoStatus',
  changed: 'giDifference',
  old: 'giLastOlder',
  error: 'giAttention',
} as const
const day = 86400000
function status(observation: IndexObservation): Label {
  switch (observation.verdict) {
    case 'PASS':
      return 'giStatusPass'
    case 'NEUTRAL':
      return 'giStatusExcluded'
    case 'FAIL':
      return 'giStatusFail'
    case null:
    default:
      return 'giUnavailable'
  }
}
function changed(row: SavedInspection) {
  return row.current.verdict && row.previous?.verdict && row.previous.verdict !== row.current.verdict
}
export function Verdict({ observation }: { observation: IndexObservation }) {
  const { t } = usePage()
  const code = observation.verdict
  return (
    <Badge
      tone={
        code === 'PASS' ? 'teal' : code === 'FAIL' ? 'red' : code === 'NEUTRAL' ? 'amber' : 'neutral'
      }
    >
      {t(status(observation))}
    </Badge>
  )
}
export function inspectionSource(state: SourceState | undefined) {
  return state?.canManage &&
    state.canRefresh &&
    state.source?.provider === 'gsc' &&
    !state.source.restored
    ? state.source
    : undefined
}
export function useHistory(source: Connection | undefined) {
  const { client } = usePage()
  // After a change the previous connection stands in until the current one is read. The server
  // refuses an ID that was replaced or removed, and a refusal clears the whole page.
  const outdated = useSource('googleSearch').isPlaceholderData
  return useSiteQuery(
    ['google-inspections', source?.id],
    (signal) => {
      if (!source) throw new RequestError('forbidden')
      return client.inspectionHistory({ source: source.id }, signal)
    },
    !!source && !outdated,
  )
}
function Facts({ row }: { row: SavedInspection }) {
  const { t, locale } = usePage()
  const date = (at: number | null) => (at ? displayDate(at, locale) : t('giUnavailable'))
  const hint = inspectionHint(row.current)
  const records = [
    { stamp: row.checkedAt, data: row.current },
    ...(row.previous && row.previousAt ? [{ stamp: row.previousAt, data: row.previous }] : []),
  ]
  return (
    <div className="stack compact">
      {row.failure && (
        <Notice
          tone="amber"
          icon="warning"
          title={t('giRetryHint', { date: date(row.attemptedAt) })}
          description={t(sourceIssue[row.failure])}
        />
      )}
      {hint && <p className="sub">{t(hint)}</p>}
      {records.map(({ stamp, data }, index) => (
        <div className="gi-reading" key={stamp}>
          <div className="feature-row split">
            <strong>
              {t(index ? 'giPreviousDate' : 'giHistoryTime')} · {date(stamp)}
            </strong>
            <Verdict observation={data} />
          </div>
          <dl className="facts">
            <dt>{t('giCrawled')}</dt>
            <dd>{date(data.crawledAt)}</dd>
            <dt>robots.txt</dt>
            <dd>{t(inspectionLabel(data.robots))}</dd>
            <dt>{t('giIndexing')}</dt>
            <dd>{t(inspectionLabel(data.indexing))}</dd>
            <dt>{t('giFetch')}</dt>
            <dd>{t(inspectionLabel(data.fetch))}</dd>
            <dt>{t('giChosen')}</dt>
            <dd>
              <bdi>{data.googleCanonical ?? t('giUnavailable')}</bdi>
            </dd>
            <dt>{t('giDeclared')}</dt>
            <dd>
              <bdi>{data.userCanonical ?? t('giUnavailable')}</bdi>
            </dd>
          </dl>
        </div>
      ))}
    </div>
  )
}
function List({
  source,
  items,
  choose,
  quiet,
}: {
  source: Connection
  items: SavedInspection[]
  choose: (url: string) => void
  quiet: boolean
}) {
  const { t, locale, site, client, search: selection } = usePage()
  const { run, pending, problem, clear } = useCommand(JSON.stringify([source.id, selection.zeit]))
  const [term, search] = useState('')
  const [filter, select] = useState('all')
  const [limit, more] = useState(15)
  const [open, show] = useState<string>()
  const selected = items.find((r) => r.url === open)
  const cutoff = Date.now() - day
  const rows = items.filter((row) => {
    if (!row.url.toLowerCase().includes(term.trim().toLowerCase())) return false
    switch (filter) {
      case 'all':
        return true
      case 'changed':
        return changed(row)
      case 'old':
        return row.checkedAt < cutoff
      case 'error':
        return !!row.failure
      case 'missing':
        return status(row.current) === 'giUnavailable'
      default:
        return row.current.verdict === filter
    }
  })
  const iso = (at: number | null) => (at ? new Date(at).toISOString() : null)
  function download() {
    run(
      async () => {
        const live = await client.inspectionHistory({ source: source.id }, new AbortController().signal)
        const current = new Map(live.items.map((row) => [row.url, row]))
        return rows.map((row) => {
          const match = current.get(row.url)
          if (!match || match.checkedAt !== row.checkedAt || match.attemptedAt !== row.attemptedAt)
            throw new RequestError('conflict')
          return match
        })
      },
      (fresh) =>
        exportRows(site.domain + '-google-index', [
          [
            'URL',
            t('giHistoryTime'),
            t('giHistoryStatus'),
            t('giCrawled'),
            t('giChosen'),
            t('giDeclared'),
            t('giPreviousDate'),
            t('giLastBefore'),
            t('giFailedAt'),
          ],
          ...fresh.map((row) => [
            row.url,
            iso(row.checkedAt),
            t(status(row.current)),
            iso(row.current.crawledAt),
            row.current.googleCanonical,
            row.current.userCanonical,
            iso(row.previousAt),
            row.previous ? t(status(row.previous)) : null,
            row.failure ? iso(row.attemptedAt) : null,
          ]),
        ]),
    )
  }
  if (!items.length) return quiet ? null : <p className="gi-history-empty sub">{t('giHistoryEmpty')}</p>
  return (
    <Panel
      className="gi-history"
      title={t('giHistory')}
      tools={
        <Button icon="download" disabled={pending || !rows.length} onClick={download}>
          {t('giExportHistory')}
        </Button>
      }
    >
      <div className="toolbar">
        <Field
          value={term}
          disabled={pending}
          label={t('giFilterCheck')}
          change={(value) => {
            clear()
            search(value)
            more(15)
          }}
        />
        <Select
          disabled={pending}
          label={t('giHistoryStatus')}
          options={Object.entries(filters).map(([value, label]) => ({ value, label: t(label) }))}
          value={filter}
          change={(value) => {
            clear()
            select(value)
            more(15)
          }}
        />
        <span className="sub" role="status">
          {t('giHistoryCount', { count: rows.length, total: items.length })}
        </span>
      </div>
      {problem}
      <DataTable
        caption={t('giHistory')}
        rows={rows.slice(0, limit)}
        identify={(row) => row.url}
        columns={[
          {
            id: 'url',
            title: 'URL',
            mobile: true,
            display: (row) => (
              <Button variant="link" onClick={() => show(row.url)}>
                <bdi>{row.url}</bdi>
              </Button>
            ),
          },
          {
            id: 'status',
            title: t('giHistoryStatus'),
            mobile: true,
            display: (row) => (
              <div className="stack compact">
                <Verdict observation={row.current} />
                {row.failure && <span className="sub">{t('giAttention')}</span>}
              </div>
            ),
          },
          {
            id: 'before',
            title: t('giLastBefore'),
            display: (row) => (row.previous ? <Verdict observation={row.previous} /> : '–'),
          },
          {
            id: 'time',
            title: t('giHistoryTime'),
            mobile: true,
            display: (row) => (
              <div>
                {displayDate(row.checkedAt, locale)}
                {row.checkedAt < cutoff && <div className="sub">{t('giLastOlder')}</div>}
              </div>
            ),
          },
          {
            id: 'crawl',
            title: t('giCrawled'),
            display: (row) =>
              row.current.crawledAt ? displayDate(row.current.crawledAt, locale) : t('giUnavailable'),
          },
        ]}
        empty={
          <Notice
            icon="search"
            title={t('docEmptyFilter')}
            action={
              <Button
                onClick={() => {
                  clear()
                  search('')
                  select('all')
                }}
              >
                {t('docClear')}
              </Button>
            }
          />
        }
      />
      {rows.length > limit && (
        <div className="toolbar">
          <Button variant="link" onClick={() => more(limit + 15)}>
            {t('docNext')}
          </Button>
        </div>
      )}
      {!quiet && <div className="data-summary sub">{t('giHistoryScope')}</div>}
      {selected && (
        <Dialog title={t('giCompare')} closeLabel={t('close')} close={() => show(undefined)}>
          <div className="stack">
            <strong className="data-heading">
              <bdi>{selected.url}</bdi>
            </strong>
            <Facts row={selected} />
            <Button
              icon="search"
              onClick={() => {
                show(undefined)
                choose(selected.url)
              }}
            >
              {t('giReview')}
            </Button>
          </div>
        </Dialog>
      )}
    </Panel>
  )
}
export function InspectionList({
  source,
  choose,
  quiet = false,
}: {
  source: Connection
  choose: (url: string) => void
  // Without the empty line and the closing sentence.
  quiet?: boolean
}) {
  const query = useHistory(source)
  return (
    <ResultPanel query={query}>
      {(data) => <List items={data.items} source={source} choose={choose} quiet={quiet} />}
    </ResultPanel>
  )
}

export function InspectionForPage({ path }: { path: string }) {
  const { site, t } = usePage()
  const draft = useInspectionDraft()
  const source = inspectionSource(useSource('googleSearch').data)
  const history = useHistory(source)
  if (!source) return null
  const url = auditedInspectionUrl(path, site, source)
  if (!url) return null
  const row = history.data?.items.find((entry) => entry.url === url)
  return (
    <Panel
      title={t('giTitle')}
      tools={
        <Button variant="link" icon="search" onClick={() => draft.open(source, url)}>
          {t('giAuditOpen')}
        </Button>
      }
    >
      <ResultPanel query={history}>
        {() => (
          <div className="feature-pad stack compact">
            <bdi className="url-path">{url}</bdi>
            {row ? <Facts row={row} /> : <p>{t('giNotSeen')}</p>}
            <span className="sub">{t('giUrlHint')}</span>
          </div>
        )}
      </ResultPanel>
    </Panel>
  )
}
