import { useState, type ReactNode } from 'react'
import { documentPage, type Browse, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import { Button, EmptyState, Field, GhostTable, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
import { useLocked } from './empty-state-owner.tsx'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { EntriesTable, SourcesTable, useToday } from './knowledge-entries.tsx'
import {
  filterTypes,
  filterScopes,
  checks,
  collectNotes,
  filterKey,
  matches,
  options,
  readFilters,
  type Filters,
} from './knowledge-index.ts'
import { KnowledgeUsage } from './knowledge-usage.tsx'

export const libraryViews = ['note', 'sources', 'usage'] as const
type View = (typeof libraryViews)[number]
type Props = {
  // The head keeps the place of its button while the empty library offers the same action.
  head: (add: (() => void) | undefined) => ReactNode
  add: () => void
  profile: DocumentInfo | undefined
}

function FiltersBar({
  value,
  change,
  meta,
  bySource,
  search,
  clear,
}: {
  value: Filters
  change: (change: Partial<Filters>) => void
  meta: string
  bySource: boolean
  search: (text: string) => void
  clear: () => void
}) {
  const { t } = usePage()
  return (
    <div className="feature-row kn-filters">
      <Select<Filters['type']>
        label={t('knCategory')}
        value={value.type}
        options={[{ value: '', label: t('knCategories') }, ...options(filterTypes, t)]}
        change={(type) => change({ type })}
      />
      <Select<Filters['scope']>
        label={t('knChamber')}
        value={value.scope}
        options={[{ value: '', label: t('knScopes') }, ...options(filterScopes, t)]}
        change={(scope) => change({ scope })}
      />
      <Select<Filters['state']>
        label={t('knStatus')}
        value={value.state}
        options={[{ value: '', label: t('knAnyStatus') }, ...options(checks, t)]}
        change={(state) => change({ state })}
      />
      <Field
        label={t(bySource ? 'knSearch' : 'knSearchMeta')}
        value={meta}
        change={search}
        maxLength={bySource ? 200 : 240}
      />
      <Button variant="link" onClick={clear}>
        {t('docClear')}
      </Button>
    </div>
  )
}

export function KnowledgeLibrary({ head, add, profile }: Props) {
  const { t, site, search, go, filterText, setFilterText, client } = usePage()
  const day = useToday()
  const [meta, setMeta] = useState('')
  const filters = readFilters(search.filter)
  const key = filterKey(filters)
  const [filtering, setFiltering] = useState(Boolean(key))
  const { view, bySource, activeFilters, page, text } = libraryView()
  function libraryView() {
    const view = libraryViews.find((v) => v === search.status) ?? 'note'
    const bySource = view === 'sources'
    const activeFilters = [
      filters.type,
      filters.scope,
      filters.state,
      bySource ? filterText : meta,
    ].filter(Boolean).length
    const page = Math.min(5000, search.page ?? 1)
    const text = filterText.trim()
    return { view, bySource, activeFilters, page, text } as const
  }
  const query: Browse = {
    kind: 'note',
    page,
    ...(text && { text }),
    ...((key || meta.trim() || bySource) && {
      knowledge: {
        ...(filters.type && { category: filters.type }),
        ...(filters.scope && { chamber: filters.scope }),
        ...(filters.state && { state: filters.state }),
        ...(meta.trim() && { meta: meta.trim() }),
        ...(bySource && { grouped: true }),
      },
    }),
  }
  const docs = useSiteQuery(
    ['knowledge-index', day, view, key, text, meta, { part: 'page', page }],
    (signal) => collectNotes(site.workspaceId, () => client.browse(query, signal), page, false),
  )
  const byTitle = (item: DocumentInfo) => item.title.toLowerCase().includes(text.toLowerCase())
  // A brief can start with the company profile. Everywhere else it has the company page.
  const pinned = view === 'usage' && profile && byTitle(profile) ? [profile] : []
  const total = docs.data && (docs.data.noteTotal ?? docs.data.total)
  const empty = docs.isSuccess && total === 0 && !text && !key && !meta && view === 'note' && page === 1
  function navigate(status: View, next = 1, entry?: string, replace = false, criteria = filters) {
    go(
      '/wissen',
      {
        site: site.workspaceId,
        entry,
        page: next === 1 ? undefined : next,
        status,
        filter: filterKey(criteria),
      },
      replace,
    )
  }
  function changeText(value: string, metadata = false) {
    if (metadata) setMeta(value)
    else setFilterText(value)
    if (page !== 1) navigate(view, 1, undefined, true)
  }
  function clear() {
    setMeta('')
    setFilterText('')
    navigate(view, 1, undefined, false, readFilters())
  }
  const open = (id: string) => navigate(view, page, id)
  // Without an entry there is nothing to filter: the state replaces the library.
  if (empty)
    return (
      <div className="stack">
        {head(undefined)}
        <KnowledgeEmpty add={site.canStart ? add : undefined} />
      </div>
    )
  return (
    <div className="stack">
      {head(add)}
      <Panel className="kn-library">
        <div className="feature-toolbar">
          <Segments<View>
            label={t('knKind')}
            value={view}
            options={[
              {
                value: 'note',
                label: total === undefined ? t('knEverything') : t('knAll', { count: total }),
              },
              { value: 'sources', label: t('knSources') },
              { value: 'usage', label: t('knUsage') },
            ]}
            change={(next) => navigate(next)}
          />
          <div className="feature-row kn-tools">
            <Button
              icon="filter"
              variant="ghost"
              aria-expanded={filtering}
              active={activeFilters > 0}
              onClick={() => setFiltering(!filtering)}
            >
              {t('knFilters')}
              {activeFilters > 0 && ' · ' + activeFilters}
            </Button>
            <Field
              label={t(bySource ? 'knSearchMeta' : 'knSearch')}
              value={bySource ? meta : filterText}
              change={(text) => changeText(text, bySource)}
              maxLength={bySource ? 240 : 200}
            />
          </div>
        </div>
        {filtering && (
          <FiltersBar
            value={filters}
            change={(change) => navigate(view, 1, undefined, true, { ...filters, ...change })}
            bySource={bySource}
            meta={bySource ? filterText : meta}
            search={(text) => changeText(text, !bySource)}
            clear={clear}
          />
        )}
        <ResultPanel query={docs}>
          {(data) => {
            const rows = [
              ...(page === 1 ? pinned.filter((row) => matches(row, filters, meta, day)) : []),
              ...data.items,
            ]
            const count = data.total
            const shown = data.sources ?? []
            const noMatch = bySource ? !shown.length : !rows.length
            const displayed = bySource ? shown.reduce((n, group) => n + group.total, 0) : rows.length
            const footer =
              page > 1 || count > documentPage ? (
                <Pages
                  page={page}
                  total={count}
                  limit={documentPage}
                  change={(next) => navigate(view, next)}
                />
              ) : (
                !noMatch && (
                  <div className="kn-count sub">
                    {t('knCount', { count: displayed, total: displayed })}
                  </div>
                )
              )
            return (
              <>
                {noMatch ? (
                  <Notice
                    title={t('docEmptyFilter')}
                    icon="search"
                    action={<Button onClick={clear}>{t('docClear')}</Button>}
                  />
                ) : view === 'sources' ? (
                  <SourcesTable
                    groups={shown}
                    query={query}
                    revision={data.revision}
                    profile={profile}
                    day={day}
                    open={open}
                  />
                ) : view === 'usage' ? (
                  <KnowledgeUsage
                    key={JSON.stringify([day, key, text, meta])}
                    footer={footer}
                    visible={rows}
                    day={day}
                    open={open}
                  />
                ) : (
                  <EntriesTable rows={rows} day={day} open={open} />
                )}
                {(view !== 'usage' || noMatch) && footer}
              </>
            )
          }}
        </ResultPanel>
      </Panel>
      {!site.canStart && <p className="sub">{t('readOnly')}</p>}
    </div>
  )
}

// No entry yet: the library table as shape, adding the first entry in place.
function KnowledgeEmpty({ add }: { add: (() => void) | undefined }) {
  const { t } = usePage()
  const lock = useLocked(!add)
  return (
    <EmptyState
      state={add ? 'empty' : 'locked'}
      backdrop={
        <GhostTable
          label={t('kxNotes')}
          columns={[t('knEntry'), t('knKind'), t('source'), t('knChanged')]}
          rows={8}
        />
      }
      title={t('knEmpty')}
      note={add ? t('knEmptyEditor') : undefined}
      ask={lock.ask}
      action={
        add && (
          <Button variant="primary" icon="plus" onClick={add}>
            {t('kxAdd')}
          </Button>
        )
      }
    />
  )
}
