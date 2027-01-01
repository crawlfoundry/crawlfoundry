import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  StudyHead,
  StudyPage,
  StudyPlan,
  StudyScope,
  StudyState,
} from '@crawlfoundry/contracts/competitor-study'
import { useStudyApi } from './competitor-study-api.ts'
import { usePage, type Search } from './context.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { useSiteQuery } from './feature-state.tsx'

const underway: readonly StudyState[] = ['queued', 'reading', 'evaluating', 'cancelling']
export const isRunning = ({ state }: Pick<StudyHead, 'state'>) => underway.includes(state)
export const hasResult = ({ state }: Pick<StudyHead, 'state'>) =>
  state === 'completed' || state === 'partial'

// Leads to the deep analysis of one competitor with the same market and period.
export function studySearch(search: Search, cpHost: string): Search {
  const closed = { cpA: undefined, cpB: undefined, cpStudy: undefined, page: undefined }
  return { ...search, ...closed, cpView: 'studies', cpHost }
}

const area = 'competitor-study'

// Reads everything about the runs of this website again, except the articles of finished ones.
export function useStudyRefresh() {
  const queries = useQueryClient()
  return () => queries.invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes(area) })
}

export function useStudyPlan(scope: StudyScope | undefined, waiting: boolean) {
  const api = useStudyApi()
  return useSiteQuery(
    [area, 'plan', scope],
    (signal) => api.plan(scope!, signal),
    !!scope,
    // A run that ends changes what can start next.
    ({ active }) => waiting || !!active,
  )
}
export function useStudyHeads(host: string | undefined) {
  const api = useStudyApi()
  return useSiteQuery(
    [area, 'heads', host],
    (signal) => api.list(host!, signal),
    !!host,
    ({ items }) => items.some(isRunning),
  )
}
export function useStudyDetail(key: string | number | undefined) {
  const api = useStudyApi()
  return useSiteQuery(
    [area, 'detail', key],
    (signal) => api.detail(key!, signal),
    key !== undefined,
    ({ run, wordingState }) => isRunning(run) || wordingState === 'pending',
  )
}
// Whether an earlier deep analysis of the same competitor is there to compare with.
export const hasEarlier = (pages: StudyPage[]) => pages.some(({ previous }) => previous !== null)
// The first analysis has nothing earlier. Then the keywords that moved tell the course.
const withCourse = (pages: StudyPage[]) =>
  hasEarlier(pages)
    ? pages
    : pages.map((page) => ({ ...page, course: page.keywordTrend ?? page.course }))
// A finished run never changes, so its articles load once.
export function useStudyPages(id: string) {
  const api = useStudyApi()
  const { site, generation } = usePage()
  return useQuery({
    queryKey: ['competitor-study-pages', generation, site.workspaceId, site.accessRevision, id],
    queryFn: async ({ signal }) => withCourse(await api.pages(id, signal)),
    staleTime: Infinity,
    retry: false,
  })
}
export function useStudyWatch(scope: StudyScope | undefined) {
  const api = useStudyApi()
  return useSiteQuery([area, 'watch', scope], (signal) => api.watched(scope!, signal), !!scope)
}

export type MissingPart = StudyPlan['missing'][number]
export const missingModule = {
  pages: 'pages',
  keywords: 'ranked',
  linkPages: 'linkPages',
  gap: 'gap',
} as const satisfies Record<MissingPart, string>

// Whether the ordered lists are still on their way, and the reason if one will not come.
export function useDelivery(
  scope: StudyScope | undefined,
  parts: readonly MissingPart[],
  waiting: boolean,
) {
  const profile = useProfileApi()
  const { site } = usePage()
  return useSiteQuery(
    [area, 'delivery', scope, parts],
    async (signal) => {
      const { host, market } = scope!
      const asked = [
        ...(parts.some((part) => part === 'pages' || part === 'keywords')
          ? [{ domain: host, group: 'keywords' as const }]
          : []),
        ...(parts.includes('linkPages') ? [{ domain: host, group: 'backlinks' as const }] : []),
        ...(parts.includes('gap') ? [{ domain: site.domain, group: 'keywords' as const }] : []),
      ]
      const found = await Promise.all(
        asked.map(({ domain, group }) =>
          profile.status({ domain, group, market, rivals: domain === host ? [] : [host] }, signal),
        ),
      )
      const wanted = parts.flatMap((part) =>
        found
          .filter(({ domain }) => (part === 'gap') === (domain !== host))
          .flatMap(({ modules }) => modules)
          .filter(
            ({ module, rival }) => module === missingModule[part] && (part !== 'gap' || rival === host),
          ),
      )
      return {
        running: wanted.some(({ state }) => state === 'running'),
        failed: wanted.find(({ state }) => state === 'failed'),
      }
    },
    !!scope && parts.length > 0,
    ({ running }) => waiting || running,
  )
}
