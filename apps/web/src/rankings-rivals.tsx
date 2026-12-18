import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  Table,
  TableFilters,
  type FilterValues,
} from '@crawlfoundry/ui'
import {
  competitorHost,
  type CompetitorHeatmap,
  type CompetitorOverlap,
  type Relation,
} from '@crawlfoundry/contracts/rankings'
import type { Label } from './messages.ts'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { CompetitorCard } from './rankings-cards.tsx'
import {
  listPageSize,
  manyAddress,
  readMany,
  sizeAddress,
  type Fit,
  tableQuery,
  useCompetitorTimeline,
  useTable,
  type Rankings,
} from './rankings-data.ts'
import { useCompetitorHeatmap, useOverlap } from './rankings-depth.ts'
import { Bar, Dumbbell, PosChip } from './rankings-heatmap.tsx'
import { filterText, KeywordSearch, RankPager } from './rankings-table.tsx'

type Overlap = CompetitorOverlap['items'][number]
type Matrix = CompetitorHeatmap['rows'][number]

// Competitors (W1): every competitor over time, how often each is ahead of or
// behind the own site, domains found in the result lists to follow, and the
// matrix keyword x domain of the fixed competitors.
export function RankingRivals({ r, fit }: { r: Rankings; fit: Fit }) {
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
  const follow = (host: string) => {
    change(() => r.api.addCompetitor({ domain: host, label: null })).catch(() => undefined)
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
          suggestions={canManage && room ? found.slice(0, Math.max(0, 5 - ahead.length)) : []}
          loading={!overlap.data && !overlap.isError}
          canManage={canManage}
          room={room}
          busy={busy}
          add={() => setAdding(true)}
          follow={follow}
          remove={(host) => {
            change(() => r.api.removeCompetitor({ domain: host })).catch(() => undefined)
          }}
        />
        <FoundCard
          items={found}
          loading={!overlap.data && !overlap.isError}
          canFollow={canManage && room}
          busy={busy}
          follow={follow}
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
      <RivalMatrix
        r={r}
        fit={fit}
        suggestions={canManage && room ? found : []}
        busy={busy}
        follow={follow}
      />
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
// Without enough fixed competitors the most frequent discovered domains fill
// the card as one-click suggestions with the same bars.
function AheadCard({
  items,
  suggestions,
  loading,
  canManage,
  room,
  busy,
  add,
  follow,
  remove,
}: {
  items: Overlap[]
  suggestions: Overlap[]
  loading: boolean
  canManage: boolean
  room: boolean
  busy: boolean
  add: () => void
  follow: (host: string) => void
  remove: (host: string) => void
}) {
  const { t, locale } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const most = Math.max(1, ...[...items, ...suggestions].map((i) => i.ahead + i.behind))
  const bar = (item: Overlap) => (
    <span className="rk-ahead-bar" title={t('rkAheadHint', { ahead: item.ahead, behind: item.behind })}>
      <b className="rk-num ahead">{n(item.ahead)}</b>
      <Bar
        parts={[
          { value: (100 * item.ahead) / most, className: 'ahead' },
          { value: (100 * item.behind) / most, className: 'behind' },
        ]}
      />
      <b className="rk-num behind">{n(item.behind)}</b>
    </span>
  )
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
      ) : items.length || suggestions.length ? (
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
              {bar(item)}
            </li>
          ))}
          {suggestions.map((item) => (
            <li key={item.host} className="suggested">
              <span className="rk-ahead-host">
                <i className="rk-dot" aria-hidden="true" />
                <bdi className="rk-truncate">{item.host}</bdi>
                <Button
                  icon="plus"
                  disabled={busy}
                  title={t('rkFollowHost', { host: item.host })}
                  aria-label={t('rkFollowHost', { host: item.host })}
                  onClick={() => follow(item.host)}
                >
                  {t('rkFollow')}
                </Button>
              </span>
              {bar(item)}
            </li>
          ))}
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
const relations: [Relation | undefined, Label][] = [
  [undefined, 'rkAll'],
  ['ahead', 'rkRelationAhead'],
  ['behind', 'rkRelationBehind'],
  ['onlyThem', 'rkRelationOnlyThem'],
  ['onlyUs', 'rkRelationOnlyUs'],
]
function RivalMatrix({
  r,
  fit,
  suggestions,
  busy,
  follow,
}: {
  r: Rankings
  fit: Fit
  suggestions: Overlap[]
  busy: boolean
  follow: (host: string) => void
}) {
  const { t, locale, search, go, path, client, site, generation } = usePage()
  // The largest deficit first (with "we lead": the largest lead), or the
  // largest search volume when chosen in the head.
  const relation = search.rkRelation
  const byVolume = search.rkSort === 'volume'
  const query = {
    ...tableQuery(r, search),
    pageSize: search.rkSize ?? fit.rows ?? listPageSize,
    ...(byVolume ? { sort: 'volume' as const, desc: true } : {}),
  }
  const order = (volume: boolean) =>
    go(
      path,
      { ...search, rkSort: volume ? 'volume' : undefined, direction: undefined, page: undefined },
      true,
    )
  // Tags and topics to look at a preferred group of keywords.
  const lists = useQuery({
    queryKey: ['rankings', generation, site.workspaceId, site.accessRevision, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  const facets = useTable(r, { ...query, page: 1, pageSize: 1, facets: true }).data?.facets
  const tags = readMany(search.rkTag)
  const topics = readMany(search.rkTopic)
  const tagOptions = [
    ...new Set([
      ...(lists.data?.lists.map((l) => l.name) ?? []),
      ...tags.filter((v): v is string => v !== null),
    ]),
  ].map((v) => ({ value: v, label: v }))
  const topicOptions = [...new Set([...(facets?.topics.map((f) => f.value) ?? []), ...topics])].map(
    (v) => ({ value: v ?? '~', label: v ?? t('rkNoTopic') }),
  )
  const values: FilterValues = {
    ...(tags.length ? { tag: { kind: 'choice', values: tags.map((v) => v ?? '~') } } : {}),
    ...(topics.length ? { topic: { kind: 'choice', values: topics.map((v) => v ?? '~') } } : {}),
  }
  const picked = (values: FilterValues, id: string) => {
    const value = values[id]
    return value?.kind === 'choice'
      ? manyAddress(value.values.map((v) => (v === '~' ? null : v)))
      : undefined
  }
  const matrix = useCompetitorHeatmap(
    r,
    query,
    relation,
    byVolume ? undefined : relation === 'ahead' ? 'ahead' : 'behind',
  )
  const data = matrix.data
  const n = (v: number) => v.toLocaleString(locale)
  const cellText = (cell: Matrix['own']) =>
    !cell ? t('rkHeatNone') : cell.position === null ? t('rkHeatNotFound') : String(cell.position)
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
    <section className="panel rk-table-panel rk-matrix" ref={fit.ref}>
      <header className="panel-title rk-matrix-head">
        <h2>{t('rkMatrixTitle')}</h2>
      </header>
      <TableFilters
        compact
        lead={<KeywordSearch />}
        quick={
          data && data.hosts.length > 0
            ? relations.map(([value, label]) => ({
                id: value ?? 'all',
                label: t(label),
                ...(value ? { count: data.relations[value] } : {}),
              }))
            : []
        }
        quickValue={relation ?? 'all'}
        quickChange={(id) =>
          go(
            path,
            { ...search, rkRelation: relations.find(([v]) => v === id)?.[0], page: undefined },
            true,
          )
        }
        fields={[
          ...(tagOptions.length
            ? [{ id: 'tag', label: t('rkTags'), kind: 'choice' as const, options: tagOptions }]
            : []),
          ...(topicOptions.length
            ? [{ id: 'topic', label: t('rkTopic'), kind: 'choice' as const, options: topicOptions }]
            : []),
        ]}
        values={values}
        change={(next) =>
          go(path, {
            ...search,
            rkTag: picked(next, 'tag'),
            rkTopic: picked(next, 'topic'),
            page: undefined,
          })
        }
        text={filterText(t, n)}
      />
      {matrix.isError ? (
        <LoadProblem
          error={matrix.error}
          retry={() => {
            matrix.refetch().catch(() => undefined)
          }}
        />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : !data.hosts.length && suggestions.length ? (
        <div className="rk-suggest" role="group" aria-label={t('rkFoundTitle')}>
          {suggestions.map((item) => (
            <Button
              key={item.host}
              icon="plus"
              disabled={busy}
              title={t('rkFollowHost', { host: item.host })}
              aria-label={t('rkFollowHost', { host: item.host })}
              onClick={() => follow(item.host)}
            >
              <bdi>{item.host}</bdi>
              <b>{n(item.shared)}</b>
            </Button>
          ))}
        </div>
      ) : !data.hosts.length || !data.rows.length ? (
        <p className="sub rk-empty-list">{t(data.hosts.length ? 'rkNoRows' : 'rkMatrixNoRivals')}</p>
      ) : (
        <div className="rk-vs-table">
          <Table caption={t('rkMatrixTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('rkKeyword')}</th>
                <th scope="col" className="number" aria-sort={byVolume ? 'descending' : 'none'}>
                  <Button
                    variant="ghost"
                    title={t('kdSortBy', { column: t('rkVolume') })}
                    aria-label={t('kdSortBy', { column: t('rkVolume') })}
                    onClick={() => order(true)}
                  >
                    {t('rkVolume')}
                    <Icon name={byVolume ? 'down' : 'sort'} />
                  </Button>
                </th>
                <th scope="col" className="rk-vs-pos own">
                  {t('rkOwnSite')}
                </th>
                {data.hosts.map((host) => (
                  <th key={host} scope="col" className="rk-vs-pos" title={host}>
                    <bdi className="rk-truncate">{host}</bdi>
                  </th>
                ))}
                <th scope="col" aria-sort={byVolume ? 'none' : 'descending'}>
                  <Button
                    variant="ghost"
                    title={t('kdSortBy', { column: t('rkGap') })}
                    aria-label={t('kdSortBy', { column: t('rkGap') })}
                    onClick={() => order(false)}
                  >
                    {t('rkGap')}
                    <Icon name={!byVolume ? 'down' : 'sort'} />
                  </Button>
                </th>
                <th scope="col">{t('rkBestRival')}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => {
                const top = best(row)
                const own = row.own?.position ?? null
                // Own position minus the best competitor: positive is a deficit.
                const gap = row.gap
                return (
                  <tr key={row.id}>
                    <th scope="row">
                      <bdi>{row.phrase}</bdi>
                    </th>
                    <td className="number">
                      {row.volume === null ? <span className="rk-nil">–</span> : n(row.volume)}
                    </td>
                    <td className="rk-vs-pos own">
                      <PosChip
                        cell={row.own}
                        title={row.phrase + ' · ' + t('rkOwnSite') + ' · ' + cellText(row.own)}
                      />
                    </td>
                    {data.hosts.map((host, i) => {
                      const cell = row.cells[i] ?? null
                      return (
                        <td key={host} className="rk-vs-pos">
                          <PosChip
                            cell={cell}
                            title={row.phrase + ' · ' + host + ' · ' + cellText(cell)}
                          />
                        </td>
                      )
                    })}
                    <td>
                      <span
                        className="rk-vs-gap"
                        title={
                          t('rkOwnSite') +
                          ' ' +
                          cellText(row.own) +
                          (top ? ' · ' + top.host + ' ' + top.position : '')
                        }
                      >
                        {gap !== null ? (
                          <span
                            className={'rk-gap-chip' + (gap < 0 ? ' up' : gap > 0 ? ' down' : '')}
                            title={t('rkGapHint')}
                          >
                            <span aria-hidden="true">{gap < 0 ? '▲' : gap > 0 ? '▼' : ''}</span>
                            <span className="sr">{t(gap < 0 ? 'rkBetter' : 'rkWorse')} </span>
                            {gap === 0 ? '±0' : n(Math.abs(gap))}
                          </span>
                        ) : (
                          <span className="rk-nil">–</span>
                        )}
                        <Dumbbell own={own} rival={top?.position ?? null} />
                      </span>
                    </td>
                    <td>
                      {top ? (
                        <bdi className="sub rk-truncate">{top.host}</bdi>
                      ) : (
                        <span className="rk-nil">–</span>
                      )}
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
          <RankPager
            page={data.page}
            pageSize={data.pageSize}
            total={data.total}
            change={(next) =>
              go(path, {
                ...search,
                page: next.page > 1 ? next.page : undefined,
                rkSize: sizeAddress(next),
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
