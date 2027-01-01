import { useState, type ReactNode } from 'react'
import { Button, Icon, Panel, RowButton, State } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { AuditPriority } from '@crawlfoundry/contracts/audit-insights'
import type { RunStats } from '@crawlfoundry/contracts/audit-stats'
import { pageAddress, ruleLevel } from '@crawlfoundry/contracts/evidence'
import { useInsights } from './audit-state.tsx'
import { usePage } from './context.ts'
import type { IssueRow } from './audit-rule.ts'
import { Evidence, evidenceTitle } from './audit-evidence.tsx'
import { findingTask, TaskButton, useFindingText, usePageChange } from './audit-finding.tsx'
import { useExceptions } from './audit-exceptions.tsx'

const chartHeight = 176
const places = 6
const pageDetail = {
  index: 'history',
  duplicate: 'content',
  menu: 'links',
  island: 'links',
  loading: 'performance',
} as const

export const findingKey = (item: AuditPriority) => (item.kind === 'rule' ? item.rule : item.kind)
export const levelTone = { error: 'red', warning: 'amber' } as const

// Opens one page at the part of its detail that shows the finding.
export function useFindingPage(result: AuditSummary) {
  const { site, openSite } = usePage()
  return (item: AuditPriority, page: AuditPriority['pages'][number]) =>
    openSite(site, '/audit', {
      ansicht: 'urls',
      report: result.auditId,
      url: page.urlId,
      ...(item.kind === 'rule' ? { rule: item.rule } : { auditDetail: pageDetail[item.kind] }),
      device: item.kind === 'loading' && item.device === 'desktop' ? 'desktop' : undefined,
    })
}

function Row({
  item,
  place,
  chosen,
  choose,
}: {
  item: AuditPriority
  place: number
  chosen: boolean
  choose: () => void
}) {
  const { t, locale } = usePage()
  const text = useFindingText()(item)
  const known = item.clicks !== null
  return (
    <li>
      <RowButton aria-pressed={chosen} onClick={choose}>
        <span className="af-place">{place}</span>
        <span className="af-row-text">
          <strong>{text.title}</strong>
          <small title={text.cause}>{text.cause}</small>
        </span>
        <span className="af-value" title={known ? undefined : t('fdNoClicks')}>
          <b className={levelTone[item.level]}>
            {(item.clicks ?? item.affected).toLocaleString(locale)}
          </b>
          <small>{known ? t('fdGoogleClicks') : t('fdPagesWord', { count: item.affected })}</small>
        </span>
      </RowButton>
    </li>
  )
}

function Detail({ item, result }: { item: AuditPriority; result: AuditSummary }) {
  const { t, locale, site, openSite } = usePage()
  const text = useFindingText()(item)
  const change = usePageChange()
  const open = useFindingPage(result)
  const all = () =>
    openSite(site, '/audit', { ansicht: 'findings', report: result.auditId, rule: findingKey(item) })
  return (
    <div className="af-proof">
      <div className="af-proof-head">
        <h3>{evidenceTitle(item, t)}</h3>
        <Button icon="list" onClick={all}>
          {t('fdSeePages', { count: item.affected })}
        </Button>
      </div>
      <Evidence item={item} height={chartHeight} />
      <ul className="af-examples">
        {item.pages.slice(0, 4).map((page) => {
          const moved = change(item, page)
          return (
            <li key={page.urlId}>
              <RowButton title={pageAddress(page)} onClick={() => open(item, page)}>
                <bdi>{pageAddress(page)}</bdi>
                {moved && (
                  <span className="af-move">
                    <span className="sub">{moved[0]}</span>
                    <Icon name="right" />
                    <b className={levelTone[item.level]}>{moved[1]}</b>
                  </span>
                )}
                <span className="af-clicks" title={t('fdGoogleClicks')}>
                  {page.clicks?.toLocaleString(locale) ?? '–'}
                </span>
              </RowButton>
            </li>
          )
        })}
      </ul>
      <div className="af-next">
        <div>
          <small>{t('fdNext')}</small>
          <strong title={text.step}>{text.step}</strong>
        </div>
        <TaskButton
          key={findingKey(item)}
          main={false}
          report={result.auditId}
          draft={findingTask(item, text, result.checkedAt)}
        />
      </div>
    </div>
  )
}

// A run whose pages are gone still knows how many pages each rule counted.
function StoredRules({ rows, stats }: { rows: IssueRow[]; stats: RunStats }) {
  const { t, locale } = usePage()
  return (
    <ol className="af-ranks only" title={t('fdOrderPages')}>
      {rows.slice(0, places).map((row, i) => (
        <li key={row.key}>
          <div>
            <span className="af-place">{i + 1}</span>
            <span className="af-row-text">
              <strong>{t(row.title)}</strong>
              <small>{t(row.fix)}</small>
            </span>
            <span className="af-value" title={t('fdOfPages', { count: stats.checked })}>
              <b className={row.severity === 'error' ? 'red' : 'amber'}>
                {row.count.toLocaleString(locale)}
              </b>
              <small>{t('fdPagesWord', { count: row.count })}</small>
            </span>
          </div>
        </li>
      ))}
    </ol>
  )
}

function Waiting({ rows }: { rows: number }) {
  return (
    <div className="af-duo" aria-hidden="true">
      <ol className="af-ranks">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i}>
            <div className="af-wait">
              <i />
              <i />
              <i />
            </div>
          </li>
        ))}
      </ol>
      <div className="af-proof" />
    </div>
  )
}

// The findings that weigh most, with their proof and the next step beside them. Errors come
// first, then the clicks Google brings to the affected pages, without them their number.
export function AuditPriorities({
  result,
  details,
  stats,
  rows,
}: {
  result: AuditSummary
  details: boolean
  stats: RunStats | null
  rows: IssueRow[]
}) {
  const { t, site, openSite } = usePage()
  const query = useInsights(result.auditId, { part: 'priorities' }, details)
  const { accepted } = useExceptions()
  const [chosen, choose] = useState<string>()
  const counted = rows.filter((row) => row.severity !== 'info' && !accepted.includes(row.rule))
  const items = query.data?.items ?? []
  const item = items.find((entry) => findingKey(entry) === chosen) ?? items[0]
  const none = () => (
    <div className="af-none">
      <State
        kind="success"
        title={t('fdNone')}
        description={t(
          rows.some((row) => ruleLevel(row.rule) === 'info') ? 'fdNoneHints' : 'fdNoneText',
        )}
      />
    </div>
  )
  let body: ReactNode
  if (!details) body = counted.length && stats ? <StoredRules rows={counted} stats={stats} /> : none()
  else if (query.failed) body = <div className="af-none">{query.status}</div>
  else if (!query.data)
    body = counted.length ? <Waiting rows={Math.min(places, counted.length)} /> : none()
  else if (!item) body = none()
  else
    body = (
      <div className="af-duo">
        <ol
          className="af-ranks"
          title={t(items.some((entry) => entry.clicks !== null) ? 'fdOrder' : 'fdOrderPages')}
        >
          {items.map((entry, i) => (
            <Row
              key={findingKey(entry)}
              item={entry}
              place={i + 1}
              chosen={entry === item}
              choose={() => choose(findingKey(entry))}
            />
          ))}
        </ol>
        <Detail key={findingKey(item)} item={item} result={result} />
      </div>
    )
  return (
    <Panel
      className="af-board af-first"
      title={t('auPriorities')}
      tools={
        details && (
          <Button
            icon="list"
            onClick={() => openSite(site, '/audit', { ansicht: 'findings', report: result.auditId })}
          >
            {t('auAllIssues', { count: rows.length })}
          </Button>
        )
      }
    >
      {body}
    </Panel>
  )
}
