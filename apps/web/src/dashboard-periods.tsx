import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'
import { useQueries } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { workspaceApi, errorLabel, RequestError } from './api.ts'
import type { Against } from './comparison.ts'
import type { Page } from './context.ts'
import { type Period, type Source, type SavedReadings } from './dashboard-data.ts'
import { targetsFor, type Target } from './dashboard-period-data.ts'
import type { Label } from './messages.ts'
import { sourceIssue } from './source-info.tsx'
import { useSourceRenewal } from './source-renewal.ts'
import { needsFetch } from './window-report-data.ts'

type Board = Pick<Page, 't' | 'generation' | 'data' | 'feed'>
export type PeriodProblem = { domain: string; label: Label }
export type PeriodStatus = { loading: boolean; problems: PeriodProblem[] }

async function retrieve(session: string, target: Target, refresh: boolean, signal: AbortSignal) {
  const { site, request } = target
  const data = await workspaceApi(session, site).sourcePeriod({ ...request, refresh }, signal)
  if (!refresh && data.series && data.fetchedAt !== target.at) throw new RequestError('proxy')
  return data
}

// One automatic load per stored state and visit. The server bounds the rest: a fresh
// period answers from its store, a running one refuses a second lease.
const attempted = new Set<string>()
const parallel = 2
// Waits while a refresh of the source or another window reads the same source.
const waits = [20_000, 20_000, 5_000, 1_500]
const identity = (target: Target) =>
  [target.site.workspaceId, target.field, target.request.key, target.request.span].join('/')

// The stored reports of the chosen step for every website. What is stored shows at
// once. A missing or outdated report of a connected source loads itself in the
// background, like the period of the website overview. Nothing here costs money.
export function useDashboardPeriods(
  page: Board,
  sites: WorkspaceOverview[],
  period: Period,
  against: Against = 'previous',
) {
  const targets = targetsFor(sites, period, against === 'year')
  // A source report that ends on an older day than yesterday is fetched again first.
  const renewing = useSourceRenewal(page, sites)
  const saved = targets.filter((t) => t.at !== undefined)
  const queries = useQueries({
    queries: saved.map((target) => {
      const { site, request, at } = target
      return {
        queryKey: [
          'feature',
          page.generation,
          site.workspaceId,
          site.accessRevision,
          site.revision,
          'dashboard-period',
          request.key,
          request.span,
          request.compare,
          at,
        ],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          try {
            return await retrieve(page.data.identity.session, target, false, signal)
          } catch (error) {
            if (
              !signal.aborted &&
              error instanceof RequestError &&
              ['unauthorized', 'forbidden', 'not_found', 'conflict'].includes(error.code)
            )
              page.feed.refresh()
            throw error
          }
        },
        retry: false,
        // The key names the stored report (its fetch time and the website revisions),
        // so its figures never change. Switching periods back and forth reads them
        // from memory for an hour. Signing out clears the whole cache.
        staleTime: Infinity,
        gcTime: 60 * 60_000,
        // Any change on the website reads its stored report again. The figures of the
        // same report stay in place meanwhile, without a blink or a loading mark.
        placeholderData: (previous: PeriodResult | undefined) =>
          previous?.workspaceId === site.workspaceId &&
          previous.feature === request.feature &&
          previous.span === request.span
            ? previous
            : undefined,
      }
    }),
  })
  const readings = new Map<string, SavedReadings>()
  const reading = new Set<string>()
  const results = new Map<Target, PeriodResult>()
  const unsettled = new Set<string>()
  saved.forEach((target, i) => {
    const query = queries[i]
    if (!query?.data) {
      if (!query?.isError) reading.add(identity(target))
      return
    }
    // Figures of the read before stay visible, but only a finished read decides
    // whether the report is due. Until then the target waits.
    if (query.isPlaceholderData) unsettled.add(identity(target))
    else results.set(target, query.data)
    const id = target.site.workspaceId
    const row = readings.get(id) ?? {}
    if (target.exact) row[target.field] = query.data
    else {
      row.more ??= {}
      ;(row.more[target.field] ??= []).push(query.data)
    }
    readings.set(id, row)
  })
  // Only the report of the chosen step is loaded, and the one behind its comparison, only where the viewer may and the
  // stored state asks for it.
  const due = targets.filter((target) => {
    const id = identity(target)
    if (!target.needed || !target.canRefresh || reading.has(id) || unsettled.has(id)) return false
    const result = results.get(target)
    return !result || needsFetch(result, target.through)
  })
  const mark = (target: Target) =>
    [page.generation, identity(target), target.at, results.get(target)?.fetchedAt, target.through].join(
      '/',
    )
  const signature = due.map(mark).join()
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [problems, setProblems] = useState<ReadonlyMap<string, PeriodProblem>>(new Map())
  const run = useRef<AbortController | null>(null)
  // Leaving the step or the page ends its loads. A load cut short may start again.
  useEffect(() => {
    const controller = new AbortController()
    run.current = controller
    return () => {
      controller.abort()
      setBusy(new Set())
      setProblems(new Map())
    }
  }, [period, page.generation])
  useEffect(() => {
    const controller = run.current
    if (!controller || !due.some((target) => !attempted.has(mark(target)))) return
    const session = page.data.identity.session
    const signal = controller.signal
    async function load(target: Target, key: string, left: number): Promise<void> {
      const id = identity(target)
      const domain = target.site.domain
      let label: Label | undefined
      let again = false
      try {
        const data = await retrieve(session, target, true, signal)
        again = data.issue === 'quota' && left > 0
        if (data.issue && !again) label = sourceIssue[data.issue]
      } catch (error) {
        if (!signal.aborted) label = errorLabel(error)
      }
      if (again && !signal.aborted) {
        // Most reads end within seconds, so the first waits are short.
        await new Promise((resolve) => setTimeout(resolve, waits[left - 1]))
        if (!signal.aborted) return load(target, key, left - 1)
      }
      if (signal.aborted) {
        attempted.delete(key)
        return
      }
      setProblems((list) => {
        const next = new Map(list)
        if (label) next.set(id, { domain, label })
        else next.delete(id)
        return next
      })
      setBusy((list) => new Set([...list].filter((item) => item !== id)))
    }
    // Changing the step quickly loads only the step that stays.
    const timer = setTimeout(() => {
      const queue = due.flatMap((target) => {
        const key = mark(target)
        if (attempted.has(key)) return []
        attempted.add(key)
        return [{ target, key }]
      })
      if (!queue.length) return
      setBusy((list) => new Set([...list, ...queue.map(({ target }) => identity(target))]))
      // A source gives one report at a time. Two at once would make the second one wait.
      const sources = Map.groupBy(queue, ({ target }) => target.site.workspaceId + '/' + target.field)
      const lanes = [...sources.values()]
      let next = 0
      const worker = async () => {
        for (let lane = lanes[next++]; lane && !signal.aborted; lane = lanes[next++])
          for (const item of lane) await load(item.target, item.key, waits.length)
      }
      Promise.all(Array.from({ length: parallel }, worker))
        .catch(() => undefined)
        .finally(() => {
          if (!signal.aborted) page.feed.refresh()
        })
    }, 400)
    return () => clearTimeout(timer)
  }, [signature])
  function status(source: Source, ids: string[]): PeriodStatus {
    const visible = new Set(ids)
    const scope = targets
      .filter((t) => t.exact && t.field === source && visible.has(t.site.workspaceId))
      .map(identity)
    return {
      loading:
        scope.some((id) => busy.has(id) || reading.has(id)) ||
        (source !== 'a' && ids.some((id) => renewing(id, source))),
      problems: scope.flatMap((id) => problems.get(id) ?? []),
    }
  }
  return { readings, status }
}
