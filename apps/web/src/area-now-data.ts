import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AreaNow, AreaQuote, AreaSchedule, DocumentId } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export type Device = AreaSchedule['config']['devices'][number]
export type Choice = { keywords: string[]; devices: Device[] }
// What the person chose for a grid, the finished run they already dealt with, and since when they
// are on the page. It outlives a change of the measurement shown.
export type MeasureMemory = { since: number; grid?: string; choice?: Choice; seen?: string }
export type Shown = { id: DocumentId; observedAt: number; device: Device }

const day = 86_400_000

// The stored grid of the shown measurement and what is measured of it right now.
export function useAreaNow(shown: Shown) {
  const { client } = usePage()
  const cache = useQueryClient()
  const query = useSiteQuery(
    ['area-now', { part: 'grid', document: shown.id }],
    (signal) => client.areaNow(shown.id, signal),
    true,
    ({ run }) => run?.open === true,
  )
  // A finished run brings new measurements for the map, its dates and the list of keywords.
  const open = query.data?.run?.open === true
  const before = useRef(open)
  useEffect(() => {
    if (before.current && !open)
      cache
        .invalidateQueries({ predicate: ({ queryKey }) => queryKey[5] === 'documents' })
        .catch(() => undefined)
    before.current = open
  }, [cache, open])
  return query
}

// A finished measurement stays in the bar until its result is on the map or the person goes on.
// Who comes later finds the result among the dates, but not that a run brought none.
export function finishedRun({ run }: AreaNow, shown: Shown, memory: MeasureMemory) {
  if (!run?.once || run.open || run.scheduleId === memory.seen || run.measurements.includes(shown.id))
    return undefined
  const at = run.finishedAt ?? run.at ?? 0
  const from = run.measurements.length ? memory.since : memory.since - day
  return at > shown.observedAt && at > from ? run : undefined
}

export function choiceOf({ id, config }: AreaSchedule, shown: Shown, memory: MeasureMemory): Choice {
  const kept = memory.grid === id ? memory.choice : undefined
  const devices = config.devices.filter((device) =>
    kept ? kept.devices.includes(device) : device === shown.device,
  )
  return {
    keywords: config.keywords.filter((phrase) => !kept || kept.keywords.includes(phrase)),
    devices: devices.length ? devices : config.devices,
  }
}

const settling = 350
const minutes = 60_000
// Price, payer and offer for exactly this choice. Every choice has its own offer, and going back
// to one uses it again, because a person can only hold a limited number of them.
export function useAreaPrice(grid: AreaSchedule, choice: Choice, enabled: boolean) {
  const { client, generation, site } = usePage()
  const cache = useQueryClient()
  const key = JSON.stringify([grid.id, grid.version, choice])
  const [settled, settle] = useState(key)
  useEffect(() => {
    const timer = window.setTimeout(() => settle(key), settling)
    return () => window.clearTimeout(timer)
  }, [key])
  const scope = ['area-now-price', generation, site.workspaceId, site.accessRevision]
  const query = useQuery({
    queryKey: [...scope, key],
    enabled: enabled && settled === key && choice.keywords.length > 0,
    staleTime: Infinity,
    gcTime: 5 * minutes,
    retry: false,
    refetchOnReconnect: false,
    // After topping up in another window.
    refetchOnWindowFocus: ({ state }: { state: { data: AreaQuote | undefined } }) =>
      state.data?.reason === 'balance' ? 'always' : false,
    queryFn: () =>
      client.previewAreaSchedule({
        config: { ...grid.config, ...choice },
        ...{ cadence: grid.cadence, maximumRuns: 1, firstAt: null },
        ...{ capPerRunCents: null, capTotalCents: null },
      }),
  })
  return { query, spent: () => cache.removeQueries({ queryKey: scope }) }
}
