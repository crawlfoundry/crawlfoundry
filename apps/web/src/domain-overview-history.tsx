import { useId, useState } from 'react'
import type { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { Badge, Button, Panel } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { periodStart } from './period.ts'
import {
  historyCatalog,
  historyPoint,
  historySize,
  historyWindow,
  type HistoryPoint as Point,
} from './domain-overview-history-data.ts'
import { historyEntry, skippedMonths, type SnapshotReading } from './domain-overview-snapshot-data.ts'
import { HistoryMatrix } from './domain-overview-matrix.tsx'
import { KeywordTraffic } from './domain-overview-traffic.tsx'

const selectionSize = 10

function SelectionList({ heading, rows }: { heading: string; rows: readonly SnapshotReading[] }) {
  const { t } = usePage()
  const id = useId()
  const [page, show] = useState(1)
  if (!rows.length) return null
  return (
    <div role="group" aria-labelledby={id} className="stack compact">
      <strong id={id}>{heading}</strong>
      <ul>
        {rows.slice((page - 1) * selectionSize, page * selectionSize).map((row) => (
          <li key={row.id}>
            <bdi>{row.phrase}</bdi> ·{' '}
            <span className="sub">
              {row.position != null
                ? t('doSelectionRank', { n: row.position })
                : row.observed
                  ? t('doSelectionMiss', { n: row.depth })
                  : t('dmUncertain')}
            </span>
          </li>
        ))}
      </ul>
      <Pages page={page} total={rows.length} limit={selectionSize} change={show} />
    </div>
  )
}

// Keywords delivered on one side only. Kept apart from confirmed movements by design.
function KeywordSelection({ point }: { point: Point }) {
  const { t, locale } = usePage()
  const { selection } = point
  if (!selection) return null
  const { current, previous } = selection
  return (
    <details className="do-method do-selection">
      <summary>{t('doSelection', { current: current.length, previous: previous.length })}</summary>
      <div className="feature-pad stack compact">
        <p className="sub">{t('doSelectionNote')}</p>
        <SelectionList
          heading={t('doSelectionCurrent', {
            date: formatDay(point.body.date, locale),
            n: current.length,
          })}
          rows={current}
        />
        <SelectionList
          heading={t('doSelectionPrevious', {
            date: formatDay(selection.date, locale),
            n: previous.length,
          })}
          rows={previous}
        />
      </div>
    </details>
  )
}

function HistoryPoint({ point, maximum }: { point: Point; maximum: number }) {
  const { t, locale, go, path, search } = usePage()
  const date = formatDay(point.body.date, locale)
  function inspect(filter: string) {
    go(path, {
      ...search,
      ansicht: 'daten',
      marketDoc: point.id,
      filter,
      status: undefined,
      page: undefined,
      kwPage: undefined,
    })
  }
  const description = point.groups.map(({ label, count }) => label + ' · ' + count).join(', ')
  return (
    <div className="do-history-point">
      <div className="feature-row split">
        <strong>{date}</strong>
        <span className="sub">
          {t('dmChannelSample', { count: point.checked, total: point.body.rows.length })}
          {point.body.total !== undefined && point.body.total > point.body.rows.length && (
            <> · {t('doMatches', { n: point.body.rows.length, total: point.body.total })}</>
          )}
        </span>
        {point.body.partial && <Badge tone="amber">{t('mkPartial')}</Badge>}
        <span className="sub">
          {t('doTraffic')} · {point.body.traffic?.toLocaleString(locale) ?? '–'}
        </span>
      </div>
      <KeywordTraffic profile={point} inspect={inspect} />
      {point.unknown > 0 && (
        <Button variant="link" onClick={() => inspect('unknown')}>
          {t('dmUncertain')} · {point.unknown.toLocaleString(locale)}
        </Button>
      )}
      {!point.checked && !point.unknown ? (
        <span className="sub">{t('doNoOrganic')}</span>
      ) : point.checked ? (
        <>
          <div className="do-history-plot">
            <svg
              viewBox={'0 0 ' + maximum + ' 1'}
              preserveAspectRatio="none"
              role="img"
              aria-label={date + ' · ' + description}
            >
              {point.groups.map(({ id, count }, index) => (
                <rect
                  key={id}
                  className={'do-band-' + id}
                  x={point.groups.slice(0, index).reduce((sum, g) => sum + g.count, 0)}
                  width={count}
                  y="0"
                  height="1"
                />
              ))}
            </svg>
            <Button variant="link" onClick={() => inspect('hits')}>
              {t('dmHits', { count: point.hits })}
            </Button>
          </div>
          <div className="feature-row do-history-groups">
            {point.groups
              .filter(({ count }) => count > 0)
              .map(({ id, label, count }) => (
                <Button key={id} variant="ghost" onClick={() => inspect(id)}>
                  <span className={'do-swatch do-band-' + id} />
                  {label} · {count.toLocaleString(locale)}
                </Button>
              ))}
          </div>
          {point.paired && point.previous && point.net != null ? (
            <div className="do-changes stack compact">
              <div className="feature-row sub">
                <span>
                  {formatDay(point.previous, locale)} → {date}
                </span>
                <span>
                  {t('doComparable')} · {point.paired.toLocaleString(locale)}
                </span>
                <strong>
                  {t('doNet', { n: point.net.toLocaleString(locale, { signDisplay: 'exceptZero' }) })}
                </strong>
                {point.movement != null && (
                  <span>
                    {t('doVolatility', {
                      value: Math.round(point.movement * 10) / 10,
                      n: point.movementCount,
                    })}
                  </span>
                )}
              </div>
              <div className="do-history-groups feature-row">
                {(
                  [
                    ['up', 'dmImproved', point.up],
                    ['down', 'dmFell', point.down],
                    ['new', 'dmEntered', point.added],
                    ['lost', 'dmDropped', point.lost],
                    ['switched', 'rnChanges', point.switched],
                  ] as const
                ).map(([id, label, count]) => (
                  <Button key={id} variant="ghost" disabled={!count} onClick={() => inspect(id)}>
                    {t(label)} · {count.toLocaleString(locale)}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <span className="sub">{t(point.body.partial ? 'doPartialPair' : 'dmNoHistory')}</span>
          )}
        </>
      ) : null}
      <KeywordSelection point={point} />
    </div>
  )
}

type Items = NonNullable<Awaited<ReturnType<typeof historyCatalog>>>

function Series({ items, snapshot }: { items: Items; snapshot: DomainSnapshot }) {
  const { site, client, t, search } = usePage()
  const selected = search.marketDoc
  const [page, show] = useState(
    () => Math.floor(items.findIndex((item) => item.id === selected) / historySize) + 1,
  )
  const { pairs, documents } = historyWindow(items, page)
  const query = useSiteQuery(
    ['domain-history', page, selected, documents.map(({ id, version }) => [id, version])],
    async (signal) => {
      const bodies = new Map<string, DomainSnapshot>()
      for (let i = 0; i < documents.length; i += 3) {
        signal.throwIfAborted()
        await Promise.all(
          documents.slice(i, i + 3).map(async (item) => {
            if (item.id === selected) return bodies.set(item.id, snapshot)
            const doc = await client.document('domainSnapshot', item.id, signal)
            const body = historyEntry(site.workspaceId, item, doc)
            if (!body) throw new RequestError('conflict')
            return bodies.set(item.id, body)
          }),
        )
      }
      return pairs.map(({ item, prior, newer }) => {
        const body = bodies.get(item.id)
        const previous = prior && bodies.get(prior.id)
        if (!body || (prior && !previous)) throw new RequestError('conflict')
        return {
          ...historyPoint(item.id, body, previous ?? null),
          gap: skippedMonths(newer ?? body.date, body.date),
        }
      })
    },
  )
  return (
    <>
      <div className="feature-row split do-foot">
        <span className="sub">{t('doStands', { n: pairs.length, total: items.length })}</span>
        <Pages page={page} total={items.length} limit={historySize} change={show} />
      </div>
      <ResultPanel query={query}>
        {(points) => {
          const maximum = Math.max(1, ...points.map((point) => point.hits))
          return (
            <>
              <HistoryMatrix key={page} points={points} />
              {points.map((point) => (
                <div key={point.id}>
                  {point.gap > 0 && (
                    <div className="do-gap sub">{t('doGapMonths', { n: point.gap })}</div>
                  )}
                  <HistoryPoint point={point} maximum={maximum} />
                </div>
              ))}
            </>
          )
        }}
      </ResultPanel>
    </>
  )
}

export function DomainHistory({ snapshot }: { snapshot: DomainSnapshot }) {
  const { site, client, t, search } = usePage()
  const now = Date.now()
  const from = new Date(periodStart(search.zeit ?? '30', now)).toISOString().slice(0, 10)
  const to = new Date(now).toISOString().slice(0, 10)
  const { kind, domain, market } = snapshot
  const query = useSiteQuery(['domain-history-index', search.marketDoc, from, to], async (signal) => {
    const items = await historyCatalog(site.workspaceId, snapshot, from, to, (page) =>
      client.browse({ kind, domain, market, from, to, page }, signal),
    )
    const current = items?.find((item) => item.id === search.marketDoc)?.snapshot
    if (
      !items ||
      !current ||
      current.date !== snapshot.date ||
      current.total !== snapshot.total ||
      current.partial !== snapshot.partial
    )
      throw new RequestError('conflict')
    return items
  })
  return (
    <Panel title={t('doHistory')}>
      <details className="do-method">
        <summary>{t('doMethod')}</summary>
        <p className="feature-pad sub">
          {t('doHistoryNote')} {t('doImportedChanges')} {t('doTrafficNote')}
        </p>
      </details>
      <ResultPanel query={query}>
        {(items) => <Series key={from} items={items} snapshot={snapshot} />}
      </ResultPanel>
    </Panel>
  )
}
