import { useState } from 'react'
import type { AuditId, UrlId } from '@crawlfoundry/contracts/access'
import {
  AuditSearchTerm,
  LinkFilter,
  StructureFilter,
  type AuditInsightQuery,
  type AuditInsights,
} from '@crawlfoundry/contracts/audit-insights'
import { trendBaseline as baseline } from '@crawlfoundry/contracts/audit-stats'
import { Button, Field, Loading, Notice } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { useExpired, LoadProblem } from './evidence.tsx'

export type Insight<K extends AuditInsights['part']> = Extract<AuditInsights, { part: K }>

// The server includes earlier partial exports only for the same set of pages.
export const trendBaseline = (current?: Insight<'overview'>) => baseline(current?.prior)

export function inventoryFilters(search: Search, structured: boolean) {
  return {
    kind: search.kind ?? 'all',
    order: search.order ?? 'path',
    direction: search.direction ?? 'asc',
    term: search.term,
    criterion: search.auditCriterion,
    folder: search.auditFolder,
    structure: structured ? StructureFilter.catch('all').parse(search.filter) : undefined,
    markupType: structured ? search.markup : undefined,
  } as const
}

export function linkFilters(search: Search, focus: UrlId | undefined) {
  return {
    term: search.term,
    focus,
    side: focus ? (search.auditSide ?? 'in') : undefined,
    area: search.auditArea,
    rel: LinkFilter.catch('all').parse(search.filter),
  } as const
}

export function useInsights<Q extends AuditInsightQuery>(auditId: AuditId, params: Q, enabled = true) {
  const { client, site, t } = usePage()
  const query = useSiteQuery(
    ['audit-insights', auditId, params],
    async (signal) => {
      const value = await client.insights(auditId, params, signal)
      if (
        value.auditId !== auditId ||
        value.workspaceId !== site.workspaceId ||
        value.part !== params.part
      )
        throw new RequestError('not_found')
      return value as Insight<Q['part']>
    },
    enabled,
  )
  const expired = useExpired(query.data?.expiresAt ?? Infinity)
  const retry = () => {
    query.refetch().catch(() => undefined)
  }
  if (
    query.isError &&
    query.error instanceof RequestError &&
    (query.error.code === 'invalid_request' || query.error.code === 'not_found') &&
    (params.part === 'depth' ||
      params.part === 'directories' ||
      params.part === 'selection' ||
      params.part === 'linkChanges' ||
      (params.part === 'inventory' &&
        (params.criterion || params.folder || params.structure === 'fields')))
  )
    return {
      status: <Notice title={t('notAvailable')} description={t('auInventoryUpgrade')} tone="amber" />,
    }
  if (expired || query.isError)
    return {
      failed: true as const,
      status: (
        <LoadProblem error={expired ? new RequestError('detail_expired') : query.error} retry={retry} />
      ),
    }
  if (!query.data) return { loading: true as const, status: <Loading label={t('loading')} /> }
  return { data: query.data }
}

export function AuditUnavailable() {
  const { t, site, openSite } = usePage()
  return (
    <Notice
      title={t('notAvailable')}
      description={t('wrongTarget')}
      tone="amber"
      action={
        <Button variant="link" onClick={() => openSite(site, '/audit')}>
          {t('goAudit')}
        </Button>
      }
    />
  )
}

export function useAuditSearch() {
  const { search, site, openSite } = usePage()
  return (change: Search) =>
    openSite(site, '/audit', { ...search, page: undefined, cursor: undefined, ...change })
}

export function AuditSearch({ label }: { label: string }) {
  const { search, t } = usePage()
  const change = useAuditSearch()
  const [value, setValue] = useState(search.term ?? '')
  const invalid = !!value.trim() && !AuditSearchTerm.safeParse(value).success
  return (
    <form
      className="audit-search"
      onSubmit={(event) => {
        event.preventDefault()
        if (!invalid) change({ term: value.trim() || undefined })
      }}
    >
      <Field label={label} value={value} change={setValue} maxLength={64} />
      {invalid && <span role="alert">{t('auVisibleSearch')}</span>}
      <Button type="submit" variant="plain" disabled={invalid}>
        {t('auFind')}
      </Button>
      {search.term && (
        <Button
          variant="ghost"
          icon="close"
          aria-label={t('auResetSearch')}
          onClick={() => change({ term: undefined })}
        />
      )}
    </form>
  )
}

export function AuditPages({
  total,
  links = false,
  directories = false,
  changes = false,
}: {
  total: number
  links?: boolean
  directories?: boolean
  changes?: boolean
}) {
  const { search, t } = usePage()
  const update = useAuditSearch()
  const page = search.page ?? 1
  const pages = Math.max(1, Math.ceil(total / 20))
  return (
    <div className="toolbar audit-pagination">
      <span className="sub" role="status">
        {t(
          changes
            ? 'auChangePagination'
            : directories
              ? 'auDirectoryPagination'
              : links
                ? 'auLinksPosition'
                : 'auPagePosition',
          {
            page,
            pages,
            total,
          },
        )}
      </span>
      {page > 2 && <Button onClick={() => update({ page: 1 })}>{t('firstPage')}</Button>}
      <Button disabled={page <= 1} onClick={() => update({ page: page - 1 })}>
        {t('back')}
      </Button>
      <Button disabled={page >= pages} onClick={() => update({ page: page + 1 })}>
        {t('next')}
      </Button>
    </div>
  )
}
