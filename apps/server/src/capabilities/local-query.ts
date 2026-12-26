import { instant, type Missing } from '@crawlfoundry/contracts/agent/common'
import type { Direction, LocalNumbers, LocalOneInput } from '@crawlfoundry/contracts/agent/local'
import {
  projectPoint,
  type AreaPosition,
  type LocalFigures,
  type LocalMeasurement,
  type LocalMeasurementHead,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { addresses, Fault, readLocalMeasurement, withheldLocalMeasurements } from '@crawlfoundry/core'
import { readBusinesses } from '@crawlfoundry/core/local-businesses'
import type { z } from 'zod'
import type { Call } from './registry.ts'

// Why a list about saved businesses is empty, and what comes next with the tools of this
// connection. Nothing when businesses are saved.
export async function noBusiness(call: Call, field: string): Promise<Missing[]> {
  if ((await readBusinesses(call.db, call.actor, call.site.id)).items.length) return []
  const [finds, saves] = [call.as('local', 'buy'), call.as('local', 'write')]
  const next = [
    'No business is saved yet.',
    saves && 'local_save with action business_add saves one by its Google Maps address.',
    finds && 'local_preview with action search prices finding it by name.',
    !saves && !finds && 'A person can save one in the app under Local rankings.',
  ]
  return [{ fields: [field], reason: 'not_measured', next: next.filter(Boolean).join(' ') }]
}

export const linkOf = (surface?: LocalSurface) =>
  surface === 'maps' ? addresses.sitePaths.localMaps : addresses.sitePaths.local
export const rounded = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
export const numbers = ({ average, ...figures }: LocalFigures): LocalNumbers => ({
  ...figures,
  ...{ notFound: figures.measured - figures.found, averagePosition: rounded(average) },
})
type Head = Pick<LocalMeasurementHead, 'surface' | 'location' | 'business'>
export const headOf = ({ surface, location, business }: Head) => ({
  ...{ surface, location },
  business: business && { id: business.id, name: business.name },
})
export const measuredOf = (
  row: Head & Pick<LocalMeasurementHead, 'phrase' | 'device' | 'observedAt'>,
) => ({ ...headOf(row), phrase: row.phrase, device: row.device, measuredAt: instant(row.observedAt) })

const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const
type Position = z.infer<typeof AreaPosition>
export function directionOf(center: Position, point: Position): Direction {
  const { east, north, metres } = projectPoint(center, point)
  if (metres < 1) return 'centre'
  const eighth = Math.round(Math.atan2(east, north) / (Math.PI / 4))
  return directions[(eighth + 8) % 8] ?? 'N'
}

// Measurements that were bought without the consent to hand them on stay in the app. An answer
// that could only be empty because of them is refused, so nobody reads it as a bad result.
export async function localGaps(
  { db, actor, site }: Call,
  { any, fields }: { any: boolean; fields: string[] },
): Promise<Missing[]> {
  const withheld = await withheldLocalMeasurements(db, actor, site.id)
  if (withheld) {
    if (!any) throw new Fault('not_shared')
    return [{ fields, reason: 'not_shared' }]
  }
  return any ? [] : [{ fields, reason: 'not_measured' }]
}
// One measurement by its ID. Runs name it even when its content has to stay in the app.
export async function opened<T>({ db, actor, site }: Call, id: string, read: Promise<T>) {
  try {
    return await read
  } catch (error) {
    if (error instanceof Fault && error.code === 'not_found')
      if (await withheldLocalMeasurements(db, actor, site.id, id)) throw new Fault('not_shared')
    throw error
  }
}

// ------------------------------------------------------------ one measurement

type Read = Pick<LocalMeasurement, 'figures' | 'points' | 'measurement'>
function around({ measurement, points }: Read) {
  const spots = new Map<string, typeof points>()
  for (const point of points) {
    const direction = directionOf(measurement.center, point)
    spots.set(direction, [...(spots.get(direction) ?? []), point])
  }
  return (['centre', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const).flatMap((direction) => {
    const here = spots.get(direction)
    if (!here) return []
    const ranks = here.flatMap(({ rank }) => (rank === null ? [] : [rank]))
    return {
      ...{ direction, found: ranks.length },
      measured: here.filter(({ checked }) => checked !== null).length,
      averagePosition: rounded(
        ranks.length ? ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length : null,
      ),
    }
  })
}
function judged({ figures, measurement }: Read, name: string) {
  const { planned, measured, found, top3 } = figures
  if (!measured) return 'No point of this grid could be measured.'
  const gaps = planned - measured
  const where = measurement.surface === 'maps' ? 'on Google Maps' : 'in the web results'
  const start = found
    ? `${name} is found ${where} at ${found} of ${measured} measured points.`
    : `${name} is not found ${where} at any of ${measured} measured points.`
  const front = top3.eligible
    ? ` It is among the first three at ${top3.hits} of ${top3.eligible} points.`
    : ''
  return start + front + (gaps ? ` ${gaps} points were not measured.` : '')
}
export async function oneOf(
  call: Call,
  { measurementId: id, subject, band }: z.output<typeof LocalOneInput>,
) {
  const query = { id, ...(subject && { subject }), ...(band && { band }) }
  const read = readLocalMeasurement(call.db, call.actor, call.site.id, query)
  const found = await opened(call, id, read)
  const { measurement: head, figures } = found
  return {
    data: {
      verdict: judged(found, found.subject.name),
      ...{ id: head.id, ...measuredOf(head) },
      ...{ market: head.market, language: head.language, center: head.center },
      ...{ radiusM: head.radiusM, depth: head.depth, subject: found.subject },
      ...{ figures: numbers(figures), directions: around(found) },
    },
    asOf: head.observedAt,
    source: 'mixed' as const,
    coverage: { known: figures.measured, total: figures.planned },
    link: linkOf(head.surface),
  }
}
