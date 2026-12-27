import { useEffect, useRef } from 'react'
import {
  documentPage,
  type AreaRunNow,
  type DocumentInfo,
  type LocalOverviewPlace,
  type LocalOverviewRow,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { RequestError } from './api.ts'
import type { EndedRun } from './area-measure.tsx'
import type { PlaceAct, PlaceAction } from './area-places.tsx'
import { areaSpots, type Device, type LocalBody, type Reading, type Spot } from './area-view.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

export type LocalDocument = DocumentInfo & { body: LocalBody }
export const kindOf = (surface: LocalSurface) =>
  surface === 'maps' ? ('mapsMeasurement' as const) : ('areaMeasurement' as const)

// Five measurements stand below the map, a page of the series holds five times as many.
export const slots = 5
export const windowsPerPage = documentPage / slots
export type Entry = { id: string; at: number; spots: Spot[] }
export function useSeries(surface: LocalSurface, id: string | undefined, page: number) {
  const { client, site } = usePage()
  const kind = kindOf(surface)
  return useSiteQuery(
    ['documents', 'local-series', { part: surface, id, page }],
    async (signal) => {
      const answer = await client.browse(
        {
          ...{ kind, page, areaSeries: id as DocumentInfo['id'] },
          domain: WebsiteDomain.parse(site.domain),
        },
        signal,
      )
      if (answer.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const entries = answer.items.map((item): Entry => {
        const info = item.area ?? item.maps
        if (item.workspaceId !== site.workspaceId || item.kind !== kind || info?.domain !== site.domain)
          throw new RequestError('proxy')
        return {
          ...{ id: item.id, at: info.observedAt },
          spots: item.area ? areaSpots(item.area) : (item.maps?.points ?? []),
        }
      })
      return { entries, total: answer.total }
    },
    !!id,
  )
}
export function useLocalDocument(surface: LocalSurface, id: string | undefined, enabled = true) {
  const { client, site } = usePage()
  const kind = kindOf(surface)
  return useSiteQuery(
    ['documents', 'local-document', { part: surface, id }],
    async (signal): Promise<LocalDocument | null> => {
      const doc = await client
        .document(kind, id as DocumentInfo['id'], signal)
        .catch((error: unknown) => {
          if (error instanceof RequestError && error.code === 'not_found') return null
          throw error
        })
      if (!doc) return null
      const { body } = doc
      if (
        doc.id !== id ||
        doc.workspaceId !== site.workspaceId ||
        (body.kind !== 'areaMeasurement' && body.kind !== 'mapsMeasurement') ||
        body.kind !== kind ||
        body.domain !== site.domain
      )
        throw new RequestError('proxy')
      return { ...doc, body }
    },
    enabled && !!id,
  )
}

export type DetailProps = {
  surface: LocalSurface
  // Missing while a keyword is measured for the first time.
  doc: LocalDocument | undefined
  // The measurement on screen belongs to the choice before.
  busy: boolean
  phrase: string
  place: LocalOverviewPlace
  places: readonly LocalOverviewPlace[]
  rows: readonly LocalOverviewRow[]
  run: AreaRunNow | null
  // Whether something runs has been answered. Before that no price is asked for.
  known: boolean
  ended: EndedRun | undefined
  // Only for people who plan and pay for measurements.
  plan: boolean
  back: () => void
  openRow: (row: LocalOverviewRow) => void
  openDocument: (id: string) => void
  openPlace: PlaceAct
  device: (device: Device) => void
  edit: (place: LocalOverviewPlace, step?: 'words' | 'start') => void
  act: (place: LocalOverviewPlace, action: PlaceAction) => void
  add: () => void
}

export const noReading: Reading = { checked: null, rank: null }

// Follows a keyword from its running measurement to the finished one.
export function useArrival(live: boolean, id: string | null | undefined, open: (id: string) => void) {
  const was = useRef({ live, id })
  const opener = useRef(open)
  opener.current = open
  useEffect(() => {
    const last = was.current
    if (last.live && !live && id && id !== last.id) opener.current(id)
    // Until the finished measurement is listed the old state stays the reference.
    if (live || !last.live || id !== last.id) was.current = { live, id }
  }, [live, id])
}
