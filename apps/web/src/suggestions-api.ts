import type { PackageId } from '@crawlfoundry/contracts/access'
import {
  ReviewArchive,
  ReviewCount,
  ReviewList,
  ReviewResult,
  type ReviewChoice,
} from '@crawlfoundry/contracts/task-work'
import { read } from './api.ts'
import { useActionClient } from './action-api.ts'
import { optional } from './action-client.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

const root = (workspaceId: string) => '/workspaces/' + workspaceId + '/suggestions'

// What the last review found. Null before the first one and on a server without the route.
// Every tab asks again, because opening the suggestions counts them anew.
export function useSuggestionCount(tab: string) {
  const { site } = usePage()
  const { send } = useActionClient()
  const query = useSiteQuery(['suggestion-count', { part: 'count', tab }], async (signal) => ({
    count: await optional(read(send(root(site.workspaceId) + '/count', { signal }), ReviewCount)),
  }))
  return query.data?.count?.count ?? null
}

export function useSuggestions() {
  const { site } = usePage()
  const { send } = useActionClient()
  return useSiteQuery(['suggestions'], async (signal) => ({
    list: await optional(read(send(root(site.workspaceId), { signal }), ReviewList)),
  }))
}

export const archivePage = 6
export function useSuggestionArchive(page: number) {
  const { site } = usePage()
  const { send } = useActionClient()
  const offset = (page - 1) * archivePage
  return useSiteQuery(['suggestion-archive', { part: 'archive', offset }], (signal) =>
    read(
      send(`${root(site.workspaceId)}/archive?offset=${offset}&limit=${archivePage}`, { signal }),
      ReviewArchive,
    ),
  )
}

export function useSuggestionCommands() {
  const { site } = usePage()
  const { send, commands } = useActionClient()
  return {
    // The change of the website reloads the lists. The answer does not wait for them.
    decide: (body: ReviewChoice) =>
      read(send(root(site.workspaceId) + '/decision', { method: 'POST', body }), ReviewResult),
    restore: (packageId: PackageId) => commands.restore(packageId),
  }
}
