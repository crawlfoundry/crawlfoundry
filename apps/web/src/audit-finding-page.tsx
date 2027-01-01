import { useState, type ReactNode } from 'react'
import { Button, DataTable, Icon, Pager, Panel, State, ToolButton, type Column } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import {
  priorityPageLimit,
  type AuditPriority,
  type PriorityKind,
} from '@crawlfoundry/contracts/audit-insights'
import { pageAddress } from '@crawlfoundry/contracts/evidence'
import { useInsights } from './audit-state.tsx'
import { usePage } from './context.ts'
import { pagerText } from './overview-pager.ts'
import { exportAuditCsv } from './audit-issues.tsx'
import { DetailHeading } from './audit-detail-layout.tsx'
import { Evidence, evidenceTitle } from './audit-evidence.tsx'
import {
  findingTask,
  TaskButton,
  useFindingText,
  usePageChange,
  type FindingText,
} from './audit-finding.tsx'
import { levelTone, useFindingPage } from './audit-priorities.tsx'

// What to do beside the affected pages: the step, how to do it, the proof and when it is done.
export function NextStep({
  text,
  proof,
  children,
}: {
  text: Pick<FindingText, 'step' | 'steps' | 'done'>
  proof?: { title: string; chart: ReactNode } | undefined
  children?: ReactNode
}) {
  const { t } = usePage()
  return (
    <Panel className="af-board" title={t('fdNext')}>
      <div className="af-advice">
        <strong>{text.step}</strong>
        <ol>
          {text.steps.map((step, i) => (
            <li key={step}>
              <b>{i + 1}</b>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        {proof && (
          <div className="af-advice-proof">
            <h3>{proof.title}</h3>
            {proof.chart}
          </div>
        )}
        <p>
          <Icon name="done" />
          {text.done}
        </p>
        {children}
      </div>
    </Panel>
  )
}

const pageSize = 12
// With only a few pages the proof stands below them and fills the panel.
const few = 5
type Page = AuditPriority['pages'][number]
type Sorting = { column: string; descending: boolean }

function Pages({ item, result }: { item: AuditPriority; result: AuditSummary }) {
  const { t, locale } = usePage()
  const change = usePageChange()
  const open = useFindingPage(result)
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState<Sorting>()
  const values: Record<string, (row: Page) => number | string> = {
    path: pageAddress,
    was: (row) => row.before ?? 0,
    now: (row) => row.after ?? Infinity,
    impressions: (row) => row.impressions ?? -1,
    clicks: (row) => row.clicks ?? -1,
  }
  const rows = sort
    ? item.pages.toSorted((a, b) => {
        const [x, y] = [values[sort.column]!(a), values[sort.column]!(b)]
        const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)
        return sort.descending ? -order : order
      })
    : item.pages
  const moved = change(item, item.pages[0]!) !== null
  const measured = item.kind === 'menu' || item.kind === 'loading'
  const number = (value: number | null) => value?.toLocaleString(locale) ?? '–'
  const columns: Column<Page>[] = [
    {
      id: 'path',
      title: t('fdPage'),
      mobile: true,
      sort: pageAddress,
      display: (row) => (
        <Button
          variant="link"
          className="af-path"
          title={pageAddress(row)}
          aria-label={t('inspectPage') + ' · ' + pageAddress(row)}
          onClick={() => open(item, row)}
        >
          <bdi>{pageAddress(row)}</bdi>
        </Button>
      ),
    },
    ...(moved
      ? [
          {
            id: 'was',
            title: t('fdBefore'),
            mobile: true,
            ...(measured && { sort: values.was! }),
            display: (row: Page) => <span className="sub">{change(item, row)?.[0] ?? '–'}</span>,
          },
          {
            id: 'now',
            title: t('fdNow'),
            mobile: true,
            ...(measured && { sort: values.now! }),
            display: (row: Page) => (
              <b className={levelTone[item.level]}>{change(item, row)?.[1] ?? '–'}</b>
            ),
          },
        ]
      : [
          {
            id: 'impressions',
            title: t('fdImpressions'),
            numeric: true,
            sort: values.impressions!,
            display: (row: Page) => number(row.impressions),
          },
        ]),
    {
      id: 'clicks',
      title: t('fdGoogleClicks'),
      numeric: true,
      mobile: true,
      sort: values.clicks!,
      display: (row) =>
        row.clicks === null ? <span title={t('fdNoClicks')}>–</span> : number(row.clicks),
    },
  ]
  return (
    <Panel
      className="af-board"
      title={t('fdAffectedPages')}
      tools={
        <b
          className="af-total"
          title={
            item.affected > item.pages.length
              ? t('fdMostPages', { count: priorityPageLimit })
              : undefined
          }
        >
          {item.affected.toLocaleString(locale)}
        </b>
      }
    >
      <div className="af-table">
        <DataTable
          caption={t('fdAffectedPages')}
          rows={rows.slice((page - 1) * pageSize, page * pageSize)}
          identify={(row) => row.urlId}
          empty={null}
          columns={columns}
          pick={(row) => open(item, row)}
          serverSort={{
            column: sort?.column ?? '',
            descending: sort?.descending ?? true,
            change: (column, descending) => {
              setSort({ column, descending })
              setPage(1)
            },
          }}
        />
      </div>
      {item.pages.length <= few && (
        <div className="af-few">
          <h3>{evidenceTitle(item, t)}</h3>
          <Evidence item={item} height={150} />
        </div>
      )}
      {item.pages.length > pageSize && (
        <Pager
          page={page}
          pageSize={pageSize}
          total={item.pages.length}
          sizes={[]}
          change={(next) => setPage(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </Panel>
  )
}

// One finding across pages or runs with all its pages and the way to fix it.
export function FindingPage({ result, kind }: { result: AuditSummary; kind: PriorityKind }) {
  const { t, site, openSite } = usePage()
  const query = useInsights(result.auditId, { part: 'priorities', kind })
  const words = useFindingText()
  const change = usePageChange()
  const item = query.data?.items[0]
  const text = item && words(item)
  const save = () =>
    item &&
    exportAuditCsv('audit-' + kind, [
      [t('fdPage'), t('fdBefore'), t('fdNow'), t('fdGoogleClicks')],
      ...item.pages.map((page) => {
        const [was, now] = change(item, page) ?? [null, null]
        return [pageAddress(page), was, now, page.clicks]
      }),
    ])
  return (
    <>
      <DetailHeading
        parent={{ name: t('findings'), to: { ansicht: 'findings', report: result.auditId } }}
        title={text?.title ?? t(`fdName_${kind}`)}
        run={result}
        actions={item && <ToolButton icon="download" label={t('fdExport')} onClick={save} />}
        main={
          item &&
          text && (
            <TaskButton report={result.auditId} draft={findingTask(item, text, result.checkedAt)} />
          )
        }
      />
      {item && text ? (
        <div className="af-page">
          <Pages item={item} result={result} />
          <NextStep
            text={text}
            proof={
              item.pages.length > few
                ? { title: evidenceTitle(item, t), chart: <Evidence item={item} height={226} /> }
                : undefined
            }
          />
        </div>
      ) : (
        <Panel className="af-board">
          <div className="af-none tall">
            {query.data ? (
              <State
                kind="success"
                title={t('fdGone')}
                description={t('fdGoneText')}
                action={
                  <Button
                    onClick={() =>
                      openSite(site, '/audit', { ansicht: 'findings', report: result.auditId })
                    }
                  >
                    {t('allFindings')}
                  </Button>
                }
              />
            ) : (
              query.status
            )}
          </div>
        </Panel>
      )}
    </>
  )
}
