import { useState, type ReactNode } from 'react'
import { Badge, Icon, Pager, Segments, Table, UrlLink } from '@crawlfoundry/ui'
import {
  featureKeys,
  type Detail,
  type KeywordId,
  type PageElement,
  type Result,
  type SerpFeatures,
  type SerpMoves,
} from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { usePage } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { readingLabel } from './keyword-library-data.ts'
import { featureNames, stateNames } from './rank-features-fields.tsx'
import { Paged } from './paged.tsx'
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

type Hit = Result & { host: string; own: boolean; text: string | null }

// A readable stand-in for a missing page title: domain and path words.
function readable(url: string, host: string) {
  const words = decodeURIComponent(new URL(url).pathname)
    .split('/')
    .filter(Boolean)
    .map((part) => part.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' '))
  return [host, ...words].join(' › ')
}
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
  // Newer measurements keep title and description of page 1 as page elements.
  const elements = new Map<string, PageElement>()
  // Matched by place, because shortened addresses of one host are the same.
  const places = new Map<number, PageElement>()
  for (const e of result?.value.page ?? []) {
    if (e.url && !elements.has(e.url)) elements.set(e.url, e)
    if (e.organic !== null) places.set(e.organic, e)
  }
  // The hosts below carry no www., so the website needs its name without it as well.
  const home = marketDomain(site.domain)
  const hits: Hit[] = (result?.value.results ?? []).map((r) => {
    const host = new URL(r.url).hostname.replace(/^www\./, '')
    const element =
      (r.organic === null ? undefined : places.get(r.organic)) ??
      (r.cut ? undefined : elements.get(r.url))
    return {
      ...r,
      title: r.title ?? element?.title ?? null,
      text: element?.text ?? null,
      host,
      own: host === home || host.endsWith('.' + home),
    }
  })
  // In a window (without an id) the hits turn pages of their own.
  const size = id ? paging.size : Math.max(1, hits.length)
  const pages = Math.max(1, Math.ceil(hits.length / size))
  const page = Math.min(paging.page, pages)
  const shown = hits.slice((page - 1) * size, page * size)
  const before = new Map(moves.data?.urls.map((u) => [u.url, u.previous]) ?? [])
  const hosts = new Map(moves.data?.hosts.map((h) => [h.host, h]) ?? [])
  const compared = !!moves.data?.previousAt && moves.data.measuredAt === result?.observedAt
  const figures = { before, hosts, compared }
  return (
    <section className="panel kp-results kl-results" aria-label={t('kwSerp')}>
      <header className="kp-chart-head">
        <h2>{t('kwSerp')}</h2>
        {result && (
          <span className="sub kp-measured" title={t(readingLabel(result.source))}>
            {t('kpMeasuredShort', {
              depth: result.value.depth,
              date: new Date(result.observedAt).toLocaleDateString(locale),
            })}
          </span>
        )}
        {result && <FeatureChips features={result.value.features} />}
        <span className="kp-chart-end">
          {action}
          {result && phrase && (
            <Segments
              label={t('kpView')}
              value={view}
              change={setView}
              options={[
                { value: 'list', label: t('kpList') },
                { value: 'google', label: t('kpGoogle') },
              ]}
            />
          )}
        </span>
      </header>
      {result?.value.unknown && (
        <p className="sub">{t('srpUnknownPlaces', { places: result.value.unknown.join(', ') })}</p>
      )}
      {!result ? (
        <p className="kp-none">–</p>
      ) : !id ? (
        <Paged items={hits} most={10}>
          {(some) => <HitTable hits={some} />}
        </Paged>
      ) : view === 'list' || !phrase ? (
        <HitTable hits={shown} figures={figures} />
      ) : (
        <GooglePage
          phrase={phrase}
          hits={shown}
          all={hits}
          depth={result.value.depth}
          uncertain={!!result.value.unknown}
          features={result.value.features}
          figures={figures}
        />
      )}
      {id && hits.length > 10 && (
        <div className="kp-pager">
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
  if (!figures.compared || hit.organic === null || hit.cut) return <span className="kt-nil">·</span>
  const prior = figures.before.get(hit.url)
  if (prior == null) return <span className="kt-move up">{t('klNew')}</span>
  const change = prior - hit.organic
  if (!change) return <span className="kt-nil">±0</span>
  return (
    <span
      className={'kt-move ' + (change > 0 ? 'up' : 'down')}
      title={t('kpMovedFrom', { rank: prior })}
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
    <span className="kp-host" title={t('klHostHint', { keywords: host.keywords, top: host.topTen })}>
      <b>{host.keywords.toLocaleString(locale)}</b>
      <span className="sub"> · {t('kpTopTen', { count: host.topTen.toLocaleString(locale) })}</span>
    </span>
  )
}

// Without figures only the results themselves, as in a window.
function HitTable({ hits, figures }: { hits: readonly Hit[]; figures?: Figures }) {
  const { t, site } = usePage()
  return (
    <div className="kp-table">
      <Table caption={t('kwSerp')}>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>{t('kpResult')}</th>
            {figures && <th className="num">{t('klMovement')}</th>}
            {figures && <th className="num">{t('klHostFigures')}</th>}
          </tr>
        </thead>
        <tbody>
          {hits.map((hit) => (
            <tr key={hit.absolute} className={hit.own ? 'own' : undefined}>
              <td className="num">
                <b>{hit.organic ?? '·'}</b>
              </td>
              <td>
                <span className="kp-hit">
                  <b>{hit.title ?? readable(hit.url, hit.host)}</b>
                  <span className="kp-hit-url">
                    {hit.cut ? <CutAddress host={hit.host} /> : <UrlLink url={hit.url} host />}
                    {hit.own && <Badge tone="blue">{site.domain}</Badge>}
                  </span>
                </span>
              </td>
              {figures && (
                <>
                  <td className="num">
                    <Move hit={hit} figures={figures} />
                  </td>
                  <td className="num">
                    <HostFigures hit={hit} figures={figures} />
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

// Present SERP features as named chips in the card head. Unknown and absent
// features are left out.
function FeatureChips({ features }: { features: SerpFeatures | undefined }) {
  const { t } = usePage()
  const shown = featureKeys.filter((key) => {
    const state = features?.[key]
    return state === 'own' || state === 'other' || state === 'present'
  })
  if (!shown.length) return null
  return (
    <span className="kp-features" role="group" aria-label={t('rfTitle')}>
      {shown.map((key) => {
        const state = features?.[key] ?? 'unknown'
        const label = t('kpFeatureState', { name: t(featureNames[key]), state: t(stateNames[state]) })
        return (
          <span key={key} className={'kp-feature ' + state} title={label}>
            <i />
            {t(featureNames[key])}
            <span className="sr"> · {t(stateNames[state])}</span>
          </span>
        )
      })}
    </span>
  )
}

// The results as a search page in a browser frame, over the full card width:
// the Google column on the left and each hit's competitor figures beside it.
// Titles, addresses and ranks come from the stored measurement only.
function GooglePage({
  phrase,
  hits,
  all,
  depth,
  uncertain,
  features,
  figures,
}: {
  phrase: string
  hits: Hit[]
  all: Hit[]
  depth: number
  uncertain: boolean
  features: SerpFeatures | undefined
  figures: Figures
}) {
  const { t, locale } = usePage()
  const query = 'google.com/search?q=' + encodeURIComponent(phrase).replace(/%20/g, '+')
  const own = all.find((hit) => hit.own && hit.organic !== null)
  const counts = new Map<string, number>()
  for (const hit of all) counts.set(hit.host, (counts.get(hit.host) ?? 0) + 1)
  const several = [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1])
  return (
    <div className="kp-google">
      <div className="kp-google-bar">
        <span className="kp-google-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="kp-google-url">
          <Icon name="globe" />
          <bdi>{query}</bdi>
        </span>
      </div>
      <dl className="kp-google-sum">
        <div>
          <dt>{t('kpOwnRank')}</dt>
          <dd>
            {own ? <b>#{own.organic}</b> : uncertain ? t('srpUnknown') : t('kpOwnNone', { depth })}
          </dd>
        </div>
        <div>
          <dt>{t('kpMultiHosts')}</dt>
          <dd>
            {several.length
              ? several
                  .slice(0, 3)
                  .map(([host, n]) => host + ' ×' + n)
                  .join(' · ')
              : t('kpNone')}
          </dd>
        </div>
        <div>
          <dt>{t('rfTitle')}</dt>
          <dd>
            <FeatureChips features={features} />
            {!featureKeys.some((key) => ['own', 'other', 'present'].includes(features?.[key] ?? '')) &&
              t('kpNone')}
          </dd>
        </div>
      </dl>
      <div className="kp-google-page">
        <div className="kp-google-head">
          <span className="kp-google-logo" aria-hidden="true">
            <i>G</i>
            <i>o</i>
            <i>o</i>
            <i>g</i>
            <i>l</i>
            <i>e</i>
          </span>
          <span className="kp-google-query">
            <bdi>{phrase}</bdi>
            <Icon name="search" />
          </span>
        </div>
        <ol className="kp-google-results" aria-label={t('kwSerp')}>
          {hits.map((hit) => {
            const host = figures.hosts.get(hit.host) ?? figures.hosts.get('www.' + hit.host)
            return (
              <li key={hit.absolute} className={hit.own ? 'own' : undefined}>
                <div className="kp-google-hit">
                  <span className="kp-google-site">
                    <span className="kp-google-icon" aria-hidden="true">
                      {hit.host.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="kp-google-host">
                      <b>{hit.host}</b>
                      <span className="sub">
                        {hit.cut ? (
                          <CutAddress />
                        ) : (
                          <bdi>{decodeURIComponent(new URL(hit.url).pathname)}</bdi>
                        )}
                      </span>
                    </span>
                  </span>
                  {hit.cut ? (
                    <span className="kp-google-title">{hit.title ?? hit.host}</span>
                  ) : (
                    <a
                      href={hit.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="kp-google-title"
                    >
                      {hit.title ?? readable(hit.url, hit.host)}
                    </a>
                  )}
                  {hit.text && <p className="kp-google-text">{hit.text}</p>}
                </div>
                <dl className="kp-google-side">
                  <div>
                    <dt>{t('kwPosition')}</dt>
                    <dd>
                      <b>{hit.organic === null ? '·' : '#' + hit.organic}</b>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('kpRivalKeywords')}</dt>
                    <dd>{host ? host.keywords.toLocaleString(locale) : '–'}</dd>
                  </div>
                  <div>
                    <dt>{t('kpRivalTop')}</dt>
                    <dd>{host ? host.topTen.toLocaleString(locale) : '–'}</dd>
                  </div>
                  <div>
                    <dt>{t('kpRivalMove')}</dt>
                    <dd>
                      <Move hit={hit} figures={figures} />
                    </dd>
                  </div>
                </dl>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}
