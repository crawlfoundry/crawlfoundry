import { useState, type ReactNode } from 'react'
import { documentPage, type Browse, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  GhostTable,
  PageHeader,
  Notice,
  Panel,
  Segments,
  Select,
} from '@crawlfoundry/ui'
import type { Company } from './company-profile-api.ts'
import { CompanyProposal } from './company-profile.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import type { Editing } from './knowledge-editor.tsx'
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

const views = ['all', 'profile', 'note', 'sources', 'usage'] as const
type View = (typeof views)[number]
type Props = {
  manage: boolean
  edit: (target: Editing) => void
  review: (company: Company) => void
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

export function KnowledgeLibrary({ manage, edit, review, profile }: Props) {
  const { t, site, search, go, filterText, setFilterText, client } = usePage()
  const day = useToday()
  const [choosing, choose] = useState(false)
  const [meta, setMeta] = useState('')
  const filters = readFilters(search.filter)
  const key = filterKey(filters)
  const [filtering, setFiltering] = useState(Boolean(key))
  const { view, bySource, activeFilters, page, text } = libraryView()
  function libraryView() {
    const view = views.find((v) => v === search.status) ?? 'all'
    const bySource = view === 'sources'
    const activeFilters = [
      filters.type,
      filters.scope,
      filters.state,
      bySource ? filterText : meta,
    ].filter(Boolean).length
    const page = view === 'profile' ? 1 : Math.min(5000, search.page ?? 1)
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
  const pinned = profile && byTitle(profile) ? [profile] : []
  const total = docs.data ? (docs.data.noteTotal ?? docs.data.total) + pinned.length : undefined
  const empty = docs.isSuccess && total === 0 && !text && !key && !meta && view === 'all' && page === 1
  const canProfile = manage && !profile
  const alone = !site.modules?.includes('agents')
  function navigate(status: View, next = 1, entry?: string, replace = false, criteria = filters) {
    go(
      '/wissen',
      {
        site: site.workspaceId,
        entry,
        page: next === 1 ? undefined : next,
        status: status === 'all' ? undefined : status,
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
    navigate('all', 1, undefined, false, readFilters())
  }
  const add = site.canStart && (
    <Button
      variant="primary"
      icon="plus"
      onClick={() => (canProfile ? choose(true) : edit({ kind: 'note' }))}
    >
      {t('knAdd')}
    </Button>
  )
  const open = (id: string) => navigate(view, page, id)
  const chooser = choosing && site.canStart && (
    <Dialog title={t('knAdd')} closeLabel={t('close')} close={() => choose(false)}>
      <div className="stack compact">
        {canProfile && (
          <Button variant="row" icon="book" onClick={() => edit({ kind: 'profile' })}>
            {t('knNewProfile')}
          </Button>
        )}
        <Button variant="row" icon="pages" onClick={() => edit({ kind: 'note' })}>
          {t('knNewNote')}
        </Button>
      </div>
    </Dialog>
  )
  // Without an entry there is nothing to filter: the state replaces the library.
  if (empty)
    return (
      <div className="stack">
        <PageHeader title={t('knTitle')} />
        {alone && <CompanyProposal open={review} />}
        <KnowledgeEmpty
          action={add || undefined}
          note={t(canProfile ? 'knEmptyHint' : 'knEmptyEditor')}
        />
        {chooser}
      </div>
    )
  return (
    <div className="stack">
      <PageHeader title={t('knTitle')} actions={add} />
      {alone && <CompanyProposal open={review} />}
      <Panel className="kn-library">
        <div className="feature-toolbar">
          <Segments<View>
            label={t('knKind')}
            value={view}
            options={[
              {
                value: 'all',
                label: total === undefined ? t('knEverything') : t('knAll', { count: total }),
              },
              { value: 'profile', label: t('knProfile') },
              { value: 'note', label: t('knDocuments') },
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
              ...(view !== 'note' && page === 1
                ? pinned.filter((row) => matches(row, filters, meta, day))
                : []),
              ...(view === 'profile' ? [] : data.items),
            ]
            const count = view === 'profile' ? rows.length : data.total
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
      {chooser}
    </div>
  )
}

// No entry yet: the library table as shape, adding the first entry in place.
function KnowledgeEmpty({ action, note }: { action: ReactNode; note: string }) {
  const { t } = usePage()
  const lock = useLocked(!action)
  return (
    <EmptyState
      state={action ? 'empty' : 'locked'}
      backdrop={
        <GhostTable
          label={t('knTitle')}
          columns={[t('knEntry'), t('knKind'), t('source'), t('knChanged')]}
          rows={8}
        />
      }
      title={t('knEmpty')}
      note={action ? note : undefined}
      ask={lock.ask}
      action={action}
    />
  )
}
