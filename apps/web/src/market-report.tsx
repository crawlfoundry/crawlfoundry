import { useRef, useState } from 'react'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { DomainMetrics } from '@crawlfoundry/contracts/domain-report'
import { rivalLimit, type Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { Button, Check, Field, Notice, Values, type Column } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { DomainAnswer } from './domain-field.tsx'
import { candidate } from './domains-data.ts'
import { comparisonGroup } from './domains-rival-data.ts'
import { KeywordTransfer, PickCheck, usePicks } from './domain-overview-transfer.tsx'
import { hiddenPicks } from './domain-overview-picks.ts'
import { regionParams } from './keyword-region.ts'
import {
  comparisonBase,
  joinable,
  monthly,
  positionStack,
  rivalShare,
  segmentGroups,
  sharedSide,
  stackTotal,
  stackValues,
  topTen,
} from './market-report-data.ts'
import type { Label, Locale, Translate } from './messages.ts'
import { type Target, type Only, Section, PaidSection } from './market-report-section.tsx'
import { count, Address, Rows, MonthBars, monthColumn, value } from './market-report-table.tsx'

export { ReportOrder } from './market-report-section.tsx'

function sum(...values: (number | undefined)[]) {
  const known = values.filter((value) => value !== undefined)
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined
}

function Totals({
  report,
  more,
}: {
  report: Only<'totals'>
  more?: ((filter: string) => void) | undefined
}) {
  const { t, locale } = usePage()
  const row = report.rows[0]
  if (!row) return <p className="sub">{t('mlEmpty')}</p>
  const { organic, paid } = row
  const groups = segmentGroups(organic)
  const top = Math.max(1, ...groups.map((group) => group.count ?? 0))
  const moves = (segment: DomainMetrics['organic']) =>
    (
      [
        ['dmEntered', segment?.new],
        ['dmImproved', segment?.up],
        ['dmFell', segment?.down],
        ['dmDropped', segment?.lost],
      ] as const
    )
      .map(([label, value]) => t(label) + ' · ' + count(value, locale))
      .join(' · ')
  return (
    <>
      <Values
        items={[
          {
            label: t('kwOrganic') + ' · ' + t('mrKeywords'),
            icon: 'search',
            value: count(organic?.keywords, locale),
          },
          {
            label: t('doOrganicTraffic'),
            icon: 'trend',
            tone: 'neutral',
            value: count(organic?.traffic, locale),
            note: t('mrValueUsd') + ' · ' + count(organic?.trafficValueUsd, locale),
          },
          {
            label: t('dmPaid') + ' · ' + t('mrKeywords'),
            icon: 'wallet',
            tone: 'neutral',
            value: count(paid?.keywords, locale),
            note: t('doTraffic') + ' · ' + count(paid?.traffic, locale),
          },
        ]}
      />
      <div className="do-pair">
        <section aria-label={t('mrGroups')}>
          <strong>{t('mrGroups')}</strong>
          <div className="do-bars">
            {groups.map(({ id, label, count: n }) => (
              <Button key={id} variant="ghost" disabled={!more || !n} onClick={() => more?.(id)}>
                <span>
                  <span className="sr">{t('kwPosition')} </span>
                  {label}
                </span>
                <progress max={top} value={n ?? 0} aria-hidden="true" />
                <strong>{count(n, locale)}</strong>
              </Button>
            ))}
          </div>
          <p className="sub">{t(more ? 'mrGroupsNote' : 'mrNoKeywords')}</p>
        </section>
        <section className="stack compact" aria-label={t('mrMovement')}>
          <strong>{t('mrMovement')}</strong>
          <span>
            {t('kwOrganic')} · {moves(organic)}
          </span>
          {paid && (
            <span>
              {t('dmPaid')} · {moves(paid)}
            </span>
          )}
          {paid?.keywords !== undefined && paid.keywords > 0 && more && (
            <Button variant="link" onClick={() => more('paid')}>
              {t('mrPaidOpen')}
            </Button>
          )}
        </section>
      </div>
    </>
  )
}

function History({ report }: { report: Only<'history'> }) {
  const { t, locale } = usePage()
  type Row = Only<'history'>['rows'][number]
  const series = monthly(report.rows, (row) => row.month)
  return (
    <>
      <MonthBars
        name={t('mrGroups')}
        series={series}
        read={(row) => stackValues(row.organic)}
        parts={positionStack}
      />
      <Rows
        caption={t('mrHistory')}
        rows={series.toReversed()}
        id={(row) => row.month}
        columns={[
          monthColumn<Row>(t, locale),
          value<Row>('organic', t('kwOrganic'), (r) => r.organic?.keywords, locale, true),
          {
            id: 'ranked',
            title: t('mrRanked'),
            numeric: true,
            display: ({ row }) => {
              const { total, partial } = stackTotal(row ? stackValues(row.organic) : [])
              return (
                <>
                  {count(total, locale)}
                  {partial && <span className="sub"> · {t('mrPartialValue')}</span>}
                </>
              )
            },
          },
          value<Row>('top10', t('mrTop10'), (r) => topTen(r.organic), locale),
          value<Row>('traffic', t('doOrganicTraffic'), (r) => r.organic?.traffic, locale, true),
          value<Row>('paid', t('dmPaid'), (r) => r.paid?.keywords, locale),
        ]}
      />
    </>
  )
}

function TopPages({ report }: { report: Only<'pages'> }) {
  const { t, locale } = usePage()
  type Row = Only<'pages'>['rows'][number]
  const columns: Column<Row>[] = [
    {
      id: 'url',
      title: t('doLanding'),
      mobile: true,
      display: (r) => <Address url={r.url} />,
      sort: (r) => r.url,
    },
    {
      id: 'keywords',
      title: t('mrKeywords'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.organic?.keywords, locale),
      sort: (r) => r.organic?.keywords ?? '',
    },
    {
      id: 'top3',
      title: t('mrTop3'),
      numeric: true,
      display: (r) => count(sum(r.organic?.pos1, r.organic?.pos2_3), locale),
      sort: (r) => sum(r.organic?.pos1, r.organic?.pos2_3) ?? '',
    },
    {
      id: 'traffic',
      title: t('doTraffic'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.organic?.traffic, locale),
      sort: (r) => r.organic?.traffic ?? '',
    },
    {
      id: 'paid',
      title: t('dmPaid'),
      numeric: true,
      display: (r) => count(r.paid?.keywords, locale),
      sort: (r) => r.paid?.keywords ?? '',
    },
  ]
  return (
    <Rows
      caption={t('mrPages')}
      rows={report.rows}
      id={(r) => r.url}
      columns={columns}
      find={{ label: 'mrtSearchUrl', text: (r) => [r.url] }}
    />
  )
}

// Opens the existing domain comparison with the current group and the chosen competitors.
// The link keeps market, location, period and a valid saved snapshot. It loads or buys nothing.
function RivalCompare({
  target,
  base,
  picked,
  shown,
  clear,
}: {
  target: Target
  base: string[]
  picked: string[]
  shown: string[]
  clear: () => void
}) {
  const { t, site, search, openSite } = usePage()
  const group = comparisonGroup([...base, ...picked].join(','), site.domain)
  const hidden = hiddenPicks(picked, shown)
  const saved = (id: string | undefined) => (DocumentId.safeParse(id).success ? id : undefined)
  return (
    <div className="feature-toolbar">
      <div className="stack compact" aria-live="polite">
        <strong>
          {t('mrGroupCount', { count: group?.length ?? base.length, limit: rivalLimit })}
          {hidden > 0 && ' · ' + t('doPickedHidden', { n: hidden })}
        </strong>
        <span className="sub">{t('dmRivalLink')}</span>
      </div>
      <div className="feature-row">
        {picked.length > 0 && (
          <Button variant="ghost" icon="close" onClick={clear}>
            {t('kwClear')}
          </Button>
        )}
        <Button
          icon="layers"
          disabled={!picked.length || !group}
          onClick={() => {
            if (!group) return
            openSite(site, '/domains', {
              ...regionParams(target.market),
              kwLocation: target.market.location ?? undefined,
              zeit: search.zeit ?? '30',
              term: target.domain === marketDomain(site.domain) ? undefined : target.domain,
              marketDoc: saved(search.marketDoc),
              linkDoc: saved(search.linkDoc),
              rivals: group.join(','),
            })
          }}
        >
          {t('dmRivalCompare')} · {picked.length}
        </Button>
      </div>
    </div>
  )
}

function Rivals({
  report,
  target,
  analyze,
  compare,
}: {
  report: Only<'rivals'>
  target: Target
  analyze: (domain: string) => void
  compare: (domain: string) => void
}) {
  const { t, locale, site, search } = usePage()
  type Row = Only<'rivals'>['rows'][number]
  const [picked, pick] = useState<string[]>([])
  const comparing = !!site.modules?.includes('competition')
  const base = comparisonBase(site.domain, target.domain, search.rivals)
  const room = rivalLimit - base.length
  function choice(domain: string) {
    if (!comparing || !joinable(domain, site.domain, [])) return null
    const fixed = !joinable(domain, site.domain, base)
    const checked = fixed || picked.includes(domain)
    const full = picked.length >= room || !joinable(domain, site.domain, [...base, ...picked])
    return (
      <Check
        hiddenLabel
        label={fixed ? t('mrInGroup', { domain }) : t('kwPick', { item: domain })}
        checked={checked}
        disabled={fixed || (!checked && full)}
        change={(on) => pick(on ? [...picked, domain] : picked.filter((item) => item !== domain))}
      />
    )
  }
  const own = (r: Row) => sharedSide(r.ownShared?.organic, r.intersections)
  const other = (r: Row) => sharedSide(r.shared?.organic, r.intersections)
  const columns: Column<Row>[] = [
    {
      id: 'domain',
      title: t('doDomain'),
      mobile: true,
      display: (r) => (
        <div className="kwr-term">
          {choice(r.domain)}
          <Button
            variant="link"
            aria-label={t('mrAnalyze', { domain: r.domain })}
            onClick={() => analyze(r.domain)}
          >
            <bdi>{r.domain}</bdi>
          </Button>
        </div>
      ),
      sort: (r) => r.domain,
    },
    {
      id: 'overlap',
      title: t('mrOverlap'),
      numeric: true,
      mobile: true,
      display: (r) => count(r.intersections, locale),
      sort: (r) => r.intersections ?? '',
    },
    {
      id: 'share',
      title: t('mrShare'),
      numeric: true,
      mobile: true,
      display: (r) => {
        const share = rivalShare(r)
        return share ? (
          <div className="cell-label">
            <span>
              {share.ratio.toLocaleString(locale, { style: 'percent', maximumSignificantDigits: 2 })}
            </span>
            <span className="sub">{t('mrShareOf', { shared: share.shared, base: share.base })}</span>
          </div>
        ) : (
          '–'
        )
      },
      sort: (r) => rivalShare(r)?.ratio ?? '',
    },
    {
      id: 'base',
      title: t('mrBase'),
      numeric: true,
      display: (r) => count(r.full?.organic?.keywords, locale),
      sort: (r) => r.full?.organic?.keywords ?? '',
    },
    {
      id: 'ownTraffic',
      title: t('mrOwnTraffic', { domain: target.domain }),
      numeric: true,
      display: (r) => count(own(r).traffic, locale),
      sort: (r) => own(r).traffic ?? '',
    },
    {
      id: 'rivalTraffic',
      title: t('mrRivalTraffic'),
      numeric: true,
      display: (r) => count(other(r).traffic, locale),
      sort: (r) => other(r).traffic ?? '',
    },
    {
      id: 'ownTop',
      title: t('mrOwnTop', { domain: target.domain }),
      numeric: true,
      display: (r) => count(own(r).top10, locale),
      sort: (r) => own(r).top10 ?? '',
    },
    {
      id: 'rivalTop',
      title: t('mrRivalTop'),
      numeric: true,
      display: (r) => count(other(r).top10, locale),
      sort: (r) => other(r).top10 ?? '',
    },
    {
      id: 'position',
      title: t('mrAvgPosition'),
      numeric: true,
      display: (r) =>
        r.averagePosition === undefined
          ? '–'
          : r.averagePosition.toLocaleString(locale, { maximumFractionDigits: 1 }),
      sort: (r) => r.averagePosition ?? '',
    },
    {
      id: 'gap',
      title: t('mrGap'),
      mobile: true,
      display: (r) => (
        <Button variant="link" onClick={() => compare(r.domain)}>
          {t('mrCheckGap', { domain: r.domain })}
        </Button>
      ),
    },
  ]
  return (
    <>
      <Rows
        caption={t('mrRivals')}
        rows={report.rows}
        id={(r) => r.domain}
        columns={columns}
        find={{ label: 'mrtSearchDomain', text: (r) => [r.domain] }}
        selection={
          comparing
            ? (shown) => (
                <RivalCompare
                  target={target}
                  base={base}
                  picked={picked}
                  shown={shown.map(({ domain }) => domain)}
                  clear={() => pick([])}
                />
              )
            : undefined
        }
      />
      <p className="sub">{t('mrSharedNote', { domain: target.domain })}</p>
    </>
  )
}

function Gap({
  report,
  rival,
  market,
}: {
  report: Only<'gap'>
  rival: string | undefined
  market: Market
}) {
  const { t, locale, site } = usePage()
  type Row = Only<'gap'>['rows'][number]
  // Terms go into this website's keyword dialog with the report's market. Nothing is bought.
  const writable = site.canStart && !!site.modules?.includes('keywords')
  const picks = usePicks(JSON.stringify([site.workspaceId, site.accessRevision, report.rival, market]))
  const columns: Column<Row>[] = [
    {
      id: 'phrase',
      title: t('mrKeywords'),
      mobile: true,
      display: (r) =>
        writable ? (
          <div className="kwr-term">
            <PickCheck picks={picks} phrase={r.phrase} />
            <bdi>{r.phrase}</bdi>
          </div>
        ) : (
          <bdi>{r.phrase}</bdi>
        ),
      sort: (r) => r.phrase,
    },
    {
      id: 'position',
      title: t('mrRivalPosition'),
      numeric: true,
      mobile: true,
      display: (r) => r.position + (r.absolute === undefined ? '' : ' (' + r.absolute + ')'),
      sort: (r) => r.position,
    },
    {
      id: 'url',
      title: t('doLanding'),
      display: (r) => <Address url={r.url} />,
      sort: (r) => r.url,
    },
    {
      id: 'volume',
      title: t('kwVolume'),
      numeric: true,
      display: (r) => count(r.stats?.volume ?? undefined, locale),
      sort: (r) => r.stats?.volume ?? '',
    },
    {
      id: 'traffic',
      title: t('doTraffic'),
      numeric: true,
      display: (r) => count(r.traffic, locale),
      sort: (r) => r.traffic ?? '',
    },
  ]
  return (
    <>
      <strong>{t('mrGapFor', { rival: report.rival })}</strong>
      {rival && rival !== report.rival && (
        <Notice tone="amber" title={t('mrGapOther', { shown: report.rival, rival })} />
      )}
      <Rows
        caption={t('mrGap')}
        rows={report.rows}
        id={(r) => r.phrase}
        columns={columns}
        find={{ label: 'mrtSearchKeyword', text: (r) => [r.phrase, r.url] }}
        selection={
          writable && report.rows.length > 0
            ? (shown) => (
                <KeywordTransfer
                  picks={picks}
                  visible={shown.map(({ phrase }) => phrase)}
                  market={market}
                />
              )
            : undefined
        }
      />
    </>
  )
}

function GapSection({ target, initial }: { target: Target; initial: string | undefined }) {
  const { t } = usePage()
  const [text, edit] = useState(initial ?? '')
  const [rival, choose] = useState(initial)
  const [invalid, warn] = useState<Label>()
  const tools = (
    <>
      <form
        className="feature-row mr-rival"
        onSubmit={(event) => {
          event.preventDefault()
          const result = candidate(text, [target.domain])
          if ('error' in result) return warn(result.error)
          warn(undefined)
          choose(marketDomain(result.domain))
        }}
      >
        <Field
          type="text"
          optional
          label={t('mrRival')}
          value={text}
          maxLength={262}
          autoComplete="off"
          change={(value) => {
            edit(value)
            warn(undefined)
          }}
        />
        <Button type="submit">{t('mrShowGap')}</Button>
      </form>
      <DomainAnswer t={t} value={text} change={edit} row tried={!!invalid} />
      {invalid === 'dmDuplicate' && <Notice alert tone="amber" title={t(invalid)} />}
      <p className="sub">{t('mrRivalHint', { domain: target.domain })}</p>
    </>
  )
  return (
    <Section
      type="gap"
      lazy={!initial}
      target={target}
      request={rival ? { type: 'gap', rival } : null}
      tools={tools}
    >
      {(report, body) =>
        report.type === 'gap' && <Gap report={report} rival={rival} market={body.market} />
      }
    </Section>
  )
}

export function DomainReports({
  domain,
  market,
  view,
  pages,
  more,
  analyze,
}: Target & {
  view: 'overview' | 'pages'
  pages: boolean
  more?: ((filter: string) => void) | undefined
  analyze: (domain: string) => void
}) {
  const target = { domain: marketDomain(domain), market }
  const [rival, compare] = useState<string>()
  const gap = useRef<HTMLDivElement>(null)
  const topPages = (
    <Section type="pages" lazy={view !== 'pages'} target={target}>
      {(report) => report.type === 'pages' && <TopPages report={report} />}
    </Section>
  )
  if (view === 'pages') return topPages
  return (
    <div className="stack mr-reports">
      <Section type="totals" target={target}>
        {(report) => report.type === 'totals' && <Totals report={report} more={more} />}
      </Section>
      <Section type="history" target={target}>
        {(report) => report.type === 'history' && <History report={report} />}
      </Section>
      <Section type="rivals" lazy target={target}>
        {(report) =>
          report.type === 'rivals' && (
            <Rivals
              report={report}
              target={target}
              analyze={analyze}
              compare={(value) => {
                compare(value)
                gap.current?.scrollIntoView({ block: 'start' })
                gap.current?.focus({ preventScroll: true })
              }}
            />
          )
        }
      </Section>
      <div ref={gap} tabIndex={-1}>
        <GapSection key={rival} target={target} initial={rival} />
      </div>
      {pages && topPages}
      <PaidSection target={target} />
    </div>
  )
}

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
