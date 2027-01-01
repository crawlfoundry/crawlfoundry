import { useQueryClient } from '@tanstack/react-query'
import {
  comparisonOutput,
  type ComparisonInput,
  type ComparisonPreview,
} from '@crawlfoundry/contracts/content-comparison'
import { actionClient } from './action-client.ts'
import { read } from './api.ts'
import { working } from './content-comparison-data.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export function useComparisonRoute() {
  const { data, site } = usePage()
  const cache = useQueryClient()
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  const comparisons = '/workspaces/' + site.workspaceId + '/documents/comparisons'
  const post = (body: unknown, signal?: AbortSignal) => ({
    method: 'POST' as const,
    body,
    ...(signal && { signal }),
  })
  return {
    refresh: () => cache.invalidateQueries({ queryKey: ['feature'] }),
    list: (body: ComparisonInput['list'], signal: AbortSignal) =>
      read(send(comparisons + '/list', post(body, signal)), comparisonOutput.list),
    read: (body: ComparisonInput['read'], signal: AbortSignal) =>
      read(send(comparisons + '/read', post(body, signal)), comparisonOutput.read),
    preview: (body: ComparisonPreview, signal: AbortSignal) =>
      read(send(comparisons + '/preview', post(body, signal)), comparisonOutput.preview),
    start: (body: ComparisonInput['start']) =>
      read(send(comparisons + '/start', post(body)), comparisonOutput.start),
    stop: (id: string) => read(send(comparisons + '/stop', post({ id })), comparisonOutput.stop),
    retry: (body: ComparisonInput['retry']) =>
      read(send(comparisons + '/retry', post(body)), comparisonOutput.retry),
    own: (body: ComparisonInput['own']) =>
      read(send(comparisons + '/own', post(body)), comparisonOutput.own),
    fill: (body: ComparisonInput['fill']) =>
      read(send(comparisons + '/fill', post(body)), comparisonOutput.fill),
    draft: (body: ComparisonInput['draft']) =>
      read(send(comparisons + '/draft', post(body)), comparisonOutput.draft),
    task: (body: ComparisonInput['task']) =>
      read(send(comparisons + '/task', post(body)), comparisonOutput.task),
    remove: (id: string) => read(send(comparisons + '/remove', post({ id })), comparisonOutput.remove),
  }
}

export function useComparisonList(page: number) {
  const { list } = useComparisonRoute()
  return useSiteQuery(
    ['comparisons', { part: 'list', page }],
    (signal) => list({ page }, signal),
    true,
    ({ rows }) => rows.some(({ state }) => working(state)),
  )
}
export function useComparisonView(number: number) {
  const { read } = useComparisonRoute()
  return useSiteQuery(
    ['comparison', number],
    (signal) => read({ number }, signal),
    true,
    ({ state }) => working(state),
  )
}
// A price belongs to exactly this search, these assistants and this page.
export function useComparisonPrice(input: ComparisonPreview | undefined) {
  const { preview } = useComparisonRoute()
  return useSiteQuery(
    ['comparison-price', JSON.stringify(input ?? null)],
    (signal) => {
      if (!input) throw new Error('Missing comparison')
      return preview(input, signal)
    },
    !!input,
  )
}
