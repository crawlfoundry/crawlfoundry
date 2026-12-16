import { useState } from 'react'
import { Badge, Button, DataTable, Dialog, Heading, Icon, Notice, Panel, Trend } from '@crawlfoundry/ui'
import { KeywordId, type Detail, type Position } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import { Measure } from './keyword-dialogs.tsx'
import { KeywordOrderButton, KeywordOrderHistory, useKeywordOrders } from './keyword-orders.tsx'
import { KeywordMetrics, Scenarios } from './keyword-detail-metrics.tsx'
import { ExampleResults, SearchResults } from './keyword-detail-results.tsx'
import {
  comparableRanks,
  libraryDefaults,
  readingLabel,
  toEntry,
  type Entry,
} from './keyword-library-data.ts'
import { exampleEntries } from './keyword-library-examples.ts'
import { useLibrary } from './keyword-library-query.ts'
import { MarketInfo, Status, positionText } from './keyword-library-view.tsx'
import { inPeriod } from './ranking-data.ts'
import { ObservedResults } from './ranking-evidence.tsx'
import { MultiplePages } from './ranking-views.tsx'

export function KeywordDetail() {
  const { t, search } = usePage()
  const id = KeywordId.safeParse(search.term)
  if (id.success) return <LoadDetail id={id.data} key={id.data} />
  if (search.term == null || search.term.startsWith('example-')) return <LoadExample key={search.term} />
  return <Notice title={t('notAvailable')} />
}
function LoadDetail({ id }: { id: KeywordId }) {
  const { client, site } = usePage()
  // The revision refresh remounts Details. Keep the receipt on the keyed keyword page.
  const [saved, notice] = useState(false)
  const query = useSiteQuery(['keyword', id], async (signal) => {
    const data = await client.keyword(id, signal)
    if (data.workspaceId !== site.workspaceId || data.entry.id !== id)
      throw new RequestError('forbidden')
    return data
  })
  return (
    <ResultPanel query={query}>
      {(data) => <Details data={data} row={toEntry(data.entry)} saved={saved} notice={notice} />}
    </ResultPanel>
  )
}
function LoadExample() {
  const { t, search, openSite, site } = usePage()
  const query = useLibrary(libraryDefaults)
  const id = search.term ?? 'example-k6'
  return (
    <ResultPanel query={query}>
      {(data) => {
        const row =
          data.total === 0
            ? (exampleEntries(t).find((r) => r.id === id) ??
              exampleEntries(t, true).find((r) => r.id === id))
            : undefined
        return row ? (
          <Details row={row} />
        ) : (
          <Notice
            title={t('notAvailable')}
            action={<Button onClick={() => openSite(site, '/datenbank')}>{t('kwView')}</Button>}
          />
        )
      }}
    </ResultPanel>
  )
}
export function Recent({ at, days }: { at: number; days: number }) {
  const { locale, t } = usePage()
  const recent = Date.now() - at <= days * 86400000
  return (
    <div className="feature-row">
      <span className="sub">{displayDate(at, locale)}</span>
      <Badge tone={recent ? 'teal' : 'amber'}>{t(recent ? 'kwNew' : 'kwOutdated')}</Badge>
    </div>
  )
}

type MetricReading = Detail['metricsHistory'][number]
const measurementKey = ({ source, observedAt }: Pick<Position, 'source' | 'observedAt'>) =>
  source + '-' + observedAt

function MetricDetails({ metrics }: { metrics: MetricReading }) {
  const { t, locale } = usePage()
  return (
    <div className="feature-pad stack compact">
      <div className="feature-row">
        <Badge>{t(readingLabel(metrics.source))}</Badge>
        {metrics.value.competition != null && (
          <span>
            {t('kwCompetition')} · {metrics.value.competition} / 100
          </span>
        )}
      </div>
      {metrics.value.difficulty != null && <p className="sub">{t('kwDifficultyNote')}</p>}
      {!!metrics.value.trend.length && (
        <details>
          <summary>{t('klMonthDisplay')}</summary>
          {metrics.value.trend.map((v) => (
            <div key={v.month} className="feature-row split">
              <span>{v.month.slice(0, 7)}</span>
              <strong>{v.volume.toLocaleString(locale)}</strong>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

const historyPageSize = 50

function History({ data }: { data: Detail }) {
  const { t, locale, search } = usePage()
  const [expanded, expand] = useState<string>()
  const { entry, metricsHistory } = data
  const periodKey = search.zeit ?? '30'
  const [expandedPeriod, setExpandedPeriod] = useState<string>()
  const showAll = expandedPeriod === periodKey
  const scope = `${entry.id}:${periodKey}:${showAll}`
  const [page, setPage] = useState({ scope, limit: historyPageSize })
  const visibleLimit = page.scope === scope ? page.limit : historyPageSize
  const period = inPeriod(data.history, periodKey, Date.now())
  const history = showAll ? data.history : period
  const visible = history.slice(0, visibleLimit)
  const values = comparableRanks(history)
  const metrics = entry.metrics
  return (
    <>
      <Panel
        title={t('kwRankHistory')}
        className="kl-history"
        tools={history[0] && <Recent at={history[0].observedAt} days={1} />}
      >
        {!!history.length && (
          <div className="feature-row split feature-pad">
            <p className="sub">
              {t('kwRankingHint')} {t('rnHistoryLimit')}
            </p>
            {values.length > 1 && (
              <Trend values={values} reverse label={t('kwPosition') + ' ' + values.join(', ')} />
            )}
          </div>
        )}
        <div className="history-table">
          <DataTable<Position>
            caption={t('kwRankHistory')}
            rows={visible}
            identify={measurementKey}
            columns={[
              {
                id: 'when',
                title: t('checkedAt'),
                mobile: true,
                display: (p) =>
                  p.compact ? (
                    displayDate(p.observedAt, locale)
                  ) : (
                    <ObservedResults row={data.entry} point={p}>
                      {displayDate(p.observedAt, locale)}
                    </ObservedResults>
                  ),
              },
              { id: 'organic', title: t('kwOrganic'), mobile: true, display: (p) => positionText(p, t) },
              { id: 'abs', title: t('kwAbs'), display: (p) => p.absolute ?? '–' },
              { id: 'depth', title: t('kwDepth'), mobile: true, display: (p) => p.depth },
              {
                id: 'url',
                title: t('kwUrl'),
                display: (p) =>
                  p.url ? (
                    <div className="kl-url" title={p.url}>
                      {new URL(p.url).pathname}
                    </div>
                  ) : (
                    '–'
                  ),
              },
              {
                id: 'source',
                title: t('source'),
                display: (p) => t(readingLabel(p.source)),
              },
            ]}
            empty={
              <div className="feature-pad sub">
                {t(data.history.length ? 'rnPeriodEmpty' : 'kwNoHistory')}
              </div>
            }
          />
        </div>
        {(history.length > visibleLimit || data.history.length > period.length) && (
          <div className="rn-foot feature-row split">
            <div className="feature-row">
              <span className="sub">
                {Math.min(visibleLimit, history.length).toLocaleString(locale)} /{' '}
                {history.length.toLocaleString(locale)}
                {data.historyMore && showAll ? '+' : ''}
              </span>
              {data.history.length > period.length && (
                <Button
                  variant="link"
                  onClick={() => setExpandedPeriod(showAll ? undefined : periodKey)}
                >
                  {showAll
                    ? t('kwPeriodHistory')
                    : t('kwAllHistory', { n: data.history.length.toLocaleString(locale) })}
                </Button>
              )}
            </div>
            {history.length > visibleLimit && (
              <Button
                icon="down"
                onClick={() => setPage({ scope, limit: visibleLimit + historyPageSize })}
              >
                {t('rnMore')}
              </Button>
            )}
          </div>
        )}
      </Panel>
      {metrics && (
        <Panel
          className="kl-history"
          title={t('kwMetrics')}
          tools={<Recent at={metrics.observedAt} days={30} />}
        >
          <MetricDetails metrics={metrics} />
          {metricsHistory.length > 1 && (
            <div className="history-table">
              <DataTable<MetricReading>
                caption={t('kwHistorical')}
                rows={metricsHistory}
                identify={measurementKey}
                detail={(r) =>
                  expanded === measurementKey(r) && (
                    <>
                      <KeywordMetrics row={toEntry({ ...entry, metrics: r })} />
                      <MetricDetails metrics={r} />
                    </>
                  )
                }
                columns={[
                  {
                    id: 'when',
                    title: t('checkedAt'),
                    mobile: true,
                    display: (r) => {
                      const key = measurementKey(r)
                      const active = expanded === key
                      return (
                        <Button
                          variant="link"
                          icon={active ? 'up' : 'down'}
                          aria-expanded={active}
                          onClick={() => expand(active ? undefined : key)}
                        >
                          {displayDate(r.observedAt, locale)}
                        </Button>
                      )
                    },
                  },
                  {
                    id: 'volume',
                    title: t('kwVolume'),
                    mobile: true,
                    display: (r) => r.value.volume?.toLocaleString(locale) ?? '–',
                  },
                  {
                    id: 'difficulty',
                    title: t('kwDifficulty'),
                    mobile: true,
                    display: (r) => r.value.difficulty ?? '–',
                  },
                  {
                    id: 'source',
                    title: t('source'),
                    display: (r) => t(readingLabel(r.source)),
                  },
                ]}
                empty={null}
              />
            </div>
          )}
        </Panel>
      )}
      {(metrics || entry.position) && <div className="sub">{t('kwFreshness')}</div>}
    </>
  )
}
function Details({
  data,
  row,
  saved,
  notice,
}: {
  data?: Detail
  row: Entry
  saved?: boolean
  notice?: (value: boolean) => void
}) {
  const { t, client, site, openSite, search, sample, locale } = usePage()
  const { run, problem, pending } = useCommand()
  const [dialog, open] = useState<'choose' | 'metrics' | 'serp' | null>(null)
  const entry = data?.entry
  const orders = useKeywordOrders(!!entry)
  const manual = sample && !orders.allowed
  const back =
    search.origin === 'tracking'
      ? '/rankings'
      : search.origin === 'research'
        ? '/keywords'
        : '/datenbank'
  const backTitle = t(
    back === '/rankings' ? 'rankings' : back === '/keywords' ? 'keywordResearch' : 'keywordLibrary',
  )
  return (
    <div className="stack kl kl-detail">
      <Heading
        title={
          <span className="kl-bread">
            <Button
              variant="link"
              onClick={() =>
                openSite(site, back, {
                  zeit: search.zeit,
                  page: search.page,
                  kwFilter: search.kwFilter,
                  kwPreset: search.kwPreset,
                  rnDepth: search.origin === 'tracking' ? search.rnDepth : undefined,
                })
              }
            >
              {backTitle}
            </Button>
            <Icon name="next" />
            <span>{row.phrase}</span>
          </span>
        }
        subtitle={
          <div className="kl-meta">
            {!entry && <Badge tone="amber">{t('krExample')}</Badge>}
            <Status row={row} />
            {row.lists.map((list) => (
              <span className="kl-planned" key={list}>
                {list}
              </span>
            ))}
            {entry ? (
              <MarketInfo row={entry} />
            ) : (
              <span>
                {t('checkedAt')} ·{' '}
                {new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
                  Date.UTC(2026, 11, 7),
                )}
              </span>
            )}
            {entry?.metrics && (
              <span>
                {t('kwMetrics')} · {t(readingLabel(entry.metrics.source))} ·{' '}
                {displayDate(entry.metrics.observedAt, locale)}
              </span>
            )}
            {entry?.position && (
              <span>
                {t('kwPosition')} · {positionText(entry.position, t)}
              </span>
            )}
          </div>
        }
        actions={
          <>
            {entry && <KeywordOrderHistory status={orders} />}
            {entry && site.canStart && (
              <>
                <KeywordOrderButton
                  status={orders}
                  rows={[entry]}
                  tracking={search.origin === 'tracking'}
                  disabled={pending || !!dialog}
                />
                <Button
                  icon="trend"
                  disabled={pending}
                  onClick={() =>
                    run(() =>
                      client.modifyKeywords({
                        targets: [{ id: entry.id, version: entry.version }],
                        change: { type: 'track', enabled: !entry.tracked },
                      }),
                    )
                  }
                >
                  {t(entry.tracked ? 'kwStop' : 'kwStartTracking')}
                </Button>
                {!manual && (
                  <Button icon="edit" variant="ghost" disabled={pending} onClick={() => open('choose')}>
                    {t('klMeasurements')}
                  </Button>
                )}
                {manual && (
                  <>
                    <Button icon="edit" onClick={() => open('metrics')}>
                      {t('kwAddMetrics')}
                    </Button>
                    <Button
                      icon="plus"
                      variant={dialog ? 'plain' : 'primary'}
                      onClick={() => open('serp')}
                    >
                      {t('kwAddSerp')}
                    </Button>
                  </>
                )}
              </>
            )}
            {!entry && row.url && row.position && (
              <Button icon="trend" onClick={() => openSite(site, '/rankings')}>
                {t('klViewRank', { rank: row.position })}
              </Button>
            )}
          </>
        }
      />
      {problem}
      {saved && (
        <Notice
          tone="teal"
          title={t('kwMeasured')}
          icon="done"
          action={
            <Button
              variant="ghost"
              icon="close"
              aria-label={t('close')}
              onClick={() => notice?.(false)}
            />
          }
        />
      )}
      <KeywordMetrics row={row} />
      <Scenarios row={row} />
      {data ? (
        <>
          <MultiplePages data={data} />
          <SearchResults data={data} />
          <History data={data} />
        </>
      ) : (
        <ExampleResults id={row.id} />
      )}
      {site.canStart && dialog === 'choose' && entry && (
        <Dialog title={t('klMeasurements')} closeLabel={t('close')} close={() => open(null)}>
          <div className="stack">
            <p>{t('klRecorded')}</p>
            <div className="actions">
              <Button icon="edit" onClick={() => open('metrics')}>
                {t('kwAddMetrics')}
              </Button>
              <Button icon="list" onClick={() => open('serp')}>
                {t('kwAddSerp')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {site.canStart && dialog && dialog !== 'choose' && entry && (
        <Measure
          entry={entry}
          kind={dialog}
          close={() => open(null)}
          done={() => {
            open(null)
            notice?.(true)
          }}
        />
      )}
    </div>
  )
}
