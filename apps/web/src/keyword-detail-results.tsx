import { useState, type ReactNode } from 'react'
import { Badge, Icon, Pager, Segments, Table, UrlLink } from '@crawlfoundry/ui'
import type { Detail, KeywordId, Result, SerpMoves } from '@crawlfoundry/contracts/keywords'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { displayDate, usePage } from './context.ts'
import { readingLabel } from './keyword-library-data.ts'
import { FeatureValues } from './rank-features-fields.tsx'
import { detailPagerText } from './keyword-detail-pager.ts'

// Movement of each hit since the measurement before and, per domain, how many
// saved keywords it ranks for. Both come from stored SERP data only.
function useSerpMoves(id: KeywordId | undefined) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['serp-moves', id],
    async (signal) => {
      if (!id) throw new RequestError('not_found')
      const res = await client.keywordSerpMoves(id, signal)
      if (res.workspaceId !== site.workspaceId || res.keywordId !== id)
        throw new RequestError('forbidden')
      return res
    },
    !!id,
  )
}

type Hit = Result & { host: string; own: boolean }
type View = 'list' | 'google'

// The stored search results: a table or the page as Google shows it, both with
// the movement of each hit and the figures of its domain, ten hits per page.
// Without a keyword id (saved results in a dialog) every hit is listed at once.
export function SearchResults({
  data,
  id,
  phrase,
  action,
}: {
  data: Pick<Detail, 'results'>
  id?: KeywordId | undefined
  phrase?: string | undefined
  action?: ReactNode
}) {
  const { site, t, locale } = usePage()
  const moves = useSerpMoves(id)
  const [view, setView] = useState<View>('list')
  const [paging, setPaging] = useState({ page: 1, size: 10 })
  const result = data.results
  const hits: Hit[] = (result?.value.results ?? []).map((r) => {
    const host = new URL(r.url).hostname.replace(/^www\./, '')
    return { ...r, host, own: host === site.domain || host.endsWith('.' + site.domain) }
  })
  const size = id ? paging.size : Math.max(1, hits.length)
  const pages = Math.max(1, Math.ceil(hits.length / size))
  const page = Math.min(paging.page, pages)
  const shown = hits.slice((page - 1) * size, page * size)
  const before = new Map(moves.data?.urls.map((u) => [u.url, u.previous]) ?? [])
  const hosts = new Map(moves.data?.hosts.map((h) => [h.host, h]) ?? [])
  const compared = !!moves.data?.previousAt
  const figures = { before, hosts, compared }
  return (
    <section className="panel kd-results kl-results" aria-label={t('kwSerp')}>
      <header className="kd-chart-head">
        <h2>{t('kwSerp')}</h2>
        {result && (
          <span className="sub">
            {t('kdTop', {
              depth: result.value.depth,
              date: displayDate(result.observedAt, locale),
            })}{' '}
            · {t(readingLabel(result.source))}
          </span>
        )}
        <span className="kd-chart-end">
          {action}
          {result && phrase && (
            <Segments
              label={t('kdView')}
              value={view}
              change={setView}
              options={[
                { value: 'list', label: t('kdList') },
                { value: 'google', label: t('kdGoogle') },
              ]}
            />
          )}
        </span>
      </header>
      {result && <FeatureValues features={result.value.features} />}
      {!result ? (
        <p className="kd-none">–</p>
      ) : view === 'list' || !phrase ? (
        <HitTable hits={shown} figures={figures} />
      ) : (
        <GooglePage phrase={phrase} hits={shown} figures={figures} />
      )}
      {id && hits.length > 10 && (
        <div className="kd-pager">
          <Pager
            page={page}
            pageSize={paging.size}
            total={hits.length}
            sizes={[10, 25, 50, 100]}
            change={(next) => setPaging({ page: next.page, size: next.pageSize })}
            text={detailPagerText(t, locale)}
          />
        </div>
      )}
    </section>
  )
}

type Figures = {
  before: Map<string, number | null>
  hosts: Map<string, SerpMoves['hosts'][number]>
  compared: boolean
}
function Move({ hit, figures }: { hit: Hit; figures: Figures }) {
  const { t } = usePage()
  if (!figures.compared || hit.organic === null) return <span className="kt-nil">·</span>
  const prior = figures.before.get(hit.url)
  if (prior == null) return <span className="kt-move up">{t('klNew')}</span>
  const change = prior - hit.organic
  if (!change) return <span className="kt-nil">±0</span>
  return (
    <span
      className={'kt-move ' + (change > 0 ? 'up' : 'down')}
      title={t('kdMovedFrom', { rank: prior })}
    >
      {change > 0 ? '▲' : '▼'}
      {Math.abs(change)}
    </span>
  )
}
function HostFigures({ hit, figures }: { hit: Hit; figures: Figures }) {
  const { t, locale } = usePage()
  const host = figures.hosts.get(hit.host) ?? figures.hosts.get('www.' + hit.host)
  if (!host) return <span className="kt-nil">–</span>
  return (
    <span className="kd-host" title={t('klHostHint', { keywords: host.keywords, top: host.topTen })}>
      <b>{host.keywords.toLocaleString(locale)}</b>
      <span className="sub"> · {t('kdTopTen', { count: host.topTen.toLocaleString(locale) })}</span>
    </span>
  )
}

function HitTable({ hits, figures }: { hits: Hit[]; figures: Figures }) {
  const { t, site } = usePage()
  return (
    <div className="kd-table">
      <Table caption={t('kwSerp')}>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>{t('kdResult')}</th>
            <th className="num">{t('klMovement')}</th>
            <th className="num">{t('klHostFigures')}</th>
          </tr>
        </thead>
        <tbody>
          {hits.map((hit) => (
            <tr key={hit.absolute} className={hit.own ? 'own' : undefined}>
              <td className="num">
                <b>{hit.organic ?? '·'}</b>
              </td>
              <td>
                <span className="kd-hit">
                  {hit.title && <b>{hit.title}</b>}
                  <span className="kd-hit-url">
                    <UrlLink url={hit.url} host />
                    {hit.own && <Badge tone="teal">{site.domain}</Badge>}
                  </span>
                </span>
              </td>
              <td className="num">
                <Move hit={hit} figures={figures} />
              </td>
              <td className="num">
                <HostFigures hit={hit} figures={figures} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

// The results as a search page in a browser frame. Titles, addresses and
// ranks come from the stored measurement; nothing is invented.
function GooglePage({ phrase, hits, figures }: { phrase: string; hits: Hit[]; figures: Figures }) {
  const { t } = usePage()
  const query = 'google.com/search?q=' + encodeURIComponent(phrase).replace(/%20/g, '+')
  return (
    <div className="kd-google">
      <div className="kd-google-bar">
        <span className="kd-google-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="kd-google-url">
          <Icon name="globe" />
          <bdi>{query}</bdi>
        </span>
      </div>
      <div className="kd-google-page">
        <div className="kd-google-head">
          <span className="kd-google-logo" aria-hidden="true">
            <i>G</i>
            <i>o</i>
            <i>o</i>
            <i>g</i>
            <i>l</i>
            <i>e</i>
          </span>
          <span className="kd-google-query">
            <bdi>{phrase}</bdi>
            <Icon name="search" />
          </span>
        </div>
        <ol className="kd-google-results" aria-label={t('kwSerp')}>
          {hits.map((hit) => (
            <li key={hit.absolute} className={hit.own ? 'own' : undefined}>
              <span className="kd-google-site">
                <span className="kd-google-icon" aria-hidden="true">
                  {hit.host.slice(0, 1).toUpperCase()}
                </span>
                <span className="kd-google-host">
                  <b>{hit.host}</b>
                  <span className="sub">
                    <bdi>{new URL(hit.url).pathname}</bdi>
                  </span>
                </span>
                <span className="kd-google-rank">
                  <Move hit={hit} figures={figures} />
                  <b>{hit.organic === null ? '·' : '#' + hit.organic}</b>
                </span>
              </span>
              <a href={hit.url} target="_blank" rel="noopener noreferrer" className="kd-google-title">
                {hit.title ?? hit.url}
              </a>
              <span className="kd-google-figures">
                <HostFigures hit={hit} figures={figures} />
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
