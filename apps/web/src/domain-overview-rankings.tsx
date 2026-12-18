import { useState } from 'react'
import type { Comparison } from '@crawlfoundry/contracts/keywords'
import { Button, Field, Icon, Panel, Segments, Select, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { regionParams } from './keyword-region.ts'
import { score } from './domains-data.ts'
import { RivalGroup } from './domains-rival-group.tsx'
import {
  domainProfile,
  keywordGroups,
  matchesTerm,
  type DomainProfile,
  type DomainReading,
} from './domain-overview-data.ts'
import { intentLabels, RankingTable, type Scope } from './domain-overview-table.tsx'
import { DomainPages } from './domain-overview-pages.tsx'
import { ImportedKeywords, type KeywordPicks } from './domain-overview-transfer.tsx'

type More = (filter?: string) => void

function intents(rows: DomainReading[]) {
  const values = rows.map((row) => row.stats?.intent ?? null)
  return Array.from(new Set(values), (intent) => ({
    id: intent ?? 'unknown',
    label: intent ? intentLabels[intent] : ('doUnknownIntent' as const),
    count: values.filter((value) => value === intent).length,
  })).sort((a, b) => b.count - a.count)
}

export function Overview({
  profile: p,
  more,
  paid,
  ...scope
}: Scope & { profile: DomainProfile; more: More; paid?: { hits: number; checked: number } }) {
  const { t, locale } = usePage()
  const count = (value: number | null) => value?.toLocaleString(locale) ?? '–'
  const metrics: { id: string; icon: SymbolName; title: string; value: number | null; note: string }[] =
    [
      {
        id: 'hits',
        icon: 'search',
        title: t('dmFound'),
        value: p.checked ? p.hits : null,
        note: t('doMeasured', { n: p.checked }),
      },
      {
        id: 'top10',
        icon: 'trend',
        title: t('kwTopTen'),
        value: p.checked ? p.topTen : null,
        note: p.checked ? t('doTopThree', { n: p.bands.top3 }) : t('dmUncertain'),
      },
      paid
        ? {
            id: 'paid',
            icon: 'wallet',
            title: t('dmPaid'),
            value: paid.checked ? paid.hits : null,
            note: t('doMeasured', { n: paid.checked }),
          }
        : {
            id: 'clicks',
            icon: 'team',
            title: t('doEstimate'),
            value: p.clicks,
            note:
              p.clicks === null
                ? t('doMissingEstimate')
                : t('doCoverage', { n: p.estimated, total: p.topTen }),
          },
      {
        id: 'opportunities',
        icon: 'audit',
        title: t('doOpportunities'),
        value: !p.checked || p.depth < 4 ? null : p.opportunities.length,
        note: t('doPositionRange'),
      },
    ]
  const ranked = p.rows.filter((row) => row.position !== null)
  const distribution = intents(ranked)
  const top = ranked.sort(
    (a, b) =>
      (b.traffic ?? b.clicks ?? -1) - (a.traffic ?? a.clicks ?? -1) ||
      (a.position ?? 101) - (b.position ?? 101),
  )
  const bands = [
    ...p.groups.map(({ id, label, rows }) => ({ id, label, n: rows.length })),
    { id: 'missing', label: t('doMiss'), n: p.bands.missing },
  ]
  if (!p.checked) bands.length = 0
  if (p.checked < p.rows.length)
    bands.push({ id: 'unknown', label: t('dmUncertain'), n: p.rows.length - p.checked })
  return (
    <>
      <div className="ov-metrics">
        {metrics
          .filter(({ id }) => id !== 'clicks' || !('kind' in scope.data))
          .map(({ id, icon, title, value, note }) => (
            <Button key={id} className={'panel ov-metric ov-' + icon} onClick={() => more(id)}>
              <span className="ov-label">
                <span>
                  <Icon name={icon} />
                </span>
                {title}
              </span>
              <span className="ov-total">
                <strong>{count(value)}</strong>
              </span>
              <span className="ov-compare">{note}</span>
            </Button>
          ))}
      </div>
      <div className="do-pair">
        <Panel
          title={t('dmDistribution')}
          tools={
            <Button variant="link" onClick={() => more()}>
              {t('ovAllRankings')}
              <Icon name="next" />
            </Button>
          }
        >
          <div className="do-bars">
            {bands.map(({ id, label, n }) => (
              <Button key={id} variant="ghost" onClick={() => more(id)}>
                <span>
                  {id.startsWith('r') && <span className="sr">{t('kwPosition')} </span>}
                  {label}
                </span>
                <progress max={p.rows.length} value={n} aria-hidden="true" />
                <strong>{count(n)}</strong>
              </Button>
            ))}
          </div>
          <div className="do-foot sub">
            {p.paired
              ? t('doChange', { n: p.paired, up: p.up, down: p.down, added: p.entered, lost: p.lost })
              : t('dmNoHistory')}
          </div>
        </Panel>
        <Panel
          title={t('doTopKeywords')}
          tools={
            <Button variant="link" onClick={() => more('hits')}>
              {t('dmFound')} <Icon name="next" />
            </Button>
          }
        >
          {top.length ? (
            <RankingTable {...scope} rows={top.slice(0, 5)} caption={t('doTopKeywords')} compact />
          ) : (
            <p className="sub feature-pad">{t(p.checked ? 'doMiss' : 'dmUncertain')}</p>
          )}
          {distribution.some(({ id }) => id !== 'unknown') && (
            <div className="do-foot feature-row">
              <span className="sub">{t('kwIntent')}</span>
              {distribution.map(({ id, label, count: n }) => (
                <Button key={id} variant="link" onClick={() => more('intent-' + id)}>
                  {t(label)} · {count(n)}
                </Button>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </>
  )
}

export function Keywords({
  profile,
  opportunities,
  picks,
  ...scope
}: Scope & { profile: DomainProfile; opportunities: boolean; picks?: KeywordPicks }) {
  const { t, locale, site, openSite, path, search, go } = usePage()
  const [text, find] = useState('')
  const [intent, select] = useState('all')
  const groups = keywordGroups(profile, t)
  const hits = profile.rows.filter((row) => row.position !== null)
  const imported = 'kind' in scope.data
  const choices = intents(opportunities ? profile.opportunities : hits)
  const categories = [
    ...groups,
    ...choices.map(({ id, label }) => ({
      id: 'intent-' + id,
      label: t(label),
      rows: hits.filter((row) => (row.stats?.intent ?? 'unknown') === id),
    })),
  ]
  const current = categories.find((group) => group.id === search.filter) ?? categories[0]
  const ranges = profile.groups.filter(({ id }) => id === 'r4' || id === 'r11')
  const active =
    ranges.find(({ id }) => id === search.filter)?.id ??
    ranges.find(({ rows }) => rows.length)?.id ??
    'r4'
  const target = opportunities ? (active === 'r4' ? 3 : 10) : undefined
  const source = opportunities
    ? profile.opportunities.filter(
        ({ position }) => position !== null && (active === 'r4' ? position <= 10 : position > 10),
      )
    : (current?.rows ?? profile.rows)
  const rows = source.filter(
    (row) => matchesTerm(row, text) && (intent === 'all' || (row.stats?.intent ?? 'unknown') === intent),
  )
  const title = t(opportunities ? 'doOpportunities' : 'rankings')
  function change(filter: string) {
    go(path, { ...search, filter: filter === 'all' ? undefined : filter })
  }
  return (
    <Panel
      title={title}
      tools={
        opportunities ? (
          ranges.length > 0 && (
            <Segments
              label={t('doPositionRange')}
              value={active}
              options={ranges.map(({ id, label, rows }) => ({
                value: id,
                label: label + ' · ' + rows.length.toLocaleString(locale),
              }))}
              change={change}
            />
          )
        ) : (
          <Button
            variant="link"
            onClick={() =>
              openSite(site, '/rankings', {
                ...regionParams(scope.market),
                device: scope.market.device === 'mobile' ? 'mobile' : undefined,
                kwLocation: scope.market.location ?? undefined,
                zeit: search.zeit ?? '30',
              })
            }
          >
            {t('doManage')}
            <Icon name="next" />
          </Button>
        )
      }
    >
      {opportunities && !profile.opportunities.length ? (
        <p className="feature-pad sub">{t(profile.depth < 4 ? 'doShallow' : 'doNoOpportunities')}</p>
      ) : (
        <>
          {target && (
            <div className="feature-pad do-advice">
              <strong>{t(target === 3 ? 'doTargetThree' : 'doTargetTen')}</strong>
              <span>{t(target === 3 ? 'doRankAdvice' : 'doContentAdvice')}</span>
            </div>
          )}
          <div className="toolbar do-tools">
            <Field label={t('doFind')} value={text} change={find} autoComplete="off" maxLength={1024} />
            {!opportunities && (
              <Select
                label={t('doGroup')}
                value={current?.id ?? 'all'}
                change={change}
                options={categories.map(({ id, label, rows }) => ({
                  value: id,
                  label: label + ' · ' + rows.length.toLocaleString(locale),
                }))}
              />
            )}
            {opportunities && choices.length > 1 && (
              <Select
                label={t('kwIntent')}
                value={intent}
                change={select}
                options={[
                  { value: 'all', label: t('doAllIntents') },
                  ...choices.map(({ id, label }) => ({ value: id, label: t(label) })),
                ]}
              />
            )}
            <span className="count sub" role="status">
              {t('doMatches', {
                n: rows.length,
                total: opportunities ? profile.opportunities.length : profile.rows.length,
              })}
            </span>
          </div>
          {'kind' in scope.data && picks && site.canStart && site.modules?.includes('keywords') ? (
            <ImportedKeywords
              snapshot={scope.data}
              rows={rows}
              caption={title}
              target={target}
              picks={picks}
            />
          ) : (
            <RankingTable {...scope} rows={rows} caption={title} target={target} />
          )}
          <div className="do-foot sub">
            {opportunities ? t('doScenarioNote') : t(imported ? 'doImportedChanges' : 'doMovement')}
          </div>
        </>
      )}
    </Panel>
  )
}

export function DomainRankings({
  data,
  market,
  view,
  more,
  analyze,
}: Scope & {
  data: Comparison
  view: 'overview' | 'rankings' | 'opportunities' | 'pages'
  more: More
  analyze: (domain: string) => void
}) {
  const { t, locale, site, search } = usePage()
  const external = data.domains.length > 1
  const p = domainProfile(data, external ? 1 : 0)
  const count = (value: number) => value.toLocaleString(locale)
  const day = (value: number | null) =>
    value === null ? '–' : formatDay(new Date(value).toISOString().slice(0, 10), locale)
  const dates = day(p.from) === day(p.to) ? day(p.to) : day(p.from) + ' – ' + day(p.to)
  const region = [
    new Intl.DisplayNames(locale, { type: 'region' }).of(market.market),
    new Intl.DisplayNames(locale, { type: 'language' }).of(market.language),
    market.location,
    t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
  ]
    .filter(Boolean)
    .join(' · ')
  const rival = external ? score(data.rows, 1) : null
  const scope = { data, market, profile: p }
  const key = [
    view,
    ...data.domains,
    market.market,
    market.language,
    market.location,
    market.device,
    search.zeit,
    search.page,
  ].join('/')
  return (
    <>
      <div className="feature-row split sub">
        <span>
          {t('doSerp')} · {region}
        </span>
        <span>
          {t('doObserved')} · {dates} · UTC
        </span>
      </div>
      {view === 'pages' ? (
        <DomainPages {...scope} key={key} />
      ) : view !== 'overview' ? (
        <Keywords {...scope} key={key} opportunities={view === 'opportunities'} />
      ) : (
        <>
          <Overview {...scope} more={more} key={key} />
          {rival && (
            <Panel title={t('dmSummary', { own: site.domain, domain: data.domains[1] ?? '' })}>
              <div className="do-counts">
                {(['dmShared', 'dmAhead', 'dmBehind', 'dmOnlyRival'] as const).map((key) => (
                  <div key={key}>
                    <span className="sub">{t(key)}</span>
                    <strong>{count(rival[key])}</strong>
                  </div>
                ))}
              </div>
            </Panel>
          )}
          <RivalGroup data={data} market={market} analyze={analyze} />
        </>
      )}
      <details className="panel do-method">
        <summary>{t('doMethod')}</summary>
        <p className="feature-pad sub">
          {t('doSample')} {t('doModel')} {t('klScenario')} {t('doMovement')}
        </p>
      </details>
    </>
  )
}
