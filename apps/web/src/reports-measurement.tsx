import { previousAccount } from './source-measurement.ts'
import type { Connection, SourceFeature, SourceState } from '@crawlfoundry/contracts/sources'
import { Badge, Button, Heading, Notice, Panel } from '@crawlfoundry/ui'
import { displayDate, usePage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { sourceIssue, sourceName } from './source-info.tsx'
import { useDailyState } from './source-daily.tsx'
import { ReportsBack } from './reports-editor.tsx'
import { useReportSource } from './reports-range.tsx'
import { measuredWindow } from './monitor-report-data.ts'
import { measuredPeriod } from './reports-period.ts'
import { awaitingTracking, periodLabel, reportMeasurement, type Part } from './reports-data.ts'

function Schedule({ source, feature }: { source: Connection; feature: SourceFeature }) {
  const { t, locale } = usePage()
  const query = useDailyState(feature, source)
  const row = query.data
  if (query.isError) return <span>{t('rpDailyUnknown')}</span>
  if (!row) return <span>{t('loading')}</span>
  return (
    <span>
      {row.mode === 'blocked' || row.interrupted || row.failure ? t('drNeeds') + ' · ' : ''}
      {row.nextAt
        ? row.nextAt <= Date.now()
          ? t('drAwaiting', { date: displayDate(row.nextAt, locale) })
          : t('drNext') + ' · ' + displayDate(row.nextAt, locale)
        : t('rpDailyOff')}
    </span>
  )
}
type Range = ReturnType<typeof useReportSource>
function Reading({ state, part, range }: { state: SourceState; part: Part | undefined; range: Range }) {
  const { site, t, openSite, locale } = usePage()
  const { feature, source } = state
  const selected = range.reading?.source
  const snapshot = selected?.snapshot
  const earlier = previousAccount(source)
  const details = snapshot && measuredPeriod(snapshot)
  const partial = details?.partial
  const warning =
    source?.failure ||
    source?.restored ||
    partial ||
    range.limited ||
    range.reading?.stale ||
    snapshot?.current.availableFrom
  const comparable = details?.previous && part?.section.metrics?.some((m) => m.previous !== undefined)
  const search = feature === 'googleSearch'
  const first = awaitingTracking(source)
  return (
    <Panel
      className="rp-reading"
      title={t(feature)}
      tools={
        <Badge tone={part ? (warning ? 'amber' : 'teal') : source ? 'amber' : 'neutral'}>
          {t(
            range.loading
              ? 'loading'
              : !source
                ? 'rpUnconnected'
                : !part
                  ? 'rpMissing'
                  : warning
                    ? 'rpLimited'
                    : 'rpAvailable',
          )}
        </Badge>
      }
    >
      <div className="feature-pad stack compact">
        {!source ? (
          <p className="sub">{t('rpSampleFree')}</p>
        ) : (
          <>
            <div className="feature-row split">
              <strong>{sourceName(t, source.provider)}</strong>
              {source.loading && <span className="sub">{t('loading')}</span>}
            </div>
            {earlier ? (
              <p>{t('rpFirstFetch')}</p>
            ) : source.snapshot && source.fetchedAt ? (
              <dl className="facts">
                <dt>{t('rpLastValid')}</dt>
                <dd>{displayDate(selected?.fetchedAt ?? source.fetchedAt, locale)}</dd>
                {range.requested && (!part || snapshot?.current.availableFrom) && (
                  <>
                    <dt>{t('rpRequested')}</dt>
                    <dd>{periodLabel(range.requested, locale)}</dd>
                  </>
                )}
                {!part && (
                  <>
                    <dt>{t('rpSourcePeriod')}</dt>
                    <dd>{periodLabel(measuredWindow(source.snapshot.current), locale)}</dd>
                  </>
                )}
                {part && (
                  <>
                    <dt>{t('rpUsedWindow')}</dt>
                    <dd>{periodLabel(part.period, locale)}</dd>
                    <dt>{t('rpBeforeWindow')}</dt>
                    <dd>
                      {comparable && details?.previous
                        ? periodLabel(details.previous, locale)
                        : t('msNoComparison')}
                    </dd>
                  </>
                )}
                {state.canManage &&
                  state.canRefresh &&
                  !source.restored &&
                  state.providers.includes(source.provider) && (
                    <>
                      <dt>{t('drTitle')}</dt>
                      <dd>
                        <Schedule key={source.id} source={source} feature={feature} />
                      </dd>
                    </>
                  )}
              </dl>
            ) : (
              <p>{t('scWaiting')}</p>
            )}
            {part && (
              <dl className="rp-facts">
                {part.section.metrics?.map((metric) => (
                  <div key={metric.label}>
                    <dt>{metric.label}</dt>
                    <dd>{metric.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {range.note}
            {details?.through && part && (
              <p className="sub">{t('rpThrough', { time: details.through })}</p>
            )}
            {partial && <p>{t('rpPartial')}</p>}
            {source && first && !source.failure && !source.restored && (
              <p className="sub">{t(source.receivedAt ? 'rpAwaitFresh' : 'scPending')}</p>
            )}
            {source.restored ? (
              <p>{t('scRestored')}</p>
            ) : (
              source.failure && (
                <p>
                  {t(sourceIssue[source.failure])} {part && t('rpCheckSource')}
                </p>
              )
            )}
          </>
        )}
        <div>
          <Button
            icon={search ? 'search' : 'activity'}
            onClick={() => openSite(site, '/uebersicht', { tab: search ? 'google' : 'besucher' })}
          >
            {t(search ? 'rpViewSearch' : 'rpViewVisitors')}
          </Button>
        </div>
      </div>
    </Panel>
  )
}

export function MeasurementCoverage() {
  const { site, t, locale, openSite, search } = usePage()
  const monitoring = useReportSource('monitoring')
  const googleSearch = useReportSource('googleSearch')
  const list = [monitoring, googleSearch]
    .filter(({ feature }) => site.modules?.includes(feature))
    .map((range) => {
      const { feature, query, reading: state } = range
      const part = state?.source
        ? reportMeasurement(state, locale, sourceName(t, state.source.provider), {}).find(
            (row) => row.key === feature,
          )
        : undefined
      return { feature, query, part, range }
    })
  const count = list.filter((item) => item.part).length
  const busy = list.some((item) => item.range.loading)
  return (
    <div className="stack">
      <div>
        <ReportsBack />
      </div>
      <Heading
        title={t('rpReadiness')}
        subtitle={t('rpReadinessLead')}
        actions={
          site.canStart && (
            <Button
              variant="primary"
              icon="plus"
              disabled={busy || !count}
              onClick={() =>
                openSite(site, '/berichte', {
                  entry: 'new',
                  page: search.page,
                  filter: search.filter,
                })
              }
            >
              {t('rpUseRange')}
            </Button>
          )
        }
      />
      <Panel className="rp-range">
        <div className="feature-pad stack">
          <div className="feature-row split">
            <strong role="status">
              {busy ? t('loading') : t('rpCanUse', { count, total: list.length })}
            </strong>
            <span className="sub">{t('rpWindowHint')}</span>
          </div>
          {!busy && !count && <Notice tone="amber" icon="warning" title={t('rpNeedMeasurements')} />}
        </div>
      </Panel>
      <div className="rp-measurements">
        {list.map(({ feature, query, part, range }) => (
          <ResultPanel key={feature} query={query}>
            {(state) => <Reading range={range} state={state} part={part} />}
          </ResultPanel>
        ))}
      </div>
      {list.some(({ query }) => query.data?.canManage) && <p className="sub">{t('rpNoDailyFetch')}</p>}
    </div>
  )
}
