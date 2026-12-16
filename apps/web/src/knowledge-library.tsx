import { useState } from 'react'
import { documentPage, type DocumentInfo } from '@crawlfoundry/contracts/documents'
import { Button, Dialog, Field, Heading, Notice, Panel, Segments, Select } from '@crawlfoundry/ui'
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
  sources,
  type Filters,
} from './knowledge-index.ts'
import { KnowledgeUsage } from './knowledge-usage.tsx'

const views = ['all', 'profile', 'note', 'sources', 'usage'] as const
type View = (typeof views)[number]
type Props = { manage: boolean; edit: (target: Editing) => void; profile: DocumentInfo | undefined }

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

export function KnowledgeLibrary({ manage, edit, profile }: Props) {
  const { t, site, search, go, filterText, setFilterText, client } = usePage()
  const day = useToday()
  const [choosing, choose] = useState(false)
  const [meta, setMeta] = useState('')
  const filters = readFilters(search.filter)
  const key = filterKey(filters)
  const [filtering, setFiltering] = useState(Boolean(key))
  const view = views.find((v) => v === search.status) ?? 'all'
  const bySource = view === 'sources'
  const activeFilters = [
    filters.type,
    filters.scope,
    filters.state,
    bySource ? filterText : meta,
  ].filter(Boolean).length
  const page = view === 'profile' ? 1 : Math.min(5000, search.page ?? 1)
  const full = Boolean(key || meta.trim()) || view === 'sources' || view === 'usage'
  const text = filterText.trim()
  const browseText = full ? '' : text
  const docs = useSiteQuery(['knowledge-index', full ? 'all' : page, browseText], (signal) =>
    collectNotes(
      site.workspaceId,
      (n) =>
        client.browse({ kind: 'note', page: n, ...(browseText ? { text: browseText } : {}) }, signal),
      page,
      full,
    ),
  )
  const byTitle = (item: DocumentInfo) => item.title.toLowerCase().includes(text.toLowerCase())
  const pinned = profile && byTitle(profile) ? [profile] : []
  const notes = full && text ? docs.data?.items.filter(byTitle) : docs.data?.items
  const total = docs.data ? (full ? (notes?.length ?? 0) : docs.data.total) + pinned.length : undefined
  const empty = total === 0 && !text && !key && !meta && view === 'all' && page === 1
  const canProfile = manage && !profile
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
  return (
    <div className="stack">
      <Heading
        title={t('knTitle')}
        subtitle={t('knIntro', { domain: site.domain })}
        actions={empty ? null : add}
      />
      <Panel className="kn-library">
        <div className="feature-toolbar">
          {empty ? (
            <span className="kn-total">{t('knAll', { count: 0 })}</span>
          ) : (
            <>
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
            </>
          )}
        </div>
        {!empty && filtering && (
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
            if (empty)
              return (
                <>
                  <div className="kn-ghost" aria-hidden="true">
                    <span>{t('knEntry')}</span>
                    <span>{t('knKind')}</span>
                    <span>{t('source')}</span>
                    <span>{t('knChanged')}</span>
                  </div>
                  <div className="kn-blank">
                    <h2>{t('knEmpty')}</h2>
                    <p>
                      {t(!site.canStart ? 'readOnly' : canProfile ? 'knEmptyHint' : 'knEmptyEditor')}
                    </p>
                    {add}
                    <div className="feature-row sub">
                      <span>{t('knExamples')}</span>
                      <span className="kn-tag">{t('knProfile')}</span>
                      <span className="kn-tag">{t('knAudience')}</span>
                      <span className="kn-tag">{t('knTone')}</span>
                    </div>
                  </div>
                </>
              )
            const rows = [
              ...(view !== 'note' && (page === 1 || full) ? pinned : []),
              ...(view === 'profile' ? [] : (notes ?? [])),
            ].filter((row) => matches(row, filters, meta, day))
            const groups = view === 'sources' ? sources(rows) : []
            const count = full
              ? view === 'sources'
                ? groups.length
                : rows.length
              : view === 'profile'
                ? rows.length
                : data.total
            const start = (page - 1) * documentPage
            const visible = full ? rows.slice(start, start + documentPage) : rows
            const shown = groups.slice(start, start + documentPage)
            const noMatch = view === 'sources' ? !shown.length : !visible.length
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
                    {t('knCount', { count: rows.length, total: rows.length })}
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
                  <SourcesTable groups={shown} day={day} open={open} />
                ) : view === 'usage' ? (
                  <KnowledgeUsage
                    key={JSON.stringify([day, key, text, meta])}
                    footer={footer}
                    rows={rows}
                    visible={visible}
                    day={day}
                    open={open}
                  />
                ) : (
                  <EntriesTable rows={visible} day={day} open={open} />
                )}
                {(view !== 'usage' || noMatch) && footer}
              </>
            )
          }}
        </ResultPanel>
      </Panel>
      {!site.canStart && !empty && <p className="sub">{t('readOnly')}</p>}
      {choosing && site.canStart && (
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
      )}
    </div>
  )
}
