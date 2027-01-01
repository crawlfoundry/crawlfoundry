import { useState } from 'react'
import { Button, CardEmpty, Panel, SourcedValue, Table } from '@crawlfoundry/ui'
import { sitePath } from '@crawlfoundry/contracts/content-signals'
import {
  dailyReadings,
  windowDays,
  searchAiPage,
  type SearchAi,
  type SearchAiValue,
} from '@crawlfoundry/contracts/monitoring'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { Spark } from './area-spark.tsx'
import { useConnect } from './connect-visit.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSource } from './overview-sources.ts'
import { SourceError } from './source-info.tsx'
import { searchSnapshot } from './source-measurement.ts'
import './search-ai.css'

type Ready = Extract<SearchAi, { status: 'ready' }>
type Figures = Pick<Ready, 'current' | 'previous'>

function Dates({ current, previous }: Figures) {
  const { t, locale } = usePage()
  const dates = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
  const range = ({ period }: Ready['current']) =>
    dates.formatRange(Date.parse(period.from), Date.parse(period.to))
  return (
    <span className="sub">
      {range(current)} · {previous ? t('kvAiPrior') + ' ' + range(previous) : t('kvAiNoPrior')}
    </span>
  )
}

function Delta({ value, before }: { value: number; before: number | undefined }) {
  const { t, locale } = usePage()
  if (before === undefined)
    return (
      <SourcedValue tip={{ title: t('kvAiDelta'), rows: [], note: t('kvAiNoPrior') }}>–</SourcedValue>
    )
  return (
    <SourcedValue
      tip={{
        title: t('kvAiDelta'),
        rows: [{ name: t('kvAiPrior'), value: before.toLocaleString(locale) }],
      }}
    >
      <span className={value > before ? 'gai-up' : value < before ? 'gai-down' : 'sub'}>
        {(value - before).toLocaleString(locale, { signDisplay: 'exceptZero' })}
      </span>
    </SourcedValue>
  )
}

function FiguresView({ current, previous, days }: Figures & { days?: Ready['days'] }) {
  const { t, locale } = usePage()
  const readings = days && dailyReadings(days, current.period.from, windowDays(current.period))
  const metric = (key: keyof SearchAiValue, label: string) => (
    <div className="gai-figure">
      <span className="sub">{label}</span>
      <strong>{current.values[key].toLocaleString(locale)}</strong>
      <Delta value={current.values[key]} before={previous?.values[key]} />
      {readings && (
        <Spark
          label={label}
          values={readings.map((day) => day?.[key] ?? null)}
          read={(n) => n.toLocaleString(locale)}
        />
      )}
    </div>
  )
  return (
    <div className="gai-values">
      <Dates current={current} previous={previous} />
      {readings?.includes(undefined) && <span className="sub">{t('kvAiGaps')}</span>}
      {metric('clicks', t('msClicks'))}
      {metric('impressions', t('kvAiShown'))}
    </div>
  )
}

function Results({ data }: { data: Ready }) {
  const { t, locale } = usePage()
  return (
    <div className="gai-results">
      <FiguresView
        current={data.current}
        previous={data.previous}
        days={data.days.filter((day) => day.date >= data.current.period.from)}
      />
      {data.pages.length ? (
        <Table caption={t('kvAiPages')}>
          <thead>
            <tr>
              <th>{t('kvAiPages')}</th>
              <th>{t('kvAiShown')}</th>
              <th>{t('kvAiDelta')}</th>
            </tr>
          </thead>
          <tbody>
            {data.pages.slice(0, 5).map(({ name, impressions, previous }) => (
              <tr key={name}>
                <th scope="row">{URL.parse(name)?.pathname ?? name}</th>
                <td>{impressions.toLocaleString(locale)}</td>
                <td>
                  <Delta value={impressions} before={previous?.impressions} />
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <span className="sub">{t('kvAiNoRows')}</span>
      )}
      <span className="sub">{t('kvAiIncluded')}</span>
    </div>
  )
}

function Missing({ data, loading }: { data?: SearchAi | undefined; loading?: boolean | undefined }) {
  const { t } = usePage()
  return (
    <div className="gai-note sub">
      –{' '}
      {t(
        loading
          ? 'kvAiReading'
          : data?.status === 'unsupported'
            ? 'kvAiUnsupported'
            : data?.status === 'ready'
              ? 'kvAiNoPage'
              : 'kvAiUnknown',
      )}
    </div>
  )
}

export function GoogleAiPage({ state, address }: { state: SourceState | undefined; address: string }) {
  const { t, site } = usePage()
  const report = searchSnapshot(state, site.workspaceId)
  if (!site.modules?.includes('googleSearch') || !report || state?.source?.failure) return null
  const path = sitePath(address, site.domain, address.startsWith('/') ? null : site.origin)
  const values =
    path && searchAiPage(report.searchAi, (name) => sitePath(name, site.domain, site.origin) === path)
  return (
    <Panel title={t('kvGoogleAi')} className="gai-detail">
      {values ? <FiguresView {...values} /> : <Missing data={report.searchAi} />}
    </Panel>
  )
}

export function CurrentGoogleAiPage(props: { state: SourceState | undefined; address: string }) {
  const { site } = usePage()
  if (site.latest?.source === 'sample' || site.indicators?.search?.stale) return null
  return <GoogleAiPage {...props} />
}

function Connect({ canManage }: { canManage: boolean }) {
  const { t, demo, site } = usePage()
  const [preview, show] = useState(false)
  const connect = useConnect()
  const sample = demo && site.domain === 'garten.example'
  const action = canManage && (
    <Button icon="plug" onClick={() => connect('google')}>
      {t('kvAiLink')}
    </Button>
  )
  if (sample && preview)
    return (
      <Panel
        title={t('kvAiExample')}
        tools={
          <Button variant="link" onClick={() => show(false)}>
            {t('kvAiHide')}
          </Button>
        }
      >
        <Results data={example} />
      </Panel>
    )
  return (
    <section className="panel gai-empty">
      <CardEmpty
        shape="line"
        text={t('kvGoogleAi')}
        note={!canManage && t('kvAiAsk')}
        action={
          <>
            {action}
            {sample && (
              <Button variant="link" onClick={() => show(true)}>
                {t('kvAiShow')}
              </Button>
            )}
          </>
        }
      />
    </section>
  )
}

export function GoogleAi() {
  const { t, site } = usePage()
  const query = useSource('googleSearch')
  const connect = useConnect()
  if (!site.modules?.includes('googleSearch')) return null
  const state = query.data
  const source = state?.source
  const data = searchSnapshot(state, site.workspaceId)?.searchAi
  const issue = source?.restored ? 'access' : source?.failure
  if (!query.isError && state && !source) return <Connect canManage={state.canManage} />
  const button = state?.canManage && (
    <Button icon="plug" onClick={() => connect('google', { change: true })}>
      {t('coReconnect')}
    </Button>
  )
  return (
    <Panel title={t('kvGoogleAi')} className="gai-panel">
      {query.isError ? (
        <LoadProblem query={query} />
      ) : issue ? (
        <SourceError issue={issue} action={(issue === 'access' || issue === 'mismatch') && button} />
      ) : data?.status === 'ready' ? (
        <Results data={data} />
      ) : (
        <Missing data={data} loading={query.isPending || source?.loading} />
      )}
    </Panel>
  )
}

// Explicit local demo preview, never stored or exported.
const example: Ready = {
  status: 'ready',
  current: {
    period: { from: '2026-12-01', to: '2026-12-28' },
    values: { clicks: 43, impressions: 1400 },
  },
  previous: {
    period: { from: '2026-11-03', to: '2026-11-30' },
    values: { clicks: 35, impressions: 1130 },
  },
  days: Array.from({ length: 28 }, (_, i) => ({
    date: '2026-12-' + String(i + 1).padStart(2, '0'),
    impressions: 29 + ((i * 11) % 28) + Math.floor(i / 2) + 1,
    clicks: ((i * 3) % 4) + (i === 24 ? 1 : 0),
  })),
  pages: [
    { name: '/rosen', impressions: 482, clicks: 16, previous: { clicks: 12, impressions: 370 } },
    { name: '/stauden', impressions: 359, clicks: 10, previous: { clicks: 11, impressions: 391 } },
    { name: '/gartenpflege', impressions: 248, clicks: 9, previous: { clicks: 6, impressions: 175 } },
  ],
  limited: false,
}
