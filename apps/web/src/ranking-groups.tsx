import { useState } from 'react'
import { Badge, Button, DataTable, Segments } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { MarketInfo } from './keyword-library-view.tsx'
import { regionParams } from './keyword-research-opportunities.ts'
import {
  landingPages,
  multiplePages,
  organicSample,
  pageSwitches,
  rankingRivals,
  type Ranking,
} from './ranking-data.ts'
import { Evidence, Keyword, RankUrl, RankingList, Reading, SavedResults } from './ranking-evidence.tsx'

type Group = NonNullable<Search['rnGroup']>
const labels = {
  url: 'klURL',
  topic: 'kwTopic',
  directory: 'rnDirectory',
  multi: 'rnMulti',
  switch: 'rnChanges',
} as const

export function PageGroups({ rows }: { rows: Ranking[] }) {
  const { t, search, go, path } = usePage()
  const by = search.rnGroup ?? 'url'
  return (
    <>
      <div className="feature-toolbar">
        <Segments<Group>
          label={t('rnGroup')}
          value={by}
          options={(['url', 'topic', 'directory', 'multi', 'switch'] as const).map((value) => ({
            value,
            label: t(labels[value]),
          }))}
          change={(rnGroup) => go(path, { ...search, rnGroup })}
        />
      </div>
      {by === 'multi' ? (
        <Multiple rows={rows} />
      ) : by === 'switch' ? (
        <Changes rows={rows} />
      ) : (
        <Groups key={by} rows={rows} by={by} />
      )}
    </>
  )
}

function Groups({ rows, by }: { rows: Ranking[]; by: 'url' | 'topic' | 'directory' }) {
  const { t, locale } = usePage()
  const [expanded, expand] = useState<string>()
  const groups = landingPages(rows, by)
  const title = t(labels[by])
  return (
    <>
      <p className="rn-body sub">
        {t(by === 'directory' ? 'rnDirectoryScope' : by === 'topic' ? 'rnTopicScope' : 'rnGroupScope')}
      </p>
      <RankingList rows={groups}>
        {(visible) => (
          <DataTable
            caption={title}
            rows={visible}
            identify={({ group }) => group ?? ''}
            columns={[
              {
                id: 'group',
                title,
                mobile: true,
                display: ({ group }) => {
                  const label = group ?? t('krNoTopics')
                  const selected = (group ?? '') === expanded
                  return (
                    <Button
                      className="rn-expand"
                      variant="link"
                      icon={selected ? 'up' : 'down'}
                      aria-expanded={selected}
                      aria-label={t('rnGroupTerms', { group: label })}
                      onClick={() => expand(selected ? undefined : (group ?? ''))}
                    >
                      <bdi>{label}</bdi>
                    </Button>
                  )
                },
              },
              {
                id: 'keywords',
                title: t('kwTrackAll'),
                mobile: true,
                numeric: true,
                display: ({ keywords, measured, found }) => (
                  <>
                    {keywords.length.toLocaleString(locale)}
                    {measured < keywords.length && (
                      <div className="sub">
                        {t('rnMeasuredCount', { n: measured, total: keywords.length })}
                      </div>
                    )}
                    {found < measured && <div className="sub">{t('rnFoundCount', { n: found })}</div>}
                  </>
                ),
              },
              {
                id: 'mean',
                title: t('rnMean'),
                numeric: true,
                mobile: true,
                display: ({ average }) =>
                  average?.toLocaleString(locale, { maximumFractionDigits: 1 }) ?? '–',
              },
              {
                id: 'clicks',
                title: t('rnClicks'),
                numeric: true,
                display: ({ clicks, volumes, eligible }) => (
                  <>
                    {clicks?.toLocaleString(locale) ?? '–'}
                    {volumes < eligible && (
                      <div className="sub">{t('rnVolumeCount', { n: volumes })}</div>
                    )}
                  </>
                ),
              },
            ]}
            detail={({ group, keywords }) =>
              (group ?? '') === expanded && <TermList items={keywords.map((entry) => ({ entry }))} />
            }
            empty={<div className="feature-pad sub">{t('rnNoPages')}</div>}
          />
        )}
      </RankingList>
    </>
  )
}

type Term = { entry: Ranking; url?: string; organic?: number }
function TermList({ items }: { items: Term[] }) {
  const { t } = usePage()
  return (
    <div className="feature-list rn-terms">
      <RankingList rows={items}>
        {(visible) =>
          visible.map(({ entry, url, organic }) => (
            <div key={entry.row.id} className="rn-term">
              <Keyword entry={entry} />
              <div>
                {entry.position ? <Evidence point={entry.position} /> : t('rnMissing')}
                {url && organic != null && (
                  <div className="feature-row">
                    <RankUrl url={url} rank={organic} />
                    {entry.position?.organic != null && <Badge tone="teal">{t('rnBothFound')}</Badge>}
                  </div>
                )}
              </div>
              <SavedResults entry={entry} />
            </div>
          ))
        }
      </RankingList>
    </div>
  )
}

function Changes({ rows }: { rows: Ranking[] }) {
  const { t, search } = usePage()
  const changes = pageSwitches(rows, search.rnDepth)
  return (
    <>
      <p className="rn-body sub">{t('rnChangesScope')}</p>
      <RankingList rows={changes}>
        {(visible) => (
          <DataTable
            caption={t('rnChanges')}
            rows={visible}
            identify={({ entry, after }) => entry.row.id + '-' + after.observedAt}
            columns={[
              {
                id: 'keyword',
                title: t('keyword'),
                mobile: true,
                display: ({ entry }) => <Keyword entry={entry} />,
              },
              {
                id: 'change',
                title: t('rnChanges'),
                mobile: true,
                display: ({ entry, before, after }) => (
                  <div className="rn-change">
                    <div>
                      <strong>{t('dmEarlier')}</strong>
                      <Evidence point={before} />
                      <SavedResults entry={entry} point={before} />
                    </div>
                    <div>
                      <strong>{t('rnCurrent')}</strong>
                      <Evidence point={after} />
                      <SavedResults entry={entry} point={after} />
                    </div>
                  </div>
                ),
              },
            ]}
            empty={<div className="feature-pad sub">{t('rnNoChanges')}</div>}
          />
        )}
      </RankingList>
    </>
  )
}

function Multiple({ rows }: { rows: Ranking[] }) {
  const { t, site } = usePage()
  const sample = organicSample(rows, site.domain)
  const multiple = sample.flatMap(({ entry, hits }) => {
    const pages = multiplePages(hits, site.domain)
    return pages.length ? [{ entry, pages }] : []
  })
  return (
    <>
      <p className="rn-body sub">
        {t('rnSerpCount', { n: sample.length, total: rows.length })}{' '}
        {multiple.length > 0 && t('rnCannibal')}
      </p>
      <RankingList rows={multiple}>
        {(visible) => (
          <DataTable
            caption={t('rnMultiple')}
            rows={visible}
            identify={({ entry }) => entry.row.id}
            columns={[
              {
                id: 'keyword',
                title: t('keyword'),
                mobile: true,
                display: ({ entry }) => (
                  <>
                    <Keyword entry={entry} />
                    <SavedResults entry={entry} />
                  </>
                ),
              },
              {
                id: 'urls',
                title: t('rnMultiple'),
                mobile: true,
                display: ({ entry, pages }) => (
                  <div className="stack compact">
                    {pages.map(([url, rank]) => (
                      <RankUrl key={url} url={url} rank={rank} />
                    ))}
                    {entry.position && <Reading point={entry.position} />}
                  </div>
                ),
              },
            ]}
            empty={
              <div className="feature-pad sub">{t(sample.length ? 'rnNoMultiple' : 'rnNoResults')}</div>
            }
          />
        )}
      </RankingList>
    </>
  )
}

export function RankingRivals({ rows }: { rows: Ranking[] }) {
  const { t, site, openSite, search } = usePage()
  const [expanded, expand] = useState<string>()
  const sample = organicSample(rows, site.domain)
  const rivals = rankingRivals(sample, site.domain)
  return (
    <>
      <p className="feature-pad sub">
        {t('rnSerpCount', { n: sample.length, total: rows.length })} {t('rnRivalScope')}
      </p>
      <RankingList rows={rivals}>
        {(visible) => (
          <DataTable
            caption={t('rnRivals')}
            rows={visible}
            identify={({ id }) => id}
            columns={[
              {
                id: 'host',
                title: t('rnRivals'),
                mobile: true,
                display: ({ id, host, row }) => (
                  <>
                    <Button
                      className="rn-expand"
                      variant="link"
                      icon={expanded === id ? 'up' : 'down'}
                      aria-expanded={expanded === id}
                      aria-label={t('rnGroupTerms', { group: host })}
                      onClick={() => expand(expanded === id ? undefined : id)}
                    >
                      <bdi>{host}</bdi>
                    </Button>
                    <MarketInfo row={row} />
                    {site.modules?.includes('competition') && (
                      <Button
                        variant="link"
                        className="rn-open"
                        aria-label={t('rnCompareDomain', { domain: host })}
                        onClick={() =>
                          openSite(site, '/domains', {
                            ...regionParams(row),
                            kwLocation: row.location ?? undefined,
                            term: host,
                            origin: 'tracking',
                            rnDepth: search.rnDepth,
                            zeit: search.zeit,
                          })
                        }
                      >
                        {t('rnCompareShort')}
                      </Button>
                    )}
                  </>
                ),
              },
              {
                id: 'sample',
                title: t('rnSample'),
                mobile: true,
                numeric: true,
                display: ({ matches, total }) => t('rnSampleCount', { n: matches.length, total }),
              },
              {
                id: 'shared',
                title: t('dmShared'),
                mobile: true,
                numeric: true,
                display: ({ shared }) => shared,
              },
            ]}
            detail={({ id, matches }) => id === expanded && <TermList items={matches} />}
            empty={
              <div className="feature-pad sub">{t(sample.length ? 'rnNoRivals' : 'rnNoResults')}</div>
            }
          />
        )}
      </RankingList>
    </>
  )
}
