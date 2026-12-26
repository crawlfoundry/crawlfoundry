import { bars, stack } from './charts.ts'
import { h, type Child } from './dom.ts'
import { change, none, toned, type Tone } from './parts.ts'
import type { View } from './spec.ts'
import type { Words } from './words.ts'

// Positions in search results, the same way in every display.
export const rankWords = {
  position: ['Position', 'Position'],
  notRanked: ['nicht in den ersten {depth}', 'not in the first {depth}'],
  bandTop3: ['1 bis 3', '1 to 3'],
  bandTop10: ['4 bis 10', '4 to 10'],
  bandTop20: ['11 bis 20', '11 to 20'],
  bandRest: ['21 bis 100', '21 to 100'],
  bandNone: ['Nicht gefunden', 'Not found'],
} as const satisfies Words
type V = View<keyof typeof rankWords>
// A number, '>100' for not among the first 100, null for not measured.
export type Place = number | string | null | undefined

export const band = (place: Place) =>
  typeof place === 'string'
    ? 5
    : typeof place !== 'number'
      ? 0
      : place <= 3
        ? 1
        : place <= 10
          ? 2
          : place <= 20
            ? 3
            : 4
const tones: Tone[] = ['plain', 'good', 'good', 'warn', 'plain', 'plain']
export const bandColors = [
  'var(--viz-rank-1)',
  'var(--viz-rank-2)',
  'var(--viz-rank-3)',
  'var(--viz-rank-4)',
  'var(--viz-rank-5)',
]
export function placeText(view: V, place: Place, previous?: Place): Child {
  if (typeof place === 'string') {
    const depth = place.replace(/\D/g, '')
    return h(
      'span',
      { class: 'none' },
      h('span', { 'aria-hidden': 'true' }, `> ${depth}`),
      h('span', { class: 'sr' }, view.t('notRanked', { depth })),
    )
  }
  if (typeof place !== 'number') return none(view)
  return [
    toned(tones[band(place)] ?? 'plain', view.f.number(place)),
    typeof previous === 'number' && previous !== place
      ? [' ', h('small', null, change(view, place, previous, 'rank'))]
      : null,
  ]
}

// Every count includes the better ones.
type Counts = Record<'top3' | 'top10' | 'top20' | 'top100', number | null> & { measured: number }
const names = ['bandTop3', 'bandTop10', 'bandTop20', 'bandRest', 'bandNone'] as const
export function rankStack(view: V, label: string, counts: Counts) {
  const { top3, top10, top20, top100, measured } = counts
  const ends = [0, top3 ?? 0, top10 ?? 0, top20 ?? 0, top100 ?? 0, measured]
  return stack(
    label,
    names
      .map((name, index) => ({
        name: view.t(name),
        value: (ends[index + 1] ?? 0) - (ends[index] ?? 0),
        color: bandColors[index] ?? '',
      }))
      // Checks that end at position 20 never fill this part.
      .filter(({ value, color }) => value > 0 || color !== bandColors[3]),
    view.f.number,
  )
}
// The same parts below each other, for counts that do not include each other.
export const rankBars = (view: V, label: string, counts: number[]) =>
  bars(
    label,
    counts.map((value, index) => ({
      name: view.t(names[index] ?? 'bandNone'),
      value,
      text: view.f.compact(value),
      color: bandColors[index],
    })),
  )
