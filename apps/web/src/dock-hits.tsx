import './dock-hits.css'
import { useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  SearchKind,
  searchPageSize,
  SearchTarget,
  type SearchPages,
} from '@crawlfoundry/contracts/search'
import { Button, Loading, Pager } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { pagerText } from './overview-pager.ts'
import { crowded, searchApi } from './search-api.ts'
import { RowText } from './search-row.tsx'
import { hitRow, kindNames, wordsOf, type SearchRow } from './search-rows.ts'
import { SideDock, type Dock } from './side-dock.tsx'

// Every match of a text in the bar beside the page, by kind and in pages. A click opens the
// object in the page and leaves the list where it is.

function usePages(text: string, kind?: SearchKind, page = 1) {
  const { data, site } = usePage()
  const { session } = data.identity
  return useQuery({
    queryKey: ['search-pages', session, site.workspaceId, site.accessRevision, text, kind, page],
    enabled: !kind || page > 1,
    queryFn: ({ signal }) =>
      searchApi(session, site).pages({ text, page, ...(kind && { kind }) }, signal),
    staleTime: 30_000,
    ...(kind && { placeholderData: keepPreviousData }),
    ...crowded,
  })
}
type Found = NonNullable<SearchPages[SearchKind]>

function Group({
  kind,
  text,
  first,
  open,
}: {
  kind: SearchKind
  text: string
  first: Found
  open: (row: SearchRow) => void
}) {
  const shown = usePage()
  const { t, locale, href, path, search } = shown
  const [page, turn] = useState(1)
  const next = usePages(text, kind, page)
  // Until the next rows are there the last ones stay.
  const { items, total } = (page > 1 && next.data?.[kind]) || first
  const words = wordsOf(text)
  const here = (row: SearchRow) =>
    row.route === path &&
    Object.entries(row.search).every(([name, value]) => search[name as keyof typeof search] === value)
  const late = page > 1 && !next.isFetching && !next.isError && !next.data?.[kind]
  return (
    <section aria-labelledby={'dock-' + kind}>
      <h3 id={'dock-' + kind} className="nav-label">
        {t(kindNames[kind])} <span>{total.toLocaleString(locale)}</span>
      </h3>
      {page > 1 && next.isError ? (
        <LoadProblem query={next} />
      ) : late ? (
        <Late kinds={[kind]} retry={() => next.refetch()} />
      ) : (
        <ul data-paged={total > searchPageSize || undefined} aria-busy={next.isFetching && page > 1}>
          {items.map((hit) => {
            const row = hitRow(shown, hit)
            return (
              <li key={row.key} className="search-row">
                <a
                  href={href(row.route, row.search)}
                  title={[row.name, row.detail].filter(Boolean).join(' · ')}
                  aria-current={here(row) ? 'page' : undefined}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    open(row)
                  }}
                >
                  <RowText row={row} words={words} />
                </a>
              </li>
            )
          })}
        </ul>
      )}
      {total > searchPageSize && (
        <Pager
          compact
          page={page}
          pageSize={searchPageSize}
          total={total}
          change={({ page: to }) => turn(to)}
          text={{ ...pagerText(t, locale), label: t('dockPages', { kind: t(kindNames[kind]) }) }}
        />
      )}
    </section>
  )
}

function Late({ kinds, retry }: { kinds: SearchKind[]; retry: () => Promise<unknown> }) {
  const { t, locale } = usePage()
  return (
    <p>
      {t('seekPartial', {
        kinds: new Intl.ListFormat(locale).format(kinds.map((kind) => t(kindNames[kind]))),
      })}{' '}
      <Button
        variant="link"
        onClick={() => {
          retry().catch(() => undefined)
        }}
      >
        {t('retry')}
      </Button>
    </p>
  )
}

export function DockHits({ dock, text }: { dock: Dock; text: string }) {
  const { t, data, site, go } = usePage()
  const queries = useQueryClient()
  const found = usePages(text)
  const groups = SearchKind.options.flatMap((kind) => {
    const first = found.data?.[kind]
    return first?.total ? [{ kind, first }] : []
  })
  const open = ({ hit, route, search }: SearchRow) => {
    if (dock.place === 'full') dock.close()
    go(route, search)
    if (!hit) return
    const { session } = data.identity
    searchApi(session, site)
      .remember(SearchTarget.parse({ kind: hit.kind, id: hit.id }), new AbortController().signal)
      .then(() =>
        queries.invalidateQueries({ queryKey: ['recent-searches', session, site.workspaceId] }),
      )
      // The object is open either way. The next list says what the server kept.
      .catch(() => undefined)
  }
  return (
    <SideDock dock={dock} title={t('dockHits', { text })} note={site.domain}>
      <div className="dock-body dock-hits">
        {found.isPending && <Loading label={t('seekRunning')} />}
        {found.isError && <LoadProblem query={found} />}
        {groups.map(({ kind, first }) => (
          <Group key={text + kind} {...{ kind, text, first, open }} />
        ))}
        {found.data && !!found.data.incomplete.length && (
          <Late kinds={found.data.incomplete} retry={() => found.refetch()} />
        )}
        {found.data && !groups.length && !found.data.incomplete.length && (
          <p>{t('seekNone', { site: site.domain })}</p>
        )}
      </div>
    </SideDock>
  )
}
