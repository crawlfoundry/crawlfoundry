import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { Site, UrlId } from '@crawlfoundry/contracts/access'
import {
  BriefFactSaved,
  ContentBrief,
  ContentBriefs,
  ContentComparison,
  ContentDecided,
  LinksQuery,
  LinkSuggestions,
  Opportunities,
  OpportunityInput,
  PageClicks,
  PageComparison,
  PageScore,
  type BriefFact,
  type BriefId,
  type BriefRequest,
  type CheckAddress,
  type CheckText,
  type ContentDecision,
  type PageClicksInput,
  type StepTask,
} from '@crawlfoundry/contracts/agent/content'
import { TasksOpened, WritingPlan } from '@crawlfoundry/contracts/agent/content-api'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import { TrashEntry } from '@crawlfoundry/contracts/trash'
import type { ContentApi } from '@crawlfoundry/server/content'
import { z } from 'zod'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

const Deleted = z.strictObject({ items: z.array(TrashEntry) })

// Scores, opportunities and briefs of the website (docs/public/mcp-content.md).
export function contentApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<ContentApi>('/', { headers }).api.v1.workspaces[':workspaceId'].content
  const param = { workspaceId }
  const own = (briefId: BriefId) => ({ param: { ...param, briefId } })
  return {
    opportunities: (json: OpportunityInput, signal: AbortSignal) =>
      read(
        route.opportunities.$post({ param, json: OpportunityInput.parse(json) }, { init: { signal } }),
        Opportunities,
      ),
    score: (pageId: UrlId, signal: AbortSignal) =>
      read(
        route.scores[':pageId'].$get({ param: { ...param, pageId } }, { init: { signal } }),
        PageScore,
      ),
    clicks: (json: PageClicksInput, signal: AbortSignal) =>
      read(route.clicks.$post({ param, json }, { init: { signal } }), PageClicks),
    links: (json: LinksQuery, signal: AbortSignal) =>
      read(
        route.links.$post({ param, json: LinksQuery.parse(json) }, { init: { signal } }),
        LinkSuggestions,
      ),
    // Free, and nothing is stored.
    checkText: (json: CheckText, signal: AbortSignal) =>
      read(route['check-text'].$post({ param, json }, { init: { signal } }), ContentComparison),
    checkPage: (json: CheckAddress, signal: AbortSignal) =>
      read(route['check-address'].$post({ param, json }, { init: { signal } }), PageComparison),
    decide: (json: ContentDecision) => read(route.decisions.$post({ param, json }), ContentDecided),
    stepTask: (json: StepTask) => read(route['step-tasks'].$post({ param, json }), TaskCreated),
    async careTask(pageId: UrlId): Promise<TaskCreated> {
      const { tasks } = await read(
        route['page-tasks'].$post({ param, json: { pages: [pageId] } }),
        TasksOpened,
      )
      const [task] = tasks
      if (tasks.length !== 1 || task?.id !== pageId) throw new RequestError('unavailable')
      return { packageId: task.taskId, status: task.status }
    },
    plan: (json: BriefRequest, signal: AbortSignal, briefId?: BriefId) =>
      read(route.plan.$post({ param, json: { ...json, briefId } }, { init: { signal } }), WritingPlan),
    briefs: async (signal: AbortSignal) => {
      const items: ContentBriefs['items'] = []
      for (;;) {
        const json = { latest: true, limit: 500, offset: items.length }
        const page = await read(
          route.briefs.list.$post({ param, json }, { init: { signal } }),
          ContentBriefs,
        )
        items.push(...page.items)
        if (!page.items.length || items.length >= page.total) return items
      }
    },
    brief: (briefId: BriefId, signal: AbortSignal) =>
      read(route.briefs[':briefId'].$get(own(briefId), { init: { signal } }), ContentBrief),
    saveBrief: (json: BriefRequest, briefId?: BriefId) =>
      read(route.briefs.$post({ param, json: { ...json, briefId } }), ContentBrief),
    removeBrief: (briefId: BriefId) =>
      read(route.briefs[':briefId'].$delete({ ...own(briefId), query: { topic: 'all' } }), Deleted),
    fact: (json: BriefFact) => read(route.facts.$post({ param, json }), BriefFactSaved),
    briefTask: (briefId: BriefId) => read(route.tasks.$post({ param, json: { briefId } }), TaskCreated),
  }
}
export function useContentApi() {
  const { data, site } = usePage()
  const { session } = data.identity
  return useMemo(() => contentApi(session, site), [session, site.workspaceId, site.accessRevision])
}
// Every query of this area starts with this word, so a change reads all of them again.
export const contentKey = 'content'
export function useContentChanged() {
  const queries = useQueryClient()
  return () => {
    queries
      .invalidateQueries({ predicate: ({ queryKey }) => queryKey.includes(contentKey) })
      .catch(() => undefined)
  }
}

export function useOpportunities(input: OpportunityInput, enabled = true) {
  const api = useContentApi()
  // Sorting and paging keep the rows on screen until the next ones are there.
  const key = { part: input.pageId ?? 'list', ...input }
  return useSiteQuery([contentKey, 'list', key], (signal) => api.opportunities(input, signal), enabled)
}
export function useMissingTopics(sort: 'volume' | 'difficulty') {
  const { site, generation } = usePage()
  const api = useContentApi()
  const scope = ['feature', generation, site.workspaceId, site.accessRevision, site.revision, contentKey]
  return useInfiniteQuery({
    queryKey: [...scope, 'missing', sort],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.opportunities({ reason: 'missing', sort, limit: 500, offset: pageParam }, signal),
    getNextPageParam: (last, _, offset) => {
      const next = offset + last.items.length
      return last.items.length && next < last.total ? next : undefined
    },
    placeholderData: (previous, before) =>
      scope.every((value, i) => i === 4 || before?.queryKey[i] === value) ? previous : undefined,
    retry: false,
    gcTime: 0,
  })
}

export function usePageScore(pageId: UrlId) {
  const api = useContentApi()
  return useSiteQuery([contentKey, 'score', pageId], (signal) => api.score(pageId, signal))
}

// The course of one page. A missing or old period is read from Google once, free of charge and
// without a click, by whoever may do that.
export function usePageClicks(pageId: UrlId, period: '3m' | '6m' | '12m') {
  const api = useContentApi()
  const { site } = usePage()
  const query = useSiteQuery([contentKey, 'clicks', { part: pageId, period }], (signal) =>
    api.clicks({ pageId, period }, signal),
  )
  const asked = useRef(new Set<string>())
  const changed = useContentChanged()
  const key = pageId + ' ' + period
  const found = query.isPlaceholderData ? undefined : query.data
  const load = useMutation({
    mutationFn: () => api.clicks({ pageId, period, load: true }, AbortSignal.timeout(60_000)),
    onSettled: changed,
  })
  const wanted =
    !!found &&
    site.canStart &&
    !!site.indicators?.search?.history?.canRefresh &&
    (found.stale || found.missing === 'not_measured')
  useEffect(() => {
    if (!wanted || asked.current.has(key)) return
    asked.current.add(key)
    load.mutate()
  }, [wanted, key])
  return { query, reading: load.isPending || (wanted && !asked.current.has(key)) }
}

// A search that waits until somebody stops typing.
export function useSettled<T>(value: T, delay = 300) {
  const [settled, settle] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => settle(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}
export const gone = (error: unknown) => error instanceof RequestError && error.code === 'not_found'
