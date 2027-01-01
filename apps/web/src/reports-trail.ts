import type { Crumb } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useCrumb } from './page-path.ts'

// The place a report is opened from: the list, or the work package it is about.
export function useReportsTrail(): Crumb[] {
  const { t, site, search } = usePage()
  const crumb = useCrumb()
  const own = { site: site.workspaceId }
  return search.entry === 'new' && search.task !== undefined
    ? [
        crumb(t('acTitle'), '/action', own),
        crumb(t('acTask'), '/action', { ...search, ...own, entry: undefined }),
      ]
    : [crumb(t('rpTitle'), '/berichte', { ...own, page: search.page, filter: search.filter })]
}
