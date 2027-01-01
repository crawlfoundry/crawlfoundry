import { useEffect, useState } from 'react'
import {
  BarValue,
  Button,
  CardEmpty,
  Loading,
  Panel,
  ShareList,
  TimeChart,
  UrlLink,
} from '@crawlfoundry/ui'
import type { AiVisits, PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'
import { formatDay } from './analytics-labels.ts'
import { withoutEarlier } from './compared-report.ts'
import { overviewAgainst } from './comparison.ts'
import { usePage } from './context.ts'
import { byWeek, change, serviceName, visitPoints, visitShare } from './overview-ai-data.ts'
import { Delta, Explain, Figure } from './overview-ai-parts.tsx'
import { selectedSpan } from './period.ts'
import { sourceNeedsAttention } from './source-install.tsx'
import { useSourceRenewal } from './source-renewal.ts'
import { sourcePeriods, useStoredPeriod } from './window-report.tsx'

type Traffic = Extract<PeriodSeries, { kind: 'traffic' }>

// The visits of the chosen period. The source's own 30-day report does not name AI
// services, so every step loads its stored period, 30 days included.
function usePeriod(source: Connection, canRefresh: boolean) {
  const page = usePage()
  const { site, search } = page
  useSourceRenewal(page, [site])
  const indicator = site.indicators?.traffic
  const periods = sourcePeriods(indicator, source, canRefresh)
  const to = source.snapshot?.current.period.to
  const span = selectedSpan(search.zeit) ?? 30
  const stored = useStoredPeriod(
    periods && {
      feature: 'monitoring',
      key: periods.key,
      span,
      refresh: false,
    },
    periods?.canRefresh === true,
    false,
    to,
    { stale: indicator?.stale === true, to },
  )
  const found = stored.current?.series
  const series = found?.kind === 'traffic' ? found : undefined
  // The figures of the last period stay until the next ones are there.
  const [kept, keep] = useState<Traffic>()
  useEffect(() => {
    if (series) keep(series)
  }, [series])
  return {
    ...stored,
    series: series ?? (stored.loading ? kept : undefined),
    // Without the right to load a period only the last 30 days come by themselves, with the daily fetch.
    missing: periods?.canRefresh
      ? ('scWaiting' as const)
      : span === 30
        ? ('ovaLater' as const)
        : ('ovaOtherSpan' as const),
  }
}

export function VisitsPanel({ state, source }: { state: SourceState; source: Connection }) {
  const page = usePage()
  const { t, site, openSite, href } = page
  const { series, controls, loading, old, missing } = usePeriod(source, state.canRefresh === true)
  const measured = series?.ai
  const ai = measured && overviewAgainst(page) === 'none' ? withoutEarlier(measured) : measured
  // SourceStatus above names the reason. Without a value this surface must not look like no visits.
  const disturbed = sourceNeedsAttention(state, source) && !ai?.value
  const visitors = { tab: 'besucher' } as const
  const waiting = source.loading || (loading && !series)
  return (
    <Panel
      className="oa-panel"
      title={t('ovaVisits')}
      tools={
        <Explain title="ovaHelpVisits">
          <p>{t('ovaHelpVisits1')}</p>
          {ai?.unit === 'arrivals' && <p>{t('ovaHelpArrivals')}</p>}
          <p>{t('ovaHelpVisits2')}</p>
          <p>{t('ovaHelpVisits3')}</p>
        </Explain>
      }
    >
      {controls}
      {disturbed && !waiting ? (
        <CardEmpty
          shape="line"
          text={t('ovaDisturbed')}
          action={
            <Button
              href={href('/uebersicht', { site: site.workspaceId, ...visitors })}
              onClick={() => openSite(site, '/uebersicht', visitors)}
            >
              {t('ovaToSource')}
            </Button>
          }
        />
      ) : series && ai ? (
        ai.value ? (
          <Visits ai={ai} series={series} old={old} />
        ) : (
          <CardEmpty shape="line" text={t('ovaNoVisits')} note={t('ovaNoVisitsNote')} />
        )
      ) : waiting ? (
        <Loading label={t(source.loading ? 'scFirst' : 'loading')} />
      ) : (
        <CardEmpty shape="line" text={t(!series ? missing : ai === null ? 'ovaFailed' : 'ovaLater')} />
      )}
    </Panel>
  )
}

function Visits({ ai, series, old }: { ai: AiVisits; series: Traffic; old: boolean }) {
  const { t, locale, site } = usePage()
  const visits = ai.unit === 'visits'
  const { from } = series.current.period
  const share = visitShare(ai, series.current.values)
  const unit = t(visits ? 'ovaUnitVisits' : 'ovaUnitArrivals', { count: ai.value })
  const list = t(visits ? 'ovaUnitVisits' : 'ovaUnitArrivals', { count: 2 })
  const number = (value: number) => value.toLocaleString(locale)
  const percent = locale === 'de' ? '\u00a0%' : '%'
  const title = t(byWeek(ai.days.length) ? 'ovaByWeek' : 'ovaByDay')
  const cells = (
    rows: { value: number }[],
    { value, before }: { value: number; before: number | null },
  ) => [
    <BarValue
      key="value"
      value={value}
      max={Math.max(...rows.map((row) => row.value))}
      label={number(value)}
    />,
    <Delta key="change" value={change(value, before)} unit={percent} title={t('ovaBefore')} />,
  ]
  const pages = ai.pages.slice(0, 5)
  return (
    <>
      <div className="oa-head">
        <div className="oa-answer">
          <Figure lead={t('ovaAtLeast')} value={number(ai.value)} label={unit}>
            {change(ai.value, ai.before) !== null && (
              <>
                <Delta value={change(ai.value, ai.before)} unit={percent} />
                <span className="sub">{t('ovaBefore')}</span>
              </>
            )}
          </Figure>
          {share !== null && (
            <Figure
              value={share.toLocaleString(locale, { maximumFractionDigits: 1 }) + percent}
              label={t(visits ? 'ovaShareVisits' : 'ovaShareArrivals')}
            />
          )}
          <p className="sub">{t('ovaFloor')}</p>
          {old && <p className="sub">{t('dbOlder')}</p>}
        </div>
        <TimeChart
          title={title}
          source="visitors"
          height={190}
          legend={false}
          series={{ label: title, points: visitPoints(ai.days, from) }}
          display={number}
          tick={(day) => formatDay(day, locale, false)}
          date={(day) => formatDay(day, locale)}
        />
      </div>
      <div className="oa-lists oa-two">
        <div>
          <ShareList
            className="oa-list"
            caption={t('ovaServices')}
            showCaption
            head={[t('ovaService'), list, t('ovaChange')]}
            rows={ai.services.map((row) => ({
              id: row.id,
              name: <bdi>{serviceName(row.id)}</bdi>,
              cells: cells(ai.services, row),
            }))}
          />
        </div>
        <div>
          <ShareList
            className="oa-list"
            caption={t('ovaPages')}
            showCaption
            head={[t('ovaPage'), list, t('ovaChange')]}
            rows={pages.map((row) => ({
              id: row.path,
              title: row.path,
              name: row.path.startsWith('/') ? (
                <UrlLink url={'https://' + site.domain + row.path} />
              ) : (
                <bdi>{row.path}</bdi>
              ),
              cells: cells(pages, row),
            }))}
          />
        </div>
      </div>
    </>
  )
}
