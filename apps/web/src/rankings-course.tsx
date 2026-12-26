import { LaneChart, type ChartLane, type LaneBlock } from '@crawlfoundry/ui'
import type { RankingCourse } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import type { Locale, Translate } from './messages.ts'
import { serpLabel } from './rankings-serp-types.ts'

// Everything that was seen around a loss on one time axis (LaneChart). A change between two checks
// is hatched instead of dated, and what nobody looked at stays open.

const dayMs = 86400000
// In a sentence the month is written out, its short form would bring a second full stop.
export const shortDay = (locale: string, month: 'short' | 'long' = 'short') => {
  const format = new Intl.DateTimeFormat(locale, { day: 'numeric', month, timeZone: 'UTC' })
  return (iso: string) => format.format(Date.parse(iso))
}

type Seen<T> = readonly { value: T; from: string; to: string }[]
export function Course({ course }: { course: RankingCourse }) {
  const { t, locale } = usePage()
  const view = reader(course, t, locale)
  const { day, at, end, n, place } = view
  const { fall } = course
  // Every nth day so that six dates fit.
  const step = Math.max(1, Math.ceil((end + 1) / 6))
  const ticks = Array.from({ length: Math.ceil((end + 1) / step) }, (_, i) => i * step)
  const last = course.points.at(-1)
  const band = fall && {
    ...{ from: at(fall.from), to: at(fall.to) },
    text: t('rlFellBetween', { from: day(fall.from), to: day(fall.to) }),
  }
  const title = (value: string | null) => value || t('rlNoTitle')
  const words = (value: number) => t('rlWords', { count: n(value) })
  const listed = (position: number | null) => (position === null ? t('rlNotListed') : n(position))
  const lanes: ChartLane[] = [
    {
      ...{ id: 'position', kind: 'line', name: t('rlLanePosition'), icon: 'trend' },
      label: [
        band?.text,
        fall && `${place(fall.before, fall.depth)} → ${place(fall.after, fall.depth)}`,
        last && `${day(last.day)}: ${place(last.position, last.depth)}`,
      ]
        .filter(Boolean)
        .join('. '),
      points: course.points.map(({ day: iso, position, depth }) => ({
        ...{ at: at(iso), value: position },
        title: `${day(iso)}: ${place(position, depth)}`,
      })),
      now: last && place(last.position, last.depth),
    },
    {
      ...{ id: 'rivals', kind: 'lines', name: t('rlLaneRivals'), icon: 'compare' },
      label:
        course.rivals
          .map(({ host, before, after }) => `${host} ${listed(before)} → ${listed(after)}`)
          .join(', ') || t('rlNoRivals'),
      items: course.rivals.map(({ host, before, after, points }) => ({
        name: host,
        note: t('rlPlaces', { from: listed(before), to: listed(after) }),
        points: points.map(({ day: iso, position }) => ({
          ...{ at: at(iso), value: position },
          title: `${day(iso)}: ${listed(position)}`,
        })),
      })),
      blocks: course.rivals.length ? [] : view.open(0, end),
    },
    {
      ...{ id: 'title', kind: 'blocks', name: t('rlLaneTitle'), icon: 'edit' },
      label: view.said(course.titles, title),
      blocks: view.checked(course.titles, title, () => t('rlChanged')),
    },
    {
      ...{ id: 'words', kind: 'blocks', name: t('rlLaneWords'), icon: 'pages' },
      label: view.said(course.words, words),
      blocks: view.checked(course.words, words, (value) => t('rlWordsNow', { count: n(value) })),
    },
    elementLane(course, view, t),
    searchLane(course, view, t),
  ]
  return (
    <LaneChart
      label={t('rlCourse')}
      days={end + 1}
      ticks={ticks.map((tick) => ({ at: tick, text: day(view.iso(tick)) }))}
      band={band ?? undefined}
      lanes={lanes}
    />
  )
}

function reader(course: RankingCourse, t: Translate, locale: Locale) {
  const first = Date.parse(course.from)
  const at = (iso: string) => Math.round((Date.parse(iso) - first) / dayMs)
  const day = shortDay(locale)
  const open = (from: number, to: number): LaneBlock[] =>
    to < from ? [] : [{ from, to, look: 'open', text: t('rlUnknown') }]
  const seen = <T,>(entry: Seen<T>[number], text: (value: T) => string) =>
    t('rlSeen', { value: text(entry.value), from: day(entry.from), to: day(entry.to) })
  const between = (from: string, to: string): LaneBlock[] =>
    at(to) - at(from) < 2
      ? []
      : [
          {
            ...{ from: at(from) + 1, to: at(to) - 1, look: 'hatched' },
            title: t('rlChangedBetween', { from: day(from), to: day(to) }),
          },
        ]
  const end = at(course.to)
  return {
    ...{ at, day, open, between, end },
    iso: (tick: number) => new Date(first + tick * dayMs).toISOString().slice(0, 10),
    n: (value: number) => value.toLocaleString(locale),
    place: (position: number | null, depth: number) =>
      position === null
        ? t('rlOutside', { depth })
        : t('rlPlace', { position: position.toLocaleString(locale) }),
    said: <T,>(list: Seen<T>, text: (value: T) => string) =>
      list.map((entry) => seen(entry, text)).join('. ') || t('rlUnknown'),
    // Values the checks saw on the page, equal ones in a row as one block.
    checked<T>(list: Seen<T>, text: (value: T) => string, then: (value: T) => string): LaneBlock[] {
      const [head, last] = [list[0], list.at(-1)]
      if (!head || !last) return open(0, end)
      return [
        ...open(0, at(head.from) - 1),
        ...list.flatMap((entry, i): LaneBlock[] => {
          const next = list[i + 1]
          return [
            {
              ...{ from: at(entry.from), to: at(entry.to), look: 'seen' },
              ...{ text: text(entry.value), title: seen(entry, text) },
              then: next && then(next.value),
            },
            ...(next ? between(entry.to, next.from) : []),
          ]
        }),
        ...open(at(last.to) + 1, end),
      ]
    },
  }
}
type Reader = ReturnType<typeof reader>

function elementLane({ elements }: RankingCourse, view: Reader, t: Translate): ChartLane {
  const { at, day, open, between, end } = view
  const lane = { id: 'elements', kind: 'blocks', name: t('rlLaneElements'), icon: 'layers' } as const
  if (!elements) return { ...lane, label: t('rlUnknown'), blocks: open(0, end) }
  const text = (change: (typeof elements.changes)[number]) =>
    t(change.shown ? 'rlSince' : 'rlUntil', {
      element: serpLabel(change.type, t),
      day: day(change.shown ? change.since : change.after),
    })
  // A new element says more than one that left, the overview written by AI more than the others.
  const [first, ...more] = [...elements.changes].sort(
    (a, b) =>
      Number(b.shown) - Number(a.shown) ||
      Number(b.type === 'ai_overview') - Number(a.type === 'ai_overview'),
  )
  const same = elements.always.length
    ? t('rlSameElements', { list: elements.always.map((type) => serpLabel(type, t)).join(', ') })
    : t('rlNoElements')
  const [from, to] = [at(elements.from), at(elements.to)]
  const label = [...elements.changes.map(text), same].join('. ')
  if (!first)
    return {
      ...{ ...lane, label },
      blocks: [
        ...open(0, from - 1),
        { from, to, look: 'seen', text: same, title: same },
        ...open(to + 1, end),
      ],
    }
  return {
    ...{ ...lane, label },
    blocks: [
      ...open(0, from - 1),
      ...between(first.after, first.since),
      first.shown
        ? { from: at(first.since), to, look: 'mark', title: text(first) }
        : { from, to: at(first.after), look: 'faded', title: text(first) },
      ...open(to + 1, end),
    ],
    note: {
      ...{ at: at(first.after) + 1, text: text(first) },
      more: more.length ? t('rlMoreElements', { count: more.length }) : undefined,
      title: [first, ...more].map(text).join('\n'),
    },
  }
}

// Search Console stores sums of two periods, so a bar is the average day of its period.
function searchLane({ search }: RankingCourse, view: Reader, t: Translate): ChartLane {
  const { at, day, open, end, n } = view
  const sums = search.map((period) => ({
    period,
    values: { impressions: n(period.impressions), clicks: n(period.clicks) },
  }))
  const title = ({ period, values }: (typeof sums)[number]) =>
    t('rlSearchPeriod', { ...values, from: day(period.from), to: day(period.to) })
  const [first, last] = [search[0], search.at(-1)]
  return {
    ...{ id: 'search', kind: 'bars', name: t('rlLaneSearch'), icon: 'activity' },
    label: sums.map(title).join('. ') || t('rlUnknown'),
    bars: sums.map((sum) => {
      const [from, to] = [at(sum.period.from), at(sum.period.to)]
      return {
        ...{ from, to, value: sum.period.impressions / (to - from + 1) },
        ...{ text: t('rlShown', sum.values), more: t('rlClicked', sum.values), title: title(sum) },
      }
    }),
    blocks:
      first && last ? [...open(0, at(first.from) - 1), ...open(at(last.to) + 1, end)] : open(0, end),
  }
}
