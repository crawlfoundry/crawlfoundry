import {
  AreaGridConfig,
  areaGridSizes,
  gridPointCount,
  mapsDepth,
  type AreaGridSize,
  type AreaSchedule,
  type Coordinate,
  type LocalBusiness,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { over } from './area-store.ts'
import type { Device, LocalBody } from './area-view.ts'

// What the window of a place edits, and what it becomes.

export type Repeat = 'once' | AreaSchedule['cadence']
export type Depth = AreaGridConfig['depth']
// A listing on Google Maps. Without `saved` it is not one of the businesses of this website yet.
export type BusinessChoice = {
  key: string
  details: Pick<LocalBusiness, 'cid' | 'placeId' | 'name' | 'address' | 'position'>
  saved?: Pick<LocalBusiness, 'id'> | undefined
  category?: string | null
  rating?: number | null
  reviews?: number | null
}
export type PlanDraft = {
  location: string
  // What tells towns of one name apart, or the address.
  note: string
  // Where the place itself lies, and where the grid stands after moving it.
  home: Coordinate | null
  center: Coordinate | null
  business: BusinessChoice | null
  market: Market['market']
  language: Market['language']
  radiusM: number
  grid: AreaGridSize
  devices: Device[]
  depth: Depth
  keywords: string[]
  repeat: Repeat
}

const day = 86_400_000
const usualRuns = (repeat: Repeat) => (repeat === 'once' ? 1 : 12)
const repeatOf = ({ maximumRuns, cadence }: AreaSchedule): Repeat =>
  maximumRuns === 1 ? 'once' : cadence

export const usualGrid = (surface: LocalSurface) =>
  surface === 'maps'
    ? { radiusM: 2000, grid: '5x5' as const, devices: ['mobile' as const], depth: mapsDepth as Depth }
    : { radiusM: 2000, grid: 'ring9' as const, devices: ['mobile' as const], depth: 10 as Depth }

export const newDraft = (
  surface: LocalSurface,
  market: Pick<Market, 'market' | 'language'>,
): PlanDraft => ({
  ...{ location: '', note: '', home: null, center: null, business: null, keywords: [] },
  ...{ market: market.market, language: market.language, repeat: 'once' },
  ...usualGrid(surface),
})
export function draftOf(schedule: AreaSchedule): PlanDraft {
  const { config } = schedule
  const { business } = config
  return {
    ...{ location: config.location, note: '', home: config.center, center: config.center },
    business: business
      ? {
          ...{ key: business.id, saved: business },
          details: { ...business, address: null, position: config.center },
        }
      : null,
    ...{ market: config.market, language: config.language, radiusM: config.radiusM },
    ...{ grid: config.grid, devices: config.devices, depth: config.depth },
    ...{ keywords: config.keywords, repeat: repeatOf(schedule) },
  }
}
// A measured place without a schedule, such as an import.
export function draftFrom(body: LocalBody, keywords: readonly string[]): PlanDraft {
  const count = body.points.length
  const maps = body.kind === 'mapsMeasurement'
  return {
    ...{ location: body.market.location, note: '', home: body.center, center: body.center },
    business: maps
      ? {
          ...{ key: body.business.id, saved: body.business },
          details: { ...body.business, address: null, position: body.center },
        }
      : null,
    ...{ market: body.market.market, language: body.market.language },
    radiusM: Math.max(500, body.radiusM),
    grid: maps
      ? body.grid
      : (areaGridSizes.find((size) => gridPointCount(size) === count && size !== '3x3') ?? 'ring9'),
    devices: [body.market.device],
    depth: maps ? mapsDepth : body.depth === 20 || body.depth === 30 ? body.depth : 10,
    ...{ keywords: [...keywords], repeat: 'once' },
  }
}

// The town at the end of an address names the area of a business.
export function townOf({ name, address }: Pick<LocalBusiness, 'name' | 'address'>) {
  const parts = address?.split(',') ?? []
  const numbered = parts.findLast((part) => /\d{4,5}\s+\p{L}/u.test(part))
  const town = numbered?.replace(/^.*?\d{4,5}\s+/u, '').trim()
  return (town && town.length > 1 ? town : name).slice(0, 64)
}

export function configOf(draft: PlanDraft, surface: LocalSurface): AreaGridConfig | null {
  const { business } = draft
  const own = business?.saved && {
    ...{ id: business.saved.id, cid: business.details.cid },
    ...{ placeId: business.details.placeId, name: business.details.name },
  }
  if (surface === 'maps' && !own) return null
  return (
    AreaGridConfig.safeParse({
      ...{ location: draft.location, market: draft.market, language: draft.language },
      ...{ engine: 'google', center: draft.center, radiusM: draft.radiusM, grid: draft.grid },
      ...{ keywords: draft.keywords, devices: draft.devices, depth: draft.depth },
      ...(surface === 'maps' && { surface: 'maps', business: own }),
    }).data ?? null
  )
}

function addMonths(base: Date, months: number) {
  const next = new Date(base)
  next.setUTCMonth(base.getUTCMonth() + months + 1, 0)
  next.setUTCDate(Math.min(base.getUTCDate(), next.getUTCDate()))
  return next.getTime()
}

const after = (at: number, repeat: Repeat) => {
  if (repeat !== 'monthly') return at + (repeat === 'daily' ? 1 : 7) * day
  return addMonths(new Date(at), 1)
}
// A changed schedule keeps its next date. One that starts anew follows the last measurement.
export function firstDate(
  schedule: AreaSchedule | undefined,
  repeat: Repeat,
  measuredAt: number | null,
  now: number,
) {
  if (!schedule || repeat === 'once') return null
  const { nextAt, cadence } = schedule
  if (nextAt !== null && nextAt > now && schedule.state === 'active' && cadence === repeat) return nextAt
  if (
    repeat === 'monthly' &&
    repeatOf(schedule) === repeat &&
    schedule.firstAt !== null &&
    !over(schedule)
  )
    return resumeDate(schedule, now)
  const next = measuredAt === null ? 0 : after(measuredAt, repeat)
  return next > now ? next : null
}

// What the choices store and buy. Dates that ran already count towards the number of dates.
export function planOf(
  draft: PlanDraft,
  surface: LocalSurface,
  old: AreaSchedule | undefined,
  measuredAt: number | null,
  now: number,
) {
  const kept = old && !over(old) ? old : undefined
  const firstAt = firstDate(old, draft.repeat, measuredAt, now)
  const already = kept?.admitted ?? 0
  const config = configOf(draft, surface)
  const terms = config && {
    ...{ config, cadence: draft.repeat === 'once' ? ('monthly' as const) : draft.repeat, firstAt },
    maximumRuns:
      kept && repeatOf(kept) === draft.repeat ? kept.maximumRuns : already + usualRuns(draft.repeat),
    ...{ capPerRunCents: old?.capPerRunCents ?? null, capTotalCents: old?.capTotalCents ?? null },
  }
  return { firstAt, already, terms }
}

// The next date in the rhythm of the schedule. Dates missed during the pause are not made up.
export function resumeDate({ cadence, firstAt }: AreaSchedule, now: number) {
  const first = firstAt ?? now
  if (cadence !== 'monthly') {
    const step = cadence === 'daily' ? day : 7 * day
    return first > now ? first : first + (Math.floor((now - first) / step) + 1) * step
  }
  const base = new Date(first)
  const today = new Date(now)
  const months =
    (today.getUTCFullYear() - base.getUTCFullYear()) * 12 + today.getUTCMonth() - base.getUTCMonth()
  const next = addMonths(base, months)
  return first > now ? first : next > now ? next : addMonths(base, months + 1)
}
