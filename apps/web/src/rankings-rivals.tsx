import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Field, Loading, Notice, Table } from '@crawlfoundry/ui'
import {
  competitorHost,
  type CompetitorHeatmap,
  type CompetitorOverlap,
} from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { CompetitorCard } from './rankings-cards.tsx'
import { tableQuery, useCompetitorTimeline, type Rankings } from './rankings-data.ts'
import { useCompetitorHeatmap, useOverlap } from './rankings-depth.ts'
import { Bar, HeatCell, HeatLegend, heatText } from './rankings-heatmap.tsx'
import { KeywordSearch, RankPager } from './rankings-table.tsx'

type Overlap = CompetitorOverlap['items'][number]
type Matrix = CompetitorHeatmap['rows'][number]

// Competitors (W1): every competitor over time, how often each is ahead of or
// behind the own site, domains found in the result lists to follow, and the
// matrix keyword x domain of the fixed competitors.
export function RankingRivals({ r }: { r: Rankings }) {
  const { t } = usePage()
  const queries = useQueryClient()
  const timeline = useCompetitorTimeline(r, 5)
  const overlap = useOverlap(r)
  const key = [...r.scope, 'fixed-competitors'] as const
  const fixed = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => r.api.fixedCompetitors(signal),
    retry: false,
  })
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const canManage = fixed.data?.canManage === true
  const fixedHosts = new Set(fixed.data?.items.map((i) => i.host) ?? [])
  const room = (fixed.data?.items.length ?? 0) < 10
  async function change(work: () => Promise<unknown>) {
    setBusy(true)
    setProblem(undefined)
    try {
      queries.setQueryData(key, await work())
      await queries.invalidateQueries({ queryKey: r.scope })
      return true
    } catch (error) {
      setProblem(error)
      return false
    } finally {
      setBusy(false)
    }
  }
  const items = overlap.data?.items ?? []
  const ahead = items.filter((i) => fixedHosts.has(i.host))
  const found = items.filter((i) => !fixedHosts.has(i.host)).slice(0, 6)
  return (
    <>
      <div className="rk-cards">
        <CompetitorCard r={r} metric="visibility" data={timeline.data} />
        <AheadCard
          items={ahead}
          loading={!overlap.data && !overlap.isError}
          canManage={canManage}
          room={room}
          busy={busy}
          add={() => setAdding(true)}
          remove={(host) => {
            change(() => r.api.removeCompetitor({ domain: host })).catch(() => undefined)
          }}
        />
        <FoundCard
          items={found}
          loading={!overlap.data && !overlap.isError}
          canFollow={canManage && room}
          busy={busy}
          follow={(host) => {
            change(() => r.api.addCompetitor({ domain: host, label: null })).catch(() => undefined)
          }}
        />
      </div>
      {problem !== undefined && (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(problem))}
          action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
        />
      )}
      <RivalMatrix r={r} />
      {adding && (
        <AddRival
          busy={busy}
          close={() => setAdding(false)}
          add={(host, label) => {
            change(() => r.api.addCompetitor({ domain: host, label }))
              .then((done) => done && setAdding(false))
              .catch(() => undefined)
          }}
        />
      )}
    </>
  )
}

// Fixed competitors: keywords where they rank ahead of the own site and behind it.
function AheadCard({
  items,
  loading,
  canManage,
  room,
  busy,
  add,
  remove,
}: {
  items: Overlap[]
  loading: boolean
  canManage: boolean
  room: boolean
  busy: boolean
  add: () => void
  remove: (host: string) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const most = Math.max(1, ...items.map((i) => i.ahead + i.behind))
  return (
    <section className="panel rk-card rk-ahead">
      <header className="panel-title">
        <h2>{t('rkAheadTitle')}</h2>
        <span className="sub rk-ahead-keys">
          <i className="rk-key ahead" aria-hidden="true" />
          {t('rkAheadThem')}
          <i className="rk-key behind" aria-hidden="true" />
          {t('rkAheadUs')}
          {canManage && room && (
            <Button
              variant="ghost"
              icon="plus"
              className="icon-only"
              aria-label={t('rkFixedAdd')}
              title={t('rkFixedAdd')}
              onClick={add}
            />
          )}
        </span>
      </header>
      {loading ? (
        <Loading label={t('loading')} />
      ) : items.length ? (
        <ul className="rk-ahead-list">
          {items.map((item, i) => (
            <li key={item.host}>
              <span className="rk-ahead-host">
                <i className={'rk-dot other-' + ((i % 4) + 1)} aria-hidden="true" />
                <bdi className="rk-truncate">{item.host}</bdi>
                {canManage && (
                  <Button
                    variant="ghost"
                    icon="unwatch"
                    className="icon-only"
                    disabled={busy}
                    aria-label={t('rkFixedRemove', { host: item.host })}
                    title={t('rkFixedRemove', { host: item.host })}
                    onClick={() => remove(item.host)}
                  />
                )}
              </span>
              <span
                className="rk-ahead-bar"
                title={t('rkAheadHint', { ahead: item.ahead, behind: item.behind })}
              >
                <b className="rk-num ahead">{n(item.ahead)}</b>
                <Bar
                  parts={[
                    { value: (100 * item.ahead) / most, className: 'ahead' },
                    { value: (100 * item.behind) / most, className: 'behind' },
                  ]}
                />
                <b className="rk-num behind">{n(item.behind)}</b>
              </span>
            </li>
          ))}
          {items.length < 4 && <li className="rk-ahead-more sub">{t('rkAheadMore')}</li>}
        </ul>
      ) : (
        <p className="sub rk-empty-list">{t('rkFixedNone')}</p>
      )}
    </section>
  )
}

// Other domains in the result lists of the same keywords, to follow with one click.
function FoundCard({
  items,
  loading,
  canFollow,
  busy,
  follow,
}: {
  items: Overlap[]
  loading: boolean
  canFollow: boolean
  busy: boolean
  follow: (host: string) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const most = Math.max(1, ...items.map((i) => i.shared))
  return (
    <section className="panel rk-card rk-found">
      <header className="panel-title">
        <h2>{t('rkFoundTitle')}</h2>
        <span className="sub">{t('rkFoundSub')}</span>
      </header>
      {loading ? (
        <Loading label={t('loading')} />
      ) : items.length ? (
        <div className="rk-found-table">
          <Table caption={t('rkFoundTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('rkHost')}</th>
                <th scope="col">{t('rkShared')}</th>
                <th scope="col" className="number">
                  {t('rkTop10')}
                </th>
                <th scope="col">
                  <span className="sr">{t('rkFollow')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.host}>
                  <th scope="row">
                    <bdi className="rk-truncate">{item.host}</bdi>
                  </th>
                  <td>
                    <span className="rk-found-bar">
                      <Bar parts={[{ value: (100 * item.shared) / most, className: 'shared' }]} />
                      <b className="rk-num">{n(item.shared)}</b>
                    </span>
                  </td>
                  <td className="number">{n(item.top10)}</td>
                  <td className="number">
                    {canFollow && (
                      <Button
                        icon="plus"
                        className="icon-only"
                        disabled={busy}
                        aria-label={t('rkFollowHost', { host: item.host })}
                        title={t('rkFollowHost', { host: item.host })}
                        onClick={() => follow(item.host)}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <p className="sub rk-empty-list">{t('rkFoundNone')}</p>
      )}
    </section>
  )
}

// Keyword x fixed competitor: the own column outlined, the gap to the best
// competitor and who that is, same search and pages as the keyword table.
function RivalMatrix({ r }: { r: Rankings }) {
  const { t, locale, search, go, path } = usePage()
  const query = tableQuery(r, search)
  const matrix = useCompetitorHeatmap(r, query)
  const data = matrix.data
  const n = (v: number) => v.toLocaleString(locale)
  const best = (row: Matrix) => {
    let pick: { host: string; position: number } | undefined
    row.cells.forEach((cell, i) => {
      const host = data?.hosts[i]
      if (host && cell && cell.position !== null && (!pick || cell.position < pick.position))
        pick = { host, position: cell.position }
    })
    return pick
  }
  return (
    <section className="panel rk-table-panel rk-matrix">
      <header className="panel-title rk-matrix-head">
        <h2>{t('rkMatrixTitle')}</h2>
        <KeywordSearch />
      </header>
      {matrix.isError ? (
        <LoadProblem
          error={matrix.error}
          retry={() => {
            matrix.refetch().catch(() => undefined)
          }}
        />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : !data.hosts.length || !data.rows.length ? (
        <p className="sub rk-empty-list">{t(data.hosts.length ? 'rkNoRows' : 'rkMatrixNoRivals')}</p>
      ) : (
        <div className="rk-heat-scroll rk-heat rk-matrix-table">
          <Table caption={t('rkMatrixTitle')}>
            <thead>
              <tr>
                <th scope="col" className="rk-heat-key">
                  {t('rkKeyword')}
                </th>
                <th scope="col" className="rk-heat-host own">
                  {t('rkOwnSite')}
                </th>
                {data.hosts.map((host) => (
                  <th key={host} scope="col" className="rk-heat-host">
                    <bdi>{host}</bdi>
                  </th>
                ))}
                <th scope="col" className="rk-heat-gap">
                  {t('rkGap')}
                </th>
                <th scope="col" className="rk-heat-best">
                  {t('rkBestRival')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => {
                const top = best(row)
                const own = row.own?.position ?? null
                const gap = top && own !== null ? top.position - own : null
                return (
                  <tr key={row.id}>
                    <th scope="row" className="rk-heat-key">
                      <bdi>{row.phrase}</bdi>
                    </th>
                    <HeatCell
                      cell={row.own}
                      own
                      title={
                        row.phrase +
                        ' · ' +
                        t('rkOwnSite') +
                        ' · ' +
                        (row.own ? heatText(row.own) : t('rkHeatNone'))
                      }
                    />
                    {data.hosts.map((host, i) => {
                      const cell = row.cells[i] ?? null
                      return (
                        <HeatCell
                          key={host}
                          cell={cell}
                          title={
                            row.phrase + ' · ' + host + ' · ' + (cell ? heatText(cell) : t('rkHeatNone'))
                          }
                        />
                      )
                    })}
                    <td className="rk-heat-gap">
                      {gap !== null ? (
                        <span
                          className={'rk-gap' + (gap > 0 ? ' up' : gap < 0 ? ' down' : '')}
                          title={t('rkGapHint')}
                        >
                          {gap > 0 ? '▲' + n(gap) : gap < 0 ? '▼' + n(-gap) : '±0'}
                        </span>
                      ) : top ? (
                        <span className="rk-gap missing">{t('rkGapMissing')}</span>
                      ) : (
                        <span className="rk-nil">–</span>
                      )}
                    </td>
                    <td className="rk-heat-best">
                      {top ? <bdi className="sub">{top.host}</bdi> : <span className="rk-nil">–</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      )}
      {data && data.total > 0 && data.hosts.length > 0 && (
        <div className="rk-table-foot">
          <HeatLegend />
          <RankPager
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            change={({ page, pageSize }) =>
              go(path, {
                ...search,
                page: page > 1 ? page : undefined,
                rkSize: pageSize === 25 || pageSize === 100 ? pageSize : undefined,
              })
            }
          />
        </div>
      )}
    </section>
  )
}

function AddRival({
  busy,
  close,
  add,
}: {
  busy: boolean
  close: () => void
  add: (host: string, label: string | null) => void
}) {
  const { t } = usePage()
  const [domain, setDomain] = useState('')
  const [label, setLabel] = useState('')
  return (
    <Dialog title={t('rkFixedTitle')} close={close} closeLabel={t('close')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const host = competitorHost(domain.trim())
          if (host) add(host, label.trim() || null)
        }}
      >
        <Field
          type="text"
          label={t('rkFixedDomain')}
          placeholder="beispiel.de"
          value={domain}
          change={setDomain}
          maxLength={253}
        />
        <Field
          type="text"
          label={t('rkFixedLabel')}
          optional
          value={label}
          change={setLabel}
          maxLength={80}
        />
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" icon="plus" disabled={busy || !domain.trim()}>
            {t('rkFixedAdd')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
