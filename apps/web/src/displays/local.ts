import { lines, stack } from '../display/charts.ts'
import { h, svg, type Child } from '../display/dom.ts'
import { measurer, measureWords } from '../display/measure.ts'
import {
  button,
  card,
  change,
  choice,
  figures,
  known,
  none,
  notice,
  pathOf,
  plainCard,
  refused,
  section,
  table,
} from '../display/parts.ts'
import { band, placeText, rankStack, rankWords, type Place } from '../display/ranks.ts'
import { display, typed, type Answer, type Paint, type View } from '../display/spec.ts'
import { listing, periodChoice, readAll, walk, type Go } from '../display/walk.ts'
import type { Words } from '../display/words.ts'
import type { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'

const sold = 'vaItem_grid_point'
const words = {
  ...rankWords,
  ...measureWords,
  title: ['Lokale Rankings', 'Local rankings'],
  organic: ['Google-Suche', 'Google Search'],
  maps: ['Google Maps', 'Google Maps'],
  place: ['Ort', 'Place'],
  keyword: ['Keyword', 'Keyword'],
  keywords: [
    '{count, plural, one {# Keyword} other {# Keywords}}',
    '{count, plural, one {# keyword} other {# keywords}}',
  ],
  measuredOn: ['gemessen am {date}', 'measured on {date}'],
  desktop: ['Desktop', 'Desktop'],
  mobile: ['Mobil', 'Mobile'],
  top3: ['Top 3', 'Top 3'],
  top10: ['Top 10', 'Top 10'],
  found: ['Gefunden', 'Found'],
  average: ['Mittlere Position', 'Average position'],
  ofPoints: ['{hits, number} von {count, number} Punkten', '{hits, number} of {count, number} points'],
  showPoints: ['Alle Punkte zeigen', 'Show all points'],
  showOthers: ['Wer vorne steht', 'Who leads here'],
  others: ['Wer im Raster vorne steht', 'Who leads in the grid'],
  website: ['Name', 'Name'],
  own: ['Eigener Eintrag', 'Own entry'],
  openMap: ['Karte für {name} zeigen', 'Show the map for {name}'],
  mapOf: ['Karte: {name}', 'Map: {name}'],
  mode: ['Was die Karte zeigt', 'What the map shows'],
  now: ['Position', 'Position'],
  moved: ['Änderung', 'Change'],
  point: ['Punkt {point}', 'Point {point}'],
  notMeasured: ['nicht gemessen', 'not measured'],
  partly: [
    '{shown, number} von {count, number} Punkten geladen',
    '{shown, number} of {count, number} points loaded',
  ],
  loadAll: ['Alle Punkte laden', 'Load all points'],
  results: ['Wer hier vorne steht', 'Who leads at this point'],
  showResults: ['Ergebnisse an diesem Punkt', 'Results at this point'],
  noResults: [
    'Für diesen Punkt sind keine Ergebnisse gespeichert.',
    'No results are stored for this point.',
  ],
  rating: ['{value} Sterne, {count, number} Bewertungen', '{value} stars, {count, number} reviews'],
  improved: ['Besser', 'Better'],
  same: ['Gleich', 'Same'],
  declined: ['Schlechter', 'Worse'],
  outside: ['Beide Male nicht gefunden', 'Found neither time'],
  gap: ['Nicht vergleichbar', 'Not comparable'],
  noBase: [
    'Es gibt noch keine ältere Messung zum Vergleichen.',
    'There is no older measurement to compare with yet.',
  ],
  comparedWith: ['Vergleich mit dem {date}', 'Compared with {date}'],
  largest: ['Größte Veränderungen', 'Largest changes'],
  course: ['Verlauf', 'Course'],
  series: ['Messreihe', 'Series'],
  nothing: ['Hier ist noch nichts gemessen.', 'Nothing is measured here yet.'],
  centre: ['Mitte', 'Centre'],
  N: ['Norden', 'North'],
  NE: ['Nordosten', 'North-east'],
  E: ['Osten', 'East'],
  SE: ['Südosten', 'South-east'],
  S: ['Süden', 'South'],
  SW: ['Südwesten', 'South-west'],
  W: ['Westen', 'West'],
  NW: ['Nordwesten', 'North-west'],
  north: ['Norden ist oben', 'North is up'],
  radius: ['Radius {value}', 'Radius {value}'],
  worse: ['Ab 11', 'From 11'],
  spread: ['Verteilung der Punkte', 'Distribution of the points'],
  noGrid: [
    'Zu dieser Messung gibt es kein gespeichertes Raster mehr. Nenne im Gespräch Ort und Keywords, dann bekommst du einen Preis.',
    'There is no saved grid for this measurement any more. Name the place and the keywords in the chat to get a price.',
  ],
} as const satisfies Words
type V = View<keyof typeof words | typeof sold>

// The parts of the answers this display reads (contracts agent/local).
type Share = { hits: number; eligible: number }
type Numbers = {
  planned: number
  measured: number
  found: number
  top3: Share
  top10: Share
  averagePosition: number | null
}
type Head = {
  surface: 'organic' | 'maps'
  location: string
  business: { id: string; name: string } | null
}
type Measured = Head & { id: string; phrase: string; device: 'desktop' | 'mobile'; measuredAt: string }
type Grid = Head & { id: string; radiusM: number; devices: Measured['device'][] }
type Pair = { current: number; previous: number; eligible: number }
type Places = {
  items: (Head & {
    keywords: number
    figures: Numbers
    change: { top3: Pair; top10: Pair; found: Pair } | null
  })[]
}
type Direction = 'centre' | 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'
type Subject = { key: string; name: string; own: boolean }
type One = Measured & {
  subject: Subject
  radiusM: number
  figures: Numbers
  directions: { direction: Direction; measured: number; averagePosition: number | null }[]
}
type Result = {
  position: number
  name: string | null
  url: string | null
  rating: number | null
  reviews: number | null
}
type Point = {
  point: number
  direction: Direction
  metres: number
  lat: number
  lon: number
  position: Place
  url: string | null
  results: Result[]
}
type Points = { subject: Subject; items: Point[] }
type Moved = {
  point: number
  direction: Direction
  metres: number
  position: Place
  previousPosition: Place
  change: number | null
  status: 'improved' | 'declined' | 'same' | 'outside' | 'gap'
}
type Compared = {
  base: { measuredAt: string } | null
  measuredAt: string
  subject: Subject
  top3: Pair
  top10: Pair
  averagePosition: { current: number | null; previous: number | null }
  items: Moved[]
}
type Rivals = {
  items: (Subject & Pick<Numbers, 'measured' | 'found' | 'top3' | 'averagePosition'>)[]
}
type Course = {
  items: (Head & {
    phrase: string
    device: Measured['device']
    points: { from: string; measurementId: string; measured: number; top3: number; top10: number }[]
  })[]
}

const share = (view: V, { hits, eligible }: Share) =>
  eligible ? view.f.percent(Math.round((hits / eligible) * 100)) : none(view)
const numbers = (view: V, { measured, found, top3, top10, averagePosition }: Numbers) => {
  const { t, f } = view
  const part = (label: 'top3' | 'top10', value: Share) => ({
    label: t(label),
    value: share(view, value),
    more: t('ofPoints', { hits: value.hits, count: value.eligible }),
  })
  return figures([
    part('top3', top3),
    part('top10', top10),
    {
      label: t('found'),
      value: share(view, { hits: found, eligible: measured }),
      more: t('ofPoints', { hits: found, count: measured }),
    },
    { label: t('average'), value: known(view, averagePosition, f.number) },
  ])
}
// Points whose results do not reach deep enough count as not measured.
function spread({ t, f }: V, { planned, found, top3, top10 }: Numbers) {
  const { eligible } = top10
  return stack(
    t('spread'),
    [
      { name: t('bandTop3'), value: top3.hits, color: 'var(--viz-rank-1)' },
      { name: t('bandTop10'), value: top10.hits - top3.hits, color: 'var(--viz-rank-2)' },
      { name: t('worse'), value: Math.max(0, found - top10.hits), color: 'var(--viz-rank-3)' },
      { name: t('bandNone'), value: Math.max(0, eligible - found), color: 'var(--viz-rank-5)' },
      { name: t('notMeasured'), value: Math.max(0, planned - eligible), color: 'var(--line)' },
    ],
    f.number,
  )
}
const headOf = ({ t }: V, { surface, business, location }: Head) => [
  t(surface),
  business?.name,
  location,
]
const about = (view: V, one: Measured) => [
  ...headOf(view, one),
  view.t(one.device),
  view.t('measuredOn', { date: view.f.day(one.measuredAt) }),
]

// Measures one keyword again at every point of the saved grid it came from. A purchase without
// a grid would save the same place a second time.
const measuring = (view: V, go: Go, idOf: () => unknown) => {
  const { t, call, can } = view
  const tool = 'local_get'
  let place = {}
  return measurer(view, {
    offered: can(tool) && can('local_preview') && idOf() !== undefined,
    named: () => t(sold),
    async price() {
      const found = await call<One>(tool, { view: 'measurement', measurementId: idOf() })
      if (found.refusal) return found
      const { surface, location, business, phrase, device, radiusM } = found.answer.data
      place = { surface, location, search: phrase, device, ...(business && { businessId: business.id }) }
      const grids = await readAll<{ items: Grid[] }>(view, tool, { view: 'grids', surface })
      if (grids.refusal) return grids
      for (const grid of grids.answer.data.items) {
        if (
          grid.location !== location ||
          grid.business?.id !== business?.id ||
          grid.radiusM !== radiusM ||
          !grid.devices.includes(device)
        )
          continue
        const { answer } = await call<{ phrases: string[] }>(tool, { view: 'grid', gridId: grid.id })
        if (answer?.data.phrases.includes(phrase))
          return call<PurchasePreview>('local_preview', {
            ...{ action: 'grid', gridId: grid.id, keywords: [phrase], devices: [device] },
          })
      }
      return t('noGrid')
    },
    // A new measurement has its own ID. The list starts with it.
    show: () => go(tool, { view: 'measurements', ...place }, 'swap'),
  })
}

// ------------------------------------------------------------ the map

type Spot = { key: number; x: number; y: number; text: Child; tint: number; label: string }
// The scale of the map in metres for one step of x and y, or just the radius of a sketch.
type Extent = { metres: number } | { radius: number }
// Points around a centre with north at the top. There is no map below it, because a display
// loads nothing from other servers.
function map({ t, f }: V, label: string, spots: Spot[], extent: Extent, choose?: (key: number) => void) {
  const reach = Math.max(...spots.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]), 1e-9)
  // Points next to each other never touch.
  const near = spots.reduce((least, a, index) => {
    for (const b of spots.slice(index + 1)) least = Math.min(least, Math.hypot(a.x - b.x, a.y - b.y))
    return least
  }, reach)
  const room = 43
  const size = Math.min(13, (near / reach) * room * 0.9)
  let chosen = spots[0]?.key
  const marks = spots.map(({ key, x, y, text, tint, label }) => {
    const style = {
      left: `${50 + (x / reach) * room}%`,
      top: `${50 - (y / reach) * room}%`,
      '--size': `${size}cqw`,
    }
    const kind = { class: `spot tint-${tint}`, style, 'aria-label': label }
    if (!choose) return { key, mark: h('span', { ...kind, role: 'img' }, text) }
    const mark = h(
      'button',
      {
        ...kind,
        type: 'button',
        'data-key': `spot-${key}`,
        'aria-pressed': String(key === chosen),
        tabindex: key === chosen ? '0' : '-1',
        on: {
          click: () => {
            pick(key)
          },
          keydown: (event) => {
            const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
            const next = step && marks[marks.findIndex((entry) => entry.key === key) + step]
            if (!next) return
            event.preventDefault()
            pick(next.key)
            next.mark.focus()
          },
        },
      },
      text,
    )
    return { key, mark }
  })
  function pick(key: number) {
    chosen = key
    for (const entry of marks) {
      entry.mark.setAttribute('aria-pressed', String(entry.key === key))
      entry.mark.setAttribute('tabindex', entry.key === key ? '0' : '-1')
    }
    choose?.(key)
  }
  // How many percent of the width one metre takes, and the longest round distance that fits.
  const part = 'metres' in extent ? room / reach / extent.metres : 0
  const bar = part && lengths.findLast((length) => length * part <= 30)
  return h(
    'figure',
    { class: 'chart' },
    h(
      'div',
      { class: 'map', role: 'group', 'aria-label': label },
      svg(
        'svg',
        { viewBox: '0 0 100 100', 'aria-hidden': 'true' },
        [0.5, 1].map((ring) => svg('circle', { cx: '50', cy: '50', r: String(ring * room) })),
      ),
      marks.map(({ mark }) => mark),
    ),
    h(
      'figcaption',
      { class: 'sub' },
      bar
        ? h('span', { class: 'bar', style: { width: `${bar * part}%` } }, f.distance(bar))
        : 'radius' in extent && h('span', null, t('radius', { value: f.distance(extent.radius) })),
      h('span', null, t('north')),
    ),
  )
}
const spotName = (
  { t, f }: V,
  { point, direction, metres }: Pick<Point, 'point' | 'direction' | 'metres'>,
) => [t('point', { point }), t(direction), metres > 0 && f.distance(metres)].filter(Boolean).join(', ')
const placeName = ({ t, f }: V, place: Place) =>
  place === null || place === undefined
    ? t('notMeasured')
    : `${t('position')} ${typeof place === 'number' ? f.number(place) : place}`
const lengths = [50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000]
const metresPerDegree = 111_320
// Degrees of longitude get narrower towards the poles.
function flat(points: Point[]) {
  const centre = points.reduce((best, point) => (point.metres < best.metres ? point : best))
  const narrow = Math.cos((centre.lat * Math.PI) / 180)
  return points.map((point) => ({
    ...point,
    x: (point.lon - centre.lon) * narrow,
    y: point.lat - centre.lat,
  }))
}
const statusTint = { improved: 1, same: 0, declined: 5, outside: 0, gap: 0 } as const
const signed = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '') + String(Math.abs(value))

function counted(view: V, items: { position: Place }[]) {
  const measured = items.filter(({ position }) => position !== null)
  const upTo = (most: number) =>
    measured.filter(({ position }) => typeof position === 'number' && position <= most).length
  return rankStack(view, view.t('now'), {
    measured: measured.length,
    top3: upTo(3),
    top10: upTo(10),
    top20: upTo(20),
    top100: upTo(100),
  })
}
const movedStack = ({ t, f }: V, items: Moved[]) =>
  stack(
    t('moved'),
    (
      [
        ['improved', 'var(--viz-rank-1)'],
        ['same', 'var(--viz-neutral)'],
        ['declined', 'var(--viz-rank-5)'],
        ['outside', 'var(--line)'],
        ['gap', 'var(--line)'],
      ] as const
    )
      .map(([status, color]) => ({
        name: t(status),
        value: items.filter((item) => item.status === status).length,
        color,
      }))
      .filter(({ value }) => value > 0),
    f.number,
  )

function points(view: V, answer: Answer<Points>, go: Go): Paint {
  const { t, f, can, draw, tool, input } = view
  const { subject, items } = answer.data
  const total = answer.page?.total ?? items.length
  const spots = items.length ? flat(items) : []
  const { measurementId } = input
  const question = { measurementId, ...(input.subject !== undefined && { subject: input.subject }) }
  let mode: 'now' | 'moved' = 'now'
  let failure: Child
  let compared: Compared | undefined
  let busy = false
  const results = new Map(items.map(({ point, results: list }) => [point, list]))
  const asked = new Set(items.filter(({ results: list }) => list.length).map(({ point }) => point))
  const detail = h('div', { class: 'detail' })
  let shown = items[0]
  let plot: Child
  const frame = measuring(view, go, () => measurementId)

  async function openResults({ direction }: Point) {
    const reply = await readAll<Points>(view, tool, { ...question, view: 'points', direction, top: 5 })
    if (reply.refusal) failure = refused(view, reply.refusal)
    else {
      failure = undefined
      for (const { point, results: list } of reply.answer.data.items) {
        results.set(point, list)
        asked.add(point)
      }
    }
    describe()
    if (failure) draw()
  }
  function describe() {
    if (!shown) return
    const point = shown
    const list = results.get(point.point) ?? []
    const move = compared?.items.find((item) => item.point === point.point)
    const before = mode === 'moved' ? move?.previousPosition : undefined
    detail.replaceChildren(
      h('h2', null, spotName(view, point)),
      figures([
        { label: t('position'), value: placeText(view, point.position, before) },
        ...(mode === 'moved' && move ? [{ label: t('moved'), value: t(move.status) }] : []),
      ]),
      ...(point.url ? [h('p', { class: 'sub' }, pathOf(point.url))] : []),
      ...(list.length
        ? [
            h('h2', null, t('results')),
            h(
              'ol',
              { class: 'results' },
              list.map(({ position, name, url, rating, reviews }) =>
                h(
                  'li',
                  null,
                  h('span', { class: 'faint' }, `${position}.`),
                  h(
                    'div',
                    null,
                    h('b', null, name ?? url),
                    rating !== null &&
                      h(
                        'span',
                        { class: 'sub' },
                        t('rating', { value: f.number(rating), count: reviews ?? 0 }),
                      ),
                  ),
                ),
              ),
            ),
          ]
        : asked.has(point.point)
          ? [h('p', { class: 'sub' }, t('noResults'))]
          : can(tool)
            ? [button(t('showResults'), () => openResults(point), { key: 'results' })]
            : []),
    )
  }
  function arrange() {
    const moves = new Map(compared?.items.map((item) => [item.point, item]))
    plot = map(
      view,
      t('mapOf', { name: subject.name }),
      spots.map((spot) => {
        const { point, x, y, position } = spot
        const move = mode === 'moved' ? moves.get(point) : undefined
        const text =
          mode === 'moved'
            ? move && move.change !== null
              ? signed(move.change)
              : move?.status === 'improved'
                ? '▲'
                : move?.status === 'declined'
                  ? '▼'
                  : '–'
            : (position ?? '–')
        return {
          ...{ key: point, x, y, text },
          tint: mode === 'moved' ? statusTint[move?.status ?? 'gap'] : band(position),
          label: `${spotName(view, spot)}, ${mode === 'moved' && move ? t(move.status) : placeName(view, position)}`,
        }
      }),
      { metres: metresPerDegree },
      (key) => {
        shown = items.find(({ point }) => point === key)
        describe()
      },
    )
    shown = items[0]
    describe()
  }
  async function show(next: 'now' | 'moved') {
    if (busy || next === mode) return
    if (next === 'moved' && !compared) {
      busy = true
      const reply = await readAll<Compared>(view, tool, { ...question, view: 'compare' })
      busy = false
      failure = reply.refusal && refused(view, reply.refusal)
      compared = reply.answer?.data
      if (!compared?.base) {
        failure ??= notice(t('noBase'))
        draw()
        return
      }
    }
    mode = next
    arrange()
    draw()
  }
  arrange()
  return () =>
    frame(
      {
        title: t('mapOf', { name: subject.name }),
        about: [
          answer.site?.domain,
          total > items.length && t('partly', { shown: items.length, count: total }),
          mode === 'moved' &&
            compared?.base &&
            t('comparedWith', { date: f.day(compared.base.measuredAt) }),
        ],
        answer,
        actions: [
          total > items.length &&
            can(tool) &&
            button(t('loadAll'), () => go(tool, { ...question, view: 'points' }, 'all'), {
              kind: 'primary',
            }),
          can(tool) &&
            button(t('showOthers'), () =>
              go(tool, { view: 'competitors', measurementId: input.measurementId }),
            ),
        ],
      },
      can(tool) &&
        items.length > 0 &&
        choice(
          t('mode'),
          (['now', 'moved'] as const).map((value) => ({ value, text: t(value) })),
          mode,
          show,
        ),
      failure,
      items.length
        ? h(
            'div',
            { class: 'split' },
            h('div', null, plot),
            h(
              'div',
              null,
              mode === 'moved' && compared ? movedStack(view, compared.items) : counted(view, items),
              detail,
            ),
          )
        : notice(t('nothing')),
    )
}

// ------------------------------------------------------------ the other views

const compass: Record<Direction, [x: number, y: number]> = {
  centre: [0, 0],
  N: [0, 1],
  NE: [0.72, 0.72],
  E: [1, 0],
  SE: [0.72, -0.72],
  S: [0, -1],
  SW: [-0.72, -0.72],
  W: [-1, 0],
  NW: [-0.72, 0.72],
}
function measurement(view: V, answer: Answer<One>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { data } = answer
  const question = {
    measurementId: data.id,
    ...(input.subject !== undefined && { subject: input.subject }),
  }
  const frame = measuring(view, go, () => data.id)
  return () =>
    frame(
      {
        title: data.phrase,
        about: [...about(view, data), !data.subject.own && data.subject.name],
        answer,
        actions: [
          can(tool) &&
            button(t('showPoints'), () => go(tool, { ...question, view: 'points' }, 'all'), {
              kind: 'primary',
            }),
          can(tool) &&
            button(t('showOthers'), () => go(tool, { view: 'competitors', measurementId: data.id })),
        ],
      },
      null,
      h(
        'div',
        { class: 'split sketch' },
        h(
          'div',
          null,
          map(
            view,
            t('average'),
            data.directions.map(({ direction, measured, averagePosition }, key) => {
              const [x, y] = compass[direction]
              const place = averagePosition ?? (measured ? '>100' : null)
              return {
                ...{ key, x, y },
                text: averagePosition === null ? '–' : f.number(Math.round(averagePosition)),
                tint: averagePosition === null ? (measured ? 5 : 0) : band(averagePosition),
                label: `${t(direction)}, ${typeof place === 'number' ? placeName(view, place) : t(measured ? 'bandNone' : 'notMeasured')}`,
              }
            }),
            { radius: data.radiusM },
          ),
        ),
        h(
          'div',
          { class: 'pairs' },
          numbers(view, data.figures),
          section(t('spread'), spread(view, data.figures)),
        ),
      ),
    )
}
function places(view: V, answer: Answer<Places>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { items } = answer.data
  type Item = Places['items'][number]
  const period = Object.fromEntries(
    Object.entries(input).filter(([name]) => ['period', 'from', 'to', 'device'].includes(name)),
  )
  const name = ({ location, business }: Item) => (business ? `${business.name}, ${location}` : location)
  return () =>
    card(
      view,
      { title: t('title'), about: [answer.site?.domain], answer },
      periodChoice(view, go),
      items.length
        ? table<Item>(
            [
              {
                key: 'place',
                title: t('place'),
                cell: (item) => [
                  can(tool)
                    ? button(
                        h('b', null, name(item)),
                        () =>
                          go(tool, {
                            ...period,
                            view: 'measurements',
                            surface: item.surface,
                            location: item.location,
                            ...(item.business && { businessId: item.business.id }),
                          }),
                        { kind: 'link', key: `place-${name(item)}-${item.surface}` },
                      )
                    : h('b', null, name(item)),
                  h(
                    'span',
                    { class: 'sub' },
                    `${t(item.surface)} · ${t('keywords', { count: item.keywords })}`,
                  ),
                ],
              },
              ...(['top3', 'top10'] as const).map((key) => ({
                key,
                title: t(key),
                number: true as const,
                ...(key === 'top10' && { from: 'medium' as const }),
                cell: ({ figures, change: moved }: Item) => [
                  share(view, figures[key]),
                  moved?.[key].eligible
                    ? [
                        ' ',
                        h('small', null, change(view, moved[key].current, moved[key].previous, 'more')),
                      ]
                    : null,
                ],
              })),
              {
                key: 'average',
                title: t('average'),
                number: true,
                from: 'medium',
                cell: ({ figures }) => known(view, figures.averagePosition, f.number),
              },
            ],
            items,
            { label: t('title'), id: (item) => name(item) + item.surface },
          )
        : notice(t('nothing')),
    )
}
function measurements(
  view: V,
  first: Answer<{ items: (Measured & { figures: Numbers })[] }>,
  go: Go,
): Paint {
  const { t, f, can, tool } = view
  const list = listing(view, first)
  type Item = Measured & { figures: Numbers }
  return () => {
    const { answer, rows, failure, more } = list
    return card(
      view,
      { title: t('title'), about: [answer.site?.domain], answer, actions: [more()] },
      failure,
      rows.length
        ? table<Item>(
            [
              {
                key: 'phrase',
                title: t('keyword'),
                cell: (item) => [
                  can(tool)
                    ? button(
                        h('b', null, item.phrase),
                        () => go(tool, { view: 'points', measurementId: item.id }, 'all'),
                        {
                          kind: 'link',
                          key: 'open-' + item.id,
                          label: t('openMap', { name: item.phrase }),
                        },
                      )
                    : h('b', null, item.phrase),
                  h(
                    'span',
                    { class: 'sub' },
                    [...headOf(view, item), t(item.device), f.day(item.measuredAt)]
                      .filter(Boolean)
                      .join(' · '),
                  ),
                ],
              },
              {
                key: 'top3',
                title: t('top3'),
                number: true,
                cell: ({ figures }) => share(view, figures.top3),
              },
              {
                key: 'average',
                title: t('average'),
                number: true,
                from: 'medium',
                cell: ({ figures }) => known(view, figures.averagePosition, f.number),
              },
            ],
            rows,
            { label: t('title'), id: ({ id }) => id },
          )
        : notice(t('nothing')),
    )
  }
}
function rivals(view: V, answer: Answer<Rivals>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { items } = answer.data
  const frame = measuring(view, go, () => input.measurementId)
  return () =>
    frame(
      { title: t('others'), about: [answer.site?.domain], answer },
      null,
      items.length
        ? table<Rivals['items'][number]>(
            [
              {
                key: 'name',
                title: t('website'),
                cell: ({ key, name, own }) => [
                  can(tool)
                    ? button(
                        h('b', null, name),
                        () =>
                          go(
                            tool,
                            {
                              view: 'points',
                              measurementId: input.measurementId,
                              ...(!own && { subject: key }),
                            },
                            'all',
                          ),
                        { kind: 'link', key: 'subject-' + key, label: t('openMap', { name }) },
                      )
                    : h('b', null, name),
                  own && h('span', { class: 'sub' }, t('own')),
                ],
              },
              { key: 'top3', title: t('top3'), number: true, cell: ({ top3 }) => share(view, top3) },
              {
                key: 'found',
                title: t('found'),
                number: true,
                from: 'medium',
                cell: ({ found, measured }) => t('ofPoints', { hits: found, count: measured }),
              },
              {
                key: 'average',
                title: t('average'),
                number: true,
                cell: ({ averagePosition }) => known(view, averagePosition, f.number),
              },
            ],
            items,
            { label: t('others'), id: ({ key }) => key },
          )
        : notice(t('nothing')),
    )
}
function comparison(view: V, answer: Answer<Compared>, go: Go): Paint {
  const { t, f, can, tool, input } = view
  const { base, subject, top3, top10, averagePosition, items } = answer.data
  const moved = items.filter(({ status }) => status === 'improved' || status === 'declined')
  const pair = (label: 'top3' | 'top10', { current, previous, eligible }: Pair) => ({
    label: t(label),
    value: eligible ? f.number(current) : none(view),
    more: eligible > 0 && change(view, current, previous, 'more'),
  })
  const { current, previous } = averagePosition
  const frame = measuring(view, go, () => input.measurementId)
  return () =>
    frame(
      {
        title: t('moved'),
        about: [subject.name, base && t('comparedWith', { date: f.day(base.measuredAt) })],
        answer,
        actions: [
          can(tool) &&
            button(
              t('showPoints'),
              () =>
                go(
                  tool,
                  {
                    view: 'points',
                    measurementId: input.measurementId,
                    ...(input.subject !== undefined && { subject: input.subject }),
                  },
                  'all',
                ),
              { kind: 'primary' },
            ),
        ],
      },
      null,
      base
        ? [
            figures([
              pair('top3', top3),
              pair('top10', top10),
              {
                label: t('average'),
                value: known(view, current, f.number),
                more: current !== null && previous !== null && change(view, current, previous, 'rank'),
              },
            ]),
            moved.length > 0 &&
              table<Moved>(
                [
                  { key: 'point', title: t('largest'), cell: (item) => spotName(view, item) },
                  {
                    key: 'position',
                    title: t('position'),
                    number: true,
                    cell: ({ position, previousPosition }) =>
                      placeText(view, position, previousPosition),
                  },
                ],
                moved.slice(0, 8),
                { label: t('largest'), id: ({ point }) => String(point) },
              ),
          ]
        : notice(t('noBase')),
    )
}
function course(view: V, answer: Answer<Course>, go: Go): Paint {
  const { t, f, draw } = view
  const { items } = answer.data
  let at = 0
  const frame = measuring(view, go, () => items[at]?.points.at(-1)?.measurementId)
  return () => {
    const item = items[at]
    const part = (key: 'top3' | 'top10') =>
      item?.points.map(({ measured, [key]: hits }) =>
        measured ? Math.round((hits / measured) * 100) : null,
      ) ?? []
    return frame(
      {
        title: item ? item.phrase : t('course'),
        about: item ? [...headOf(view, item), t(item.device)] : [answer.site?.domain],
        answer,
      },
      periodChoice(view, go),
      items.length > 1 &&
        choice(
          t('series'),
          items.slice(0, 6).map(({ phrase, location }, index) => ({
            value: String(index),
            text:
              items.filter((other) => other.phrase === phrase).length > 1
                ? `${phrase}, ${location}`
                : phrase,
          })),
          String(at),
          (value) => {
            at = Number(value)
            draw()
          },
        ),
      item?.points.length
        ? lines(view, {
            label: t('course'),
            points: item.points.map(({ from }) => f.date(from)),
            series: [
              { name: t('top3'), color: 'var(--viz-rank-1)', values: part('top3') },
              { name: t('top10'), color: 'var(--viz-self)', values: part('top10') },
            ],
            format: f.percent,
            from: 0,
          })
        : notice(t('nothing')),
    )
  }
}

// Where in a town a website or a business is found, point by point.
export default display({
  shows: ['local_get'],
  calls: ['local_get', 'local_preview', 'purchases_confirm'],
  catalog: [sold],
  words,
  show: (first, view) =>
    walk(first, view, (answer, view, go) => {
      const { data } = answer
      if ('directions' in data) return measurement(view, typed(answer), go)
      if ('averagePosition' in data) return comparison(view, typed(answer), go)
      switch (view.input.view) {
        case 'points':
          return points(view, typed(answer), go)
        case 'competitors':
          return rivals(view, typed(answer), go)
        case 'timeline':
          return course(view, typed(answer), go)
        case 'measurements':
          return measurements(view, typed(answer), go)
        case 'grids':
        case 'grid':
        case 'runs':
          return () => plainCard(view, answer)
        default:
          return places(view, typed(answer), go)
      }
    }),
})
