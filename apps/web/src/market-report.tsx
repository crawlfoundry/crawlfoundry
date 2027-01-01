import { Button, Values, type Column } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { monthly } from './market-report-data.ts'
import type { Locale, Translate } from './messages.ts'
import { type Target, type Only, Section } from './market-report-section.tsx'
import { count, Address, Rows, MonthBars, monthColumn, value } from './market-report-table.tsx'

export { ReportOrder } from './market-report-section.tsx'

function Bars({ title, rows }: { title: string; rows: { name: string; count: number }[] | undefined }) {
  const { t, locale } = usePage()
  if (!rows?.length) return null
  const top = Math.max(1, ...rows.map((row) => row.count))
  return (
    <section aria-label={title}>
      <strong>{title}</strong>
      <ul className="mr-bars">
        {rows.map((row) => (
          <li key={row.name}>
            <bdi>{row.name}</bdi>
            <progress max={top} value={row.count} aria-hidden="true" />
            <strong>{count(row.count, locale)}</strong>
          </li>
        ))}
      </ul>
      <p className="sub">{t('mrTopTen')}</p>
    </section>
  )
}

function LinkTotals({ report }: { report: Only<'linkTotals'> }) {
  const { t, locale } = usePage()
  const row = report.rows[0]
  if (!row) return <p className="sub">{t('mlEmpty')}</p>
  const ratio = row.rank === undefined ? undefined : row.rank / 1000
  return (
    <>
      <Values
        items={[
          { label: t('mrBacklinks'), icon: 'link', value: count(row.links, locale) },
          {
            label: t('blDomains'),
            icon: 'globe',
            tone: 'neutral',
            value: count(row.domains, locale),
            note: t('blNoFollow') + ' · ' + count(row.nofollowDomains, locale),
          },
          {
            label: t('doAuthority'),
            icon: 'shield',
            tone: 'neutral',
            value: row.rank === undefined ? '–' : t('mrScale', { value: row.rank }),
            note:
              ratio === undefined
                ? t('doFeatureUnknown')
                : t(ratio < 1 / 3 ? 'blScaleLow' : ratio > 2 / 3 ? 'blScaleHigh' : 'blScaleMiddle'),
          },
          {
            label: t('mrBrokenLinks'),
            icon: 'warning',
            tone: 'amber',
            value: count(row.broken, locale),
            note: t('mrBrokenPages') + ' · ' + count(row.brokenPages, locale),
          },
        ]}
      />
      {row.rank !== undefined && <p className="sub">{t('mrRankAdvice')}</p>}
      <div className="do-pair">
        <Bars title={t('blTlds')} rows={row.tlds} />
        <Bars title={t('blPlatforms')} rows={row.platforms} />
      </div>
    </>
  )
}

function LinkHistory({ report }: { report: Only<'linkHistory'> }) {
  const { t, locale } = usePage()
  type Row = Only<'linkHistory'>['rows'][number]
  const series = monthly(report.rows, (row) => row.date)
  return (
    <>
      <MonthBars name={t('blDomains')} series={series} read={(row) => [row.domains]} />
      <Rows
        caption={t('mrLinkHistory')}
        rows={series.toReversed()}
        id={(row) => row.month}
        columns={[
          monthColumn<Row>(t, locale),
          value<Row>('links', t('mrBacklinks'), (r) => r.links, locale, true),
          value<Row>('domains', t('blDomains'), (r) => r.domains, locale, true),
          value<Row>('rank', t('doAuthority'), (r) => r.rank, locale),
        ]}
      />
    </>
  )
}

type Live = {
  links: number
  domains?: number | undefined
  first?: string | undefined
  nofollow?: number | undefined
}
function liveColumns<T extends Live>(t: Translate, locale: Locale): Column<T>[] {
  return [
    {
      id: 'links',
      title: t('mrBacklinks'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.links, locale),
      sort: (r) => r.links,
    },
    {
      id: 'domains',
      title: t('blDomains'),
      numeric: true,
      display: (r) => count(r.domains, locale),
      sort: (r) => r.domains ?? '',
    },
    {
      id: 'nofollow',
      title: t('blNoFollow'),
      numeric: true,
      display: (r) => count(r.nofollow, locale),
      sort: (r) => r.nofollow ?? '',
    },
    {
      id: 'first',
      title: t('blFirst'),
      display: (r) => (r.first ? formatDay(r.first, locale) : '–'),
      sort: (r) => r.first ?? '',
    },
  ]
}

function Anchors({ report }: { report: Only<'anchors'> }) {
  const { t, locale } = usePage()
  type Row = Only<'anchors'>['rows'][number]
  return (
    <Rows
      caption={t('mrAnchors')}
      rows={report.rows}
      id={(r) => 'a:' + (r.anchor ?? '')}
      find={{ label: 'mrtSearchAnchor', text: (r) => [r.anchor] }}
      columns={[
        {
          id: 'anchor',
          title: t('blAnchor'),
          mobile: true,
          display: (r: Row) => (r.anchor === null ? t('blNoAnchor') : <bdi>{r.anchor}</bdi>),
          sort: (r: Row) => r.anchor ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

function Referrers({
  report,
  analyze,
}: {
  report: Only<'referrers'>
  analyze: (domain: string) => void
}) {
  const { t, locale } = usePage()
  type Row = Only<'referrers'>['rows'][number]
  return (
    <Rows
      caption={t('mrReferrers')}
      rows={report.rows}
      id={(r) => r.domain}
      find={{ label: 'mrtSearchDomain', text: (r) => [r.domain] }}
      columns={[
        {
          id: 'domain',
          title: t('doDomain'),
          mobile: true,
          display: (r: Row) => (
            <Button
              variant="link"
              aria-label={t('mrAnalyze', { domain: r.domain })}
              onClick={() => analyze(r.domain)}
            >
              <bdi>{r.domain}</bdi>
            </Button>
          ),
          sort: (r: Row) => r.domain,
        },
        {
          id: 'rank',
          title: t('doAuthority'),
          numeric: true,
          display: (r: Row) => count(r.rank, locale),
          sort: (r: Row) => r.rank ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

function LinkPages({ report }: { report: Only<'linkPages'> }) {
  const { t, locale } = usePage()
  type Row = Only<'linkPages'>['rows'][number]
  return (
    <Rows
      caption={t('mrLinkPages')}
      rows={report.rows}
      id={(r) => r.url}
      find={{ label: 'mrtSearchUrl', text: (r) => [r.url] }}
      columns={[
        {
          id: 'url',
          title: t('blDestination'),
          mobile: true,
          display: (r: Row) => <Address url={r.url} />,
          sort: (r: Row) => r.url,
        },
        {
          id: 'status',
          title: t('mrStatus'),
          display: (r: Row) => r.status ?? '–',
          sort: (r: Row) => r.status ?? '',
        },
        ...liveColumns<Row>(t, locale),
      ]}
    />
  )
}

export function LinkReports({
  domain,
  market,
  analyze,
}: Target & { analyze: (domain: string) => void }) {
  const target = { domain, market }
  return (
    <div className="stack mr-reports">
      <Section type="linkTotals" target={target}>
        {(report) => report.type === 'linkTotals' && <LinkTotals report={report} />}
      </Section>
      <Section type="linkHistory" target={target}>
        {(report) => report.type === 'linkHistory' && <LinkHistory report={report} />}
      </Section>
      <Section type="referrers" lazy target={target}>
        {(report) => report.type === 'referrers' && <Referrers report={report} analyze={analyze} />}
      </Section>
      <Section type="anchors" lazy target={target}>
        {(report) => report.type === 'anchors' && <Anchors report={report} />}
      </Section>
      <Section type="linkPages" lazy target={target}>
        {(report) => report.type === 'linkPages' && <LinkPages report={report} />}
      </Section>
    </div>
  )
}
