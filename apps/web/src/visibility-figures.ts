import type { Measurements } from '@crawlfoundry/contracts/visibility-summary'
import { dayIn } from './analytics-labels.ts'
import { pointKey } from './overview-ai-data.ts'

export type Point = Measurements['points'][number]
export type Names = Measurements['names']

// The measurement every figure of the page belongs to.
export const nowOf = ({ points, current }: Measurements) =>
  points.find((point) => point.id === current) ?? points.at(-1)

// What a brand is called. Its place in the fixed list gives it one colour everywhere.
export const brandOf = (names: Names, domain: string, own: boolean) => {
  const at = names.findIndex((row) => row.domain === domain && row.own === own)
  return {
    name: names[at]?.name ?? domain,
    known: !!names[at]?.name,
    look: 'kv-tone-' + (own ? 0 : Math.max(1, at)),
  }
}

export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

// The keys of a chart. Several measurements of one day keep their time.
export function pointKeys(points: readonly { at: number }[]) {
  const days = points.map(({ at }) => ({ at, day: dayIn(at, zone()) }))
  return days.map((_, i) => pointKey(days, i))
}

// The leader stands first, brands nobody knows a name of last.
export const byShare = <T extends { mentionedPercent: number | null }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => (b.mentionedPercent ?? -1) - (a.mentionedPercent ?? -1))

// What is still missing for a comparison with others, as useRivalStep takes it.
export const rivalState = ({ names, competition, offer }: Measurements) => ({
  reason: names.some((row) => !row.own) ? null : competition ? ('none' as const) : ('module' as const),
  offer,
})
