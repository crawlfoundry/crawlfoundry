import { useState } from 'react'
import { Button, DataTable, Field, Icon, Panel, Segments } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import {
  landingPages,
  matchesTerm,
  pageTransitions,
  type DomainProfile,
} from './domain-overview-data.ts'
import { RankingTable, type Scope } from './domain-overview-table.tsx'

export function DomainPages({ profile, ...scope }: Scope & { profile: DomainProfile }) {
  const { t, locale } = usePage()
  const [text, find] = useState('')
  const [selected, select] = useState<string>()
  const [expanded, expand] = useState(false)
  const imported = 'kind' in scope.data
  const pages = landingPages(profile.rows)
  const transitions = pageTransitions(profile.rows)
  const changes = transitions.reduce((sum, group) => sum + group.rows.length, 0)
  const attributed = pages.reduce((sum, page) => sum + page.terms.length, 0)
  return (
    <Panel
      title={t('doLandingPages')}
      tools={<span className="sub">{t('doAttributed', { n: attributed, total: profile.hits })}</span>}
    >
      {(pages.length > 0 || changes > 0) && (
        <div className="toolbar do-tools">
          <Field label={t('doFind')} value={text} change={find} autoComplete="off" maxLength={1024} />
          <span className="sub">{t('doPageChanges')}</span>
        </div>
      )}
      {changes > 0 && (
        <details className="do-page-shifts" onToggle={(event) => expand(event.currentTarget.open)}>
          <summary>
            {t('doPageMovement')} · {changes.toLocaleString(locale)}
          </summary>
          {expanded && <PageTransitions groups={transitions} text={text} scope={scope} />}
        </details>
      )}
      <div className="do-page-table">
        <DataTable
          caption={t('doLandingPages')}
          rows={pages.filter((page) => page.terms.some((row) => matchesTerm(row, text)))}
          identify={(page) => page.url}
          empty={<p className="feature-pad sub">{t(pages.length ? 'docEmptyFilter' : 'doNoPages')}</p>}
          columns={[
            {
              id: 'page',
              title: t('doLanding'),
              mobile: true,
              sort: (page) => page.url,
              display: (page) => (
                <Button
                  variant="link"
                  aria-expanded={page.url === selected}
                  aria-label={t('doPageTerms', { domain: page.url })}
                  onClick={() => select(page.url === selected ? undefined : page.url)}
                >
                  <bdi>{page.url}</bdi>
                  <Icon name={page.url === selected ? 'up' : 'expand'} />
                </Button>
              ),
            },
            {
              id: 'keywords',
              title: t('kwTotal'),
              numeric: true,
              mobile: true,
              sort: (page) => page.terms.length,
              display: (page) => page.terms.length.toLocaleString(locale),
            },
            {
              id: 'best',
              title: t('doBestRank'),
              numeric: true,
              sort: (page) => page.best,
              display: (page) => page.best,
            },
            {
              id: 'top10',
              title: t('kwTopTen'),
              numeric: true,
              sort: (page) => page.topTen,
              display: (page) => page.topTen,
            },
            {
              id: 'clicks',
              title: t(imported ? 'doTraffic' : 'doEstimateShort'),
              numeric: true,
              mobile: true,
              sort: (page) => page.traffic ?? page.clicks ?? -1,
              display: (page) =>
                page.clicks === null && page.traffic === null ? (
                  '–'
                ) : (
                  <div className="cell-label">
                    {(page.traffic ?? page.clicks)?.toLocaleString(locale)}
                    <span className="sub">
                      {imported ? page.trafficCount : page.estimated} / {page.terms.length}
                    </span>
                    {page.trafficGroups.change !== null && (
                      <span
                        className="sub"
                        title={t('doTrafficDelta', { n: page.trafficGroups.paired.length })}
                      >
                        <span className="sr">{t('doTrafficChange')} </span>
                        {page.trafficGroups.change.toLocaleString(locale, { signDisplay: 'exceptZero' })}
                        {' · '}
                        {page.trafficGroups.paired.length.toLocaleString(locale)}
                      </span>
                    )}
                  </div>
                ),
            },
            {
              id: 'paired',
              title: t('doComparable'),
              numeric: true,
              sort: (page) => page.paired,
              display: (page) => page.paired,
            },
            {
              id: 'up',
              title: t('dmImproved'),
              numeric: true,
              sort: (page) => (page.paired ? page.up : -1),
              display: (page) => (page.paired ? <span className="do-up">{page.up}</span> : '–'),
            },
            {
              id: 'down',
              title: t('dmFell'),
              numeric: true,
              sort: (page) => (page.paired ? page.down : -1),
              display: (page) => (page.paired ? <span className="do-down">{page.down}</span> : '–'),
            },
          ]}
          detail={(page) =>
            page.url === selected && (
              <div className="do-page-detail">
                <div className="feature-row split">
                  <a href={page.url} rel="noopener noreferrer" target="_blank">
                    <bdi>{page.url}</bdi>
                  </a>
                  <span className="sub">
                    {t('doTopTenCount', { n: page.topTen })} · {t('doBestRank')} {page.best}
                    {page.paired > 0 && (
                      <>
                        {' '}
                        · {t('doComparable')} {page.paired} · {t('dmImproved')} {page.up} · {t('dmFell')}{' '}
                        {page.down}
                      </>
                    )}
                  </span>
                </div>
                {page.trafficGroups.change !== null && (
                  <span className="sub">
                    {t('doTrafficChange')} ·{' '}
                    {page.trafficGroups.change.toLocaleString(locale, { signDisplay: 'exceptZero' })}
                    {' · '}
                    {t('doTrafficDelta', { n: page.trafficGroups.paired.length })}
                  </span>
                )}
                <RankingTable
                  {...scope}
                  rows={page.terms}
                  caption={t('doPageTerms', { domain: page.url })}
                />
              </div>
            )
          }
        />
      </div>
    </Panel>
  )
}

type Groups = ReturnType<typeof pageTransitions>
function PageTransitions({ groups, text, scope }: { groups: Groups; text: string; scope: Scope }) {
  const { t, locale } = usePage()
  const [picked, choose] = useState<Groups[number]['id']>()
  const available = groups
    .map(({ id, rows }) => ({ id, rows: rows.filter((row) => matchesTerm(row, text)) }))
    .filter(({ rows }) => rows.length)
  const current = available.find(({ id }) => id === picked) ?? available[0]
  if (!current) return <p className="feature-pad sub">{t('docEmptyFilter')}</p>
  return (
    <>
      <div className="stack compact feature-pad">
        <p className="sub">{t('doPageMovementNote')}</p>
        <Segments
          label={t('doPageMovement')}
          value={current.id}
          change={choose}
          options={available.map(({ id, rows }) => ({
            value: id,
            label: t(id) + ' · ' + rows.length.toLocaleString(locale),
          }))}
        />
      </div>
      <RankingTable
        key={current.id}
        {...scope}
        rows={current.rows}
        caption={t('doPageMovement')}
        includePrior
      />
    </>
  )
}
