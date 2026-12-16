import { useState } from 'react'
import { Badge, Button, Heading, Icon, Notice, Panel } from '@crawlfoundry/ui'
import { pageSize, type Filter, type Library } from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { useLibrary } from './keyword-library-query.ts'
import { ResultPanel } from './feature-state.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { BulkActions } from './keyword-library-actions.tsx'
import { KeywordOrderHistory, useKeywordOrders } from './keyword-orders.tsx'
import { ExportKeywords } from './keyword-library-export.tsx'
import { aggregateDemand, libraryDefaults, toEntry, type Entry } from './keyword-library-data.ts'
import {
  exampleEntries,
  exampleLists,
  exampleSummary,
  filterExamples,
  type ExampleState,
} from './keyword-library-examples.ts'
import { FilterBar, focusFor } from './keyword-library-filters.tsx'
import { LibrarySummary, LibraryTable } from './keyword-library-view.tsx'
import { RankingOverview } from './ranking.tsx'
import { rankingFilter } from './ranking-data.ts'
import { RankCampaigns } from './rank-campaigns.tsx'

export { Intent, MarketInfo, positionText } from './keyword-library-view.tsx'

export function KeywordLibrary({ tracking = false }: { tracking?: boolean }) {
  const { site, search, sample: demo } = usePage()
  const defaults = tracking ? rankingFilter(search) : libraryDefaults
  const base = useLibrary(defaults)
  const checkOther = tracking && base.data?.total === 0
  const database = useLibrary(libraryDefaults, checkOther)
  const [preview, showPreview] = useState<boolean>()
  const [notice, inform] = useState('')
  function render(data: Library, empty: boolean) {
    // Keep an outstanding charge visible even after the last keyword was removed.
    const sample = empty && (preview ?? ((!tracking || demo) && !data.hasOrders))
    return (
      <Contents
        key={String(site.accessRevision) + '/' + String(sample)}
        data={data}
        defaults={defaults}
        tracking={tracking}
        example={sample}
        toggle={empty ? () => showPreview(!sample) : undefined}
        notice={notice}
        inform={inform}
      />
    )
  }
  return (
    <ResultPanel query={base}>
      {(data) =>
        checkOther ? (
          <ResultPanel query={database}>{(all) => render(data, all.total === 0)}</ResultPanel>
        ) : (
          render(data, data.total === 0)
        )
      }
    </ResultPanel>
  )
}
type Props = {
  data: Library
  defaults: Filter
  tracking: boolean
  example: boolean
  toggle: (() => void) | undefined
  notice: string
  inform: (message: string) => void
}
function Contents({ data, defaults, tracking, example, toggle, notice, inform }: Props) {
  const orders = useKeywordOrders(!example && (tracking || data.total > 0 || data.hasOrders === true))
  const { t, site, locale, search, openSite, path, go, filterText, setFilterText } = usePage()
  const [filters, set] = useState<Filter>(() =>
    example
      ? defaults
      : {
          ...defaults,
          ...(filterText && { text: filterText }),
          market: search.kwMarket,
          language: search.kwLanguage,
          device: search.kwDevice,
        },
  )
  const [status, state] = useState<ExampleState>()
  const [adding, add] = useState(false)
  const [picked, select] = useState<Entry[]>([])
  const preset = search.kwPreset ?? 'standard'
  const focus = focusFor(search.kwFilter, tracking, example)
  const sampleList =
    example && filters.list ? exampleLists.find((label) => label === filters.list) : undefined
  const q: Filter = {
    ...filters,
    since: defaults.since,
    rankDepth: defaults.rankDepth,
    list: sampleList ? t(sampleList) : filters.list,
    page: example ? 1 : (search.page ?? 1),
    focus,
  }
  const filtered = !!(
    q.text ||
    q.list ||
    q.market ||
    q.device ||
    q.language ||
    q.origin ||
    q.url ||
    q.focus ||
    status
  )
  const active = filtered || q.page > 1 || q.order !== defaults.order || q.desc !== defaults.desc
  const result = useLibrary(q, !example && active)
  const listFilter = { ...libraryDefaults, list: q.list }
  const listTotal = useLibrary(listFilter, !!q.list && !example && !tracking)
  const source = active ? result.data : data
  const examples = example ? exampleEntries(t, tracking) : []
  const sampleGroup = q.list ? examples.filter((r) => r.lists.includes(q.list ?? '')) : examples
  const base = example ? exampleSummary(examples) : data
  const measured = q.list ? listTotal.data : data
  const group = example ? exampleSummary(sampleGroup) : measured
  const demand =
    group && !tracking
      ? aggregateDemand(example ? sampleGroup : (measured?.items.map(toEntry) ?? []), group.total)
      : []
  const rows = example ? filterExamples(examples, q, status) : (source?.items.map(toEntry) ?? [])
  const total = example ? rows.length : (source?.total ?? 0)
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const selected = rows.filter((r) =>
    picked.some((s) => s.id === r.id && s.saved?.version === r.saved?.version),
  )
  const canEdit = site.canStart
  const ready = example || !active || (!result.isError && !!result.data)
  const query: Search = {
    ...(tracking && { rnDepth: search.rnDepth, rnView: search.rnView, rnGroup: search.rnGroup }),
    zeit: tracking ? search.zeit : undefined,
    page: q.page > 1 ? q.page : undefined,
    kwPreset: !tracking && preset !== 'standard' ? preset : undefined,
    kwFilter: focus,
  }
  function navigate(changes: Search) {
    go(path, { site: site.workspaceId, ...query, ...changes }, true)
  }
  function update(patch: Partial<Filter>, next?: ExampleState) {
    if (!example && 'text' in patch) setFilterText(patch.text ?? '')
    set({
      ...filters,
      ...patch,
      ...(example && patch.list ? { list: exampleLists.find((label) => t(label) === patch.list) } : {}),
    })
    state(next)
    select([])
    inform('')
    const page = patch.page ?? 1
    const nextFocus = 'focus' in patch ? patch.focus : q.focus
    if (page !== q.page || nextFocus !== q.focus)
      navigate({ page: page === 1 ? undefined : page, kwFilter: nextFocus })
  }
  function reset() {
    setFilterText('')
    set(defaults)
    state(undefined)
    select([])
    inform('')
    navigate({ page: undefined, kwFilter: undefined })
  }
  const browse = (r: Entry) =>
    openSite(site, '/keyword', { ...query, term: r.id, origin: tracking ? 'tracking' : 'database' })
  const trackingSummary = base.withSerp
    ? [
        t('klRanks', {
          top: base.topTen.toLocaleString(locale),
          total: base.withSerp.toLocaleString(locale),
        }),
        base.withSerp < base.total
          ? t('klMeasured', {
              measured: base.withSerp.toLocaleString(locale),
              total: base.total.toLocaleString(locale),
            })
          : null,
      ]
        .filter(Boolean)
        .join(' ')
    : t('klTracked', { count: base.total }) + ' ' + t('klNoRank')
  const table = (
    <>
      <LibraryTable
        rows={rows}
        filter={q}
        preset={preset}
        selected={selected}
        select={select}
        open={browse}
        sort={(order, desc) => update({ order, desc }, status)}
        empty={
          <div className="feature-pad">
            <Notice
              icon="bookmark"
              title={t(filtered || q.page > 1 ? 'kwNoResults' : tracking ? 'kwTrackEmpty' : 'kwNoData')}
              action={
                filtered || q.page > 1 ? (
                  <Button onClick={reset}>{t('kwReset')}</Button>
                ) : (
                  <div className="actions">
                    <Button onClick={() => openSite(site, tracking ? '/datenbank' : '/keywords')}>
                      {t(tracking ? 'kwView' : 'keywordResearch')}
                    </Button>
                    {toggle && <Button onClick={toggle}>{t('klShowExamples')}</Button>}
                  </div>
                )
              }
            />
          </div>
        }
      />
      {!!rows.length && (
        <div className="kl-footer feature-row split">
          <span className="sub">
            {t('klTotal', { number: rows.length, total: total.toLocaleString(locale) })}
          </span>
          {pages > 1 && (
            <div className="feature-row">
              <span className="sub">{t('kwPageNumber', { page: q.page, pages })}</span>
              <Button
                icon="left"
                aria-label={t('kwEarlier')}
                disabled={q.page <= 1}
                onClick={() => update({ page: q.page - 1 }, status)}
              />
              <Button
                icon="right"
                aria-label={t('kwMore')}
                disabled={q.page >= pages}
                onClick={() => update({ page: q.page + 1 }, status)}
              />
            </div>
          )}
        </div>
      )}
    </>
  )
  return (
    <div className={'stack kl' + (tracking ? ' kl-ranked' : ' kl-db kl-' + preset)}>
      <Heading
        title={t(tracking ? 'rankings' : 'keywordLibrary')}
        subtitle={
          tracking && base.total > 0
            ? !example && search.zeit && search.zeit !== 'all'
              ? t('klTracked', { count: base.total })
              : trackingSummary
            : undefined
        }
        actions={
          <>
            {example && toggle && (
              <Button
                className="kl-sample"
                variant="ghost"
                aria-label={t('krExample') + ' · ' + t('klShowOwn')}
                title={t('klShowOwn')}
                onClick={() => {
                  reset()
                  toggle()
                }}
              >
                <Badge tone="amber">{t('krExample')}</Badge>
                <Icon name="close" />
              </Button>
            )}
            {!example && <KeywordOrderHistory status={orders} />}
            {(!tracking || !example) && ready && rows.length > 0 && !selected.length && (
              <ExportKeywords
                rows={rows}
                tracking={tracking}
                scope={pages > 1 && source && !example ? { data: source, filter: q } : undefined}
              />
            )}
            {canEdit && (
              <Button
                variant={adding || selected.length > 0 ? 'plain' : 'primary'}
                icon="plus"
                onClick={() => add(true)}
              >
                {t('kwAdd')}
              </Button>
            )}
          </>
        }
      />
      {notice && (
        <Notice
          tone="teal"
          icon="done"
          title={notice}
          action={
            <Button variant="ghost" icon="close" aria-label={t('close')} onClick={() => inform('')} />
          }
        />
      )}
      {!tracking &&
        (!example && q.list ? (
          <ResultPanel query={listTotal}>
            {(value) => <LibrarySummary data={value} demand={demand} />}
          </ResultPanel>
        ) : (
          group && <LibrarySummary data={group} demand={demand} />
        ))}
      {tracking && !example && data.total > 0 && <RankingOverview data={data} filter={defaults} />}
      {tracking && !example && site.canStart && orders.data?.canOrder && (
        <RankCampaigns enabled={orders.allowed} />
      )}
      <Panel
        className="kl-table"
        title={tracking && !example && data.total > 0 ? t('rnManagement') : undefined}
      >
        {tracking && !example && data.total > 0 && (
          <div className="feature-pad sub">
            {t('rnLatest')}{' '}
            {t(
              orders.allowed
                ? 'rcAvailable'
                : orders.data?.canOrder
                  ? 'rcDisabled'
                  : canEdit
                    ? 'rnManual'
                    : 'rnReadOnly',
            )}
          </div>
        )}
        {base.total > 0 && (
          <FilterBar
            filter={q}
            state={status}
            preset={preset}
            data={base}
            example={example}
            update={update}
            reset={reset}
            changePreset={(value) => {
              if (value === 'ranking' && q.order === 'difficulty')
                set({ ...filters, order: defaults.order, desc: defaults.desc })
              navigate({ kwPreset: value === 'standard' ? undefined : value })
            }}
          />
        )}
        {example || !active ? table : <ResultPanel query={result}>{() => table}</ResultPanel>}
      </Panel>
      {selected.length > 0 && ready && (
        <BulkActions
          orders={orders}
          rows={selected}
          list={q.list}
          lists={base.lists}
          tracking={tracking}
          clear={() => select([])}
          done={(message) => {
            select([])
            if (q.page > 1) navigate({ page: undefined })
            inform(message)
          }}
        />
      )}
      {tracking && !example && data.total > 0 && <div className="sub">{t('klRankNote')}</div>}
      {!tracking && preset === 'potenzial' && <div className="sub">{t('klScenario')}</div>}
      {adding && (
        <AddKeywords
          tracked={tracking}
          close={() => add(false)}
          done={(_, result) => {
            add(false)
            reset()
            inform(t('kwSaved', { count: result.changed }))
          }}
        />
      )}
    </div>
  )
}
