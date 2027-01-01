import { cpcText } from './keyword-discovery-table.tsx'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, Loading, Notice, Select, TimeChart, UrlLink, urlPath } from '@crawlfoundry/ui'
import type { KeywordHistory, RankingRow } from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { googleEvents } from './google-events.ts'
import { Paged } from './paged.tsx'
import { CutAddress } from './cut-address.tsx'
import { Delta, RowChange, dayLabel } from './rankings-cards.tsx'
import { DoubtNote, SearchedNote, useDoubtText } from './rank-doubt.tsx'
import { Features, Place } from './rankings-table.tsx'
import { useHistory, type Rankings } from './rankings-data.ts'
import { rangeName } from './period-range.ts'
import { priceText, type Price } from './rankings-measure.tsx'
import { OriginFigure } from './supplier-value.tsx'

const day = 86400000

// The keyword detail (E2): position, ranking page, one history with competitors
// as thin lines, the page band on the same time axis, the top ten of any
// measurement in the history with every page as a link and one line of facts.
// Arrow keys move through the table.
export function RankingDetail({
  r,
  row,
  count,
  index,
  move,
  close,
  measure,
  price,
  untrack,
}: {
  r: Rankings
  row: RankingRow
  count: number
  index: number
  move: (index: number) => void
  close: () => void
  measure: ((id: string) => void) | undefined
  price: Price | undefined
  untrack: ((id: string) => void) | undefined
}) {
  const { t, locale, client, site, generation } = usePage()
  const history = useHistory(r, row.id)
  const doubtText = useDoubtText()
  // Only for the cost per click, the history carries everything else.
  const detail = useQuery({
    queryKey: ['rankings', generation, site.workspaceId, site.accessRevision, 'keyword', row.id],
    queryFn: ({ signal }) => client.keyword(row.id, signal),
    retry: false,
  })
  const [shown, setShown] = useState<string[]>([])
  const [point, setPoint] = useState<string>()
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, select, textarea')) return
      if (event.key === 'ArrowRight' && index < count - 1) move(index + 1)
      if (event.key === 'ArrowLeft' && index > 0) move(index - 1)
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [index, count, move])
  useEffect(() => setPoint(undefined), [row.id])
  const device = t(row.device === 'mobile' ? 'rkMobile' : 'rkDesktop')
  const data = history.data
  const known = detail.data?.entry.metrics ?? undefined
  const cpc = row.cpc ?? known?.value.cpc
  const parts = [
    <div key="course" className="rk-detail-course">
      <div className="rk-detail-head">
        <div>
          <span className="rk-label">{t('rkPositionOn', { device })}</span>
          <span className="rk-big">
            <b>{row.position ?? '–'}</b>
            <RowChange row={row} />
          </span>
          <DoubtNote doubt={row.doubt} />
        </div>
        <div className="rk-detail-url">
          <span className="rk-label">{t('rkUrl')}</span>
          {row.url ? (
            <UrlLink url={row.url} />
          ) : row.position !== null ? (
            <CutAddress />
          ) : (
            <span className="rk-nil">
              {row.depth === null
                ? t(row.measurement === 'measuring' ? 'rkMeasuring' : 'rkNeverMeasured')
                : t('rkNotFound', { depth: row.depth })}
            </span>
          )}
        </div>
      </div>
      {row.doubt && <p className="sub">{doubtText(row)}</p>}
      <SearchedNote searched={row.doubt ? row.doubt.searched : detail.data?.results?.value.searched} />
      {history.isError ? (
        <Notice tone="red" title={t(errorLabel(history.error))} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : (
        <Timeline
          data={data}
          r={r}
          doubted={!!row.doubt}
          shown={shown}
          toggle={(h) => setShown(shown.includes(h) ? shown.filter((x) => x !== h) : [...shown, h])}
        />
      )}
    </div>,
    <section key="top" className="rk-serp">
      {data ? (
        <TopTen row={row} history={data} day={point} pick={setPoint} />
      ) : (
        !history.isError && <Loading label={t('loading')} />
      )}
      <dl className="rk-facts">
        <div>
          <dt>{t('rkVolume')}</dt>
          <dd>
            {row.volume === null ? (
              '–'
            ) : (
              <OriginFigure field="volume" source={row.volumeSource}>
                {row.volume.toLocaleString(locale)}
              </OriginFigure>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('rkCpc')}</dt>
          <dd>
            {cpc ? (
              <OriginFigure
                field="cpc"
                source={row.cpc ? row.cpcSource : known}
                original={cpc.currency === 'USD' ? cpcText(cpc, locale) : undefined}
              >
                {cpcText(cpc, locale, site.eurPerUsd)}
              </OriginFigure>
            ) : (
              '–'
            )}
          </dd>
        </div>
        <div>
          <dt>{t('rkPlace')}</dt>
          <dd>
            <Place row={row} />
          </dd>
        </div>
        <div>
          <dt>{t('rkSerp')}</dt>
          <dd>
            <Features row={row} />
          </dd>
        </div>
        <div>
          <dt>{t('rkBest')}</dt>
          <dd>{data?.urls.length ? Math.min(...data.urls.map((u) => u.best)) : '–'}</dd>
        </div>
        {row.searchConsole && (
          <>
            <div>
              <dt>{t('rkGscClicks')}</dt>
              <dd>{row.searchConsole.clicks.toLocaleString(locale)}</dd>
            </div>
            <div>
              <dt>{t('rkGscImpressions')}</dt>
              <dd>{row.searchConsole.impressions.toLocaleString(locale)}</dd>
            </div>
          </>
        )}
      </dl>
    </section>,
  ]
  return (
    <Dialog title={row.phrase} close={close} closeLabel={t('close')} dismissible settled>
      <div className="rk-detail">
        {/* Side by side, and one after the other where the screen is too small for both. */}
        <Paged items={parts} most={2}>
          {(shown) => <div className="rk-detail-parts">{shown}</div>}
        </Paged>
        <div className="actions">
          {untrack && (
            <Button variant="ghost" icon="unwatch" onClick={() => untrack(row.id)}>
              {t('rkUntrack')}
            </Button>
          )}
          <span className="sub rk-detail-step">
            {t('rkStep', { index: index + 1, count })} · {rangeName(t, r.range)}
          </span>
          {measure && (
            <Button icon="refresh" className="rk-price-button" onClick={() => measure(row.id)}>
              {t('rkMeasureNow')}
              {price !== undefined && <b>{priceText(price, locale, t)}</b>}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

function Timeline({
  data,
  r,
  doubted,
  shown,
  toggle,
}: {
  data: KeywordHistory
  r: Rankings
  doubted: boolean
  shown: string[]
  toggle: (host: string) => void
}) {
  const { t, locale } = usePage()
  const days = data.points.map((p) => p.day)
  const tick = dayLabel(locale, r.range)
  const others = data.competitors
    .filter((c) => shown.includes(c.host))
    .map((c) => {
      const at = new Map(c.points.map((p) => [p.day, p.position]))
      return { label: c.host, points: days.map((d) => ({ date: d, value: at.get(d) ?? null })) }
    })
  const urls = [...new Set(data.points.flatMap((p) => (p.url ? [p.url] : [])))]
  return (
    <section className="rk-detail-history">
      <header className="rk-detail-bar">
        <span className="rk-label">{t('rkHistoryRange', { range: rangeName(t, r.range) })}</span>
        <span className="rk-chips" role="group" aria-label={t('rkCompetitorLines')}>
          {data.competitors.slice(0, 6).map((c) => (
            <Button
              key={c.host}
              variant="ghost"
              className={
                'rk-chip' +
                (shown.includes(c.host)
                  ? ' other-' + (others.findIndex((o) => o.label === c.host) + 1)
                  : '')
              }
              aria-pressed={shown.includes(c.host)}
              title={c.host}
              onClick={() => toggle(c.host)}
            >
              <i aria-hidden="true" />
              <bdi>{c.host}</bdi>
            </Button>
          ))}
        </span>
      </header>
      {data.points.length ? (
        <>
          <div className="rk-detail-chart">
            <TimeChart
              title={t('rkHistoryOf', { keyword: data.keyword.phrase })}
              series={{
                label: t('rkOwnPosition'),
                points: data.points.map((p) => ({ date: p.day, value: p.position })),
              }}
              events={googleEvents(t, days, data.googleUpdates)}
              others={others}
              source="rankings"
              display={(v) => String(Math.round(v))}
              unavailable={t('rkNotFoundShort')}
              tick={tick}
              reverse
              floor={1}
              // Beside the top ten there is room for more, a doubt needs it for its reason.
              height={(innerWidth < 900 ? 160 : 200) - (doubted ? 70 : 0)}
            />
          </div>
          {urls.length > 0 && <UrlBand data={data} urls={urls} tick={tick} />}
        </>
      ) : (
        <p className="sub">{t('rkNoTimeline')}</p>
      )}
    </section>
  )
}

// Which own page ranked when: one coloured section per page on the time axis of the chart.
function UrlBand({
  data,
  urls,
  tick,
}: {
  data: KeywordHistory
  urls: string[]
  tick: (d: string) => string
}) {
  const { t } = usePage()
  const points = data.points
  const start = Date.parse(points[0]!.day)
  const end = Date.parse(points.at(-1)!.day)
  const span = Math.max(day, end - start)
  const parts: {
    url: string | null
    cut: boolean
    from: string
    to: string
    x: number
    w: number
  }[] = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!
    const last = parts.at(-1)
    const cut = !p.url && p.position !== null
    if (last?.url === p.url && last.cut === cut) {
      last.to = p.day
      continue
    }
    parts.push({ url: p.url, cut, from: p.day, to: p.day, x: 0, w: 0 })
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const next = parts[i + 1]
    const a = points.length === 1 ? 0 : (Date.parse(part.from) - start) / span
    const b = next ? (Date.parse(next.from) - start) / span : 1
    part.x = a * 100
    part.w = Math.max(0.6, (b - a) * 100)
  }
  return (
    <div className="rk-band">
      <span className="rk-label">{t('rkUrlShort')}</span>
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label={t('rkUrlBand')}>
        {parts.map((part, i) => {
          const label =
            (part.url ? urlPath(part.url) : t(part.cut ? 'rkUrlCut' : 'rkNotFoundShort')) +
            ' · ' +
            tick(part.from) +
            ' – ' +
            tick(part.to)
          return (
            <rect
              key={i}
              className={part.url ? 'url-' + ((urls.indexOf(part.url) % 4) + 1) : 'url-none'}
              x={part.x}
              width={part.w}
              height={10}
            >
              <title>{label}</title>
            </rect>
          )
        })}
      </svg>
      <ul className="rk-band-keys">
        {urls.slice(0, 4).map((url, i) => (
          <li key={url} className={'url-' + (i + 1)}>
            <i aria-hidden="true" />
            <UrlLink url={url} />
          </li>
        ))}
      </ul>
    </div>
  )
}

// The first ten organic results of one measurement, stored with the history.
// Changes compare each host with the measurement before.
function TopTen({
  row,
  history,
  day: chosen,
  pick,
}: {
  row: RankingRow
  history: KeywordHistory
  day: string | undefined
  pick: (day: string) => void
}) {
  const { t, locale, site } = usePage()
  const points = history.points.filter((p) => p.top10.length > 0)
  const index = Math.max(0, chosen ? points.findIndex((p) => p.day === chosen) : points.length - 1)
  const point = points[index]
  const before = points[index - 1]
  const date = (d: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(d))
  const head = (
    <header className="rk-detail-bar">
      <span className="rk-label">{t('rkTopAt')}</span>
      {points.length > 1 ? (
        <Select
          label={t('rkTopPoint')}
          value={point?.day ?? ''}
          options={points.map((p) => ({ value: p.day, label: date(p.day) })).toReversed()}
          change={pick}
        />
      ) : (
        point && <span className="sub rk-num">{date(point.day)}</span>
      )}
    </header>
  )
  if (!point)
    return (
      <>
        {head}
        <p className="sub">{t('rkNoResults')}</p>
      </>
    )
  const earlier = before?.top10.toSorted((a, b) => a.position - b.position)
  const rows: KeywordHistory['points'][number]['top10'] = [...point.top10]
  if (point.position !== null && point.url && !rows.some((x) => x.own))
    rows.push({ position: point.position, host: site.domain, url: point.url, own: true })
  const latest = point === points.at(-1)
  return (
    <>
      {head}
      <Paged items={rows} most={rows.length}>
        {(shown) => (
          <ol className="rk-top">
            {shown.map((x) => {
              const old = earlier
                ? (earlier.find((r) => r.url === x.url)?.position ??
                  earlier.find((r) => r.host === x.host)?.position ??
                  null)
                : undefined
              return (
                <li
                  key={x.position + x.url}
                  className={x.own ? 'own' : undefined}
                  aria-current={x.own ? 'true' : undefined}
                >
                  <span className="rk-num">{x.position}</span>
                  <b className="rk-truncate">{x.host}</b>
                  {x.cut ? <CutAddress /> : <UrlLink url={x.url} />}
                  {x.own && latest ? (
                    <RowChange row={row} />
                  ) : old === undefined ? (
                    <span className="rk-nil">–</span>
                  ) : old === null ? (
                    <span className="rk-state blue">{t('rkNew')}</span>
                  ) : (
                    <Delta value={old - x.position} />
                  )}
                </li>
              )
            })}
          </ol>
        )}
      </Paged>
    </>
  )
}
