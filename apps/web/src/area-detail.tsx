import { useState, type ReactNode } from 'react'
import { Button, Loading } from '@crawlfoundry/ui'
import { buildAreaPoints, coordinateKey, type LocalSurface } from '@crawlfoundry/contracts/documents'
import {
  noReading,
  slots,
  useLocalDocument,
  useSeries,
  windowsPerPage,
  type DetailProps,
  type Entry,
} from './area-detail-data.ts'
import { Figures, Next } from './area-detail-figures.tsx'
import { KeywordPicker, Measure, PlacePicker } from './area-detail-head.tsx'
import { Legend, MapTop, pinOf, pointName, type Versus } from './area-detail-map.tsx'
import { HitPanel, SidePanel, firstAt, type Band, type SidePoint } from './area-detail-side.tsx'
import { Strip } from './area-detail-strip.tsx'
import { GridMap } from './area-grid-map.tsx'
import { DeviceSwitch } from './area-keywords.tsx'
import { brokenRun, RunFailure } from './area-measure.tsx'
import { Toast } from './area-places.tsx'
import {
  alignSpots,
  comparePoints,
  countPoints,
  gridPoint,
  liveReadings,
  rivalSpots,
  spotsOf,
  squareGrid,
  wholeList,
  type LocalBody,
  type Spot,
} from './area-view.ts'
import { usePage } from './context.ts'
import type { Locale, Translate } from './messages.ts'

// The points on screen. The newest measurement gives way to the running one, an older one stays.
function useSpots({ doc, place, phrase, rows, run }: DetailProps) {
  const row = rows.find((entry) => entry.phrase === phrase)
  const newest = !doc || !row?.id || row.id === doc.id
  const readings = newest ? liveReadings(run, phrase, place.device) : null
  const config = place.schedule?.config
  // Without any measurement the planned points stand there and wait for the first one.
  const live = !!config && (!!readings || !doc)
  const spots: Spot[] = live
    ? buildAreaPoints(config.center, config.radiusM, config.grid).map((at, i) => ({
        ...at,
        ...(readings?.[i] ?? { checked: null, rank: null, waiting: true }),
      }))
    : doc
      ? spotsOf(doc.body)
      : []
  return {
    row,
    live,
    running: !!readings,
    spots,
    area: live ? config : doc?.body,
    square: squareGrid(config?.grid, spots.length),
  }
}
// The measurements around this one, and the one it is compared with.
function useBefore({ surface, doc }: DetailProps, live: boolean) {
  const [strip, turn] = useState(0)
  const [baseId, setBase] = useState<string>()
  const page = useSeries(surface, doc?.id, Math.floor(strip / windowsPerPage) + 1)
  const first = useSeries(surface, doc?.id, 1)
  const entries = page.data?.entries ?? []
  const shown = doc?.body.observedAt ?? 0
  const older = (list: readonly Entry[]) =>
    list.filter((entry) => (live ? entry.at <= shown : entry.at < shown))
  const near = older(entries)
  const bases = near.length ? near : older(first.data?.entries ?? [])
  const from = (strip % windowsPerPage) * slots
  return {
    ...{ bases, setBase, base: bases.find((entry) => entry.id === baseId) ?? bases[0] },
    strip: {
      ...{ at: strip, turn, total: page.data?.total ?? 0 },
      entries: entries.slice(from, from + slots),
    },
  }
}

// Every point with its name, its change and who is first, and what counts within the chosen band.
function measured(
  { surface, doc }: Pick<DetailProps, 'surface' | 'doc'>,
  {
    area,
    spots,
    base,
    band,
    live,
    square,
  }: {
    area: Pick<LocalBody, 'center' | 'radiusM' | 'depth'>
    spots: readonly Spot[]
    base: Entry | undefined
    band: Band
    live: boolean
    square: boolean
  },
  t: Translate,
  locale: Locale,
) {
  const whole = wholeList(surface, area.depth)
  const before = base && alignSpots(spots, base.spots)
  const moves = before && comparePoints(spots, before, whole).moves
  const points = spots.map((spot, i): SidePoint => {
    const located = { ...gridPoint(area.center, spot, i), ...spot }
    return {
      ...located,
      name: pointName(located, square, t, locale),
      side: pointName(located, false, t, locale),
      move: moves?.[i],
      first: doc && !live ? firstAt(doc.body, i) : null,
    }
  })
  const shown = points.filter((point) => inBand(point, band, area.radiusM))
  const earlier = before && shown.map(({ index }) => before[index] ?? noReading)
  const against = earlier && base && { ...comparePoints(shown, earlier, whole), at: base.at }
  return { points, shown, before, against }
}
const inBand = ({ metres }: { metres: number }, band: Band, radiusM: number) =>
  band === 'all' || metres <= radiusM / 2 === (band === 'inner')

// What went wrong with the last run of this keyword: nothing to show at all, or only older points.
function failuresOf({ ended, doc, phrase }: DetailProps, running: boolean, newest: boolean) {
  // A run of other keywords says nothing about this one.
  const own = ended?.keywords?.includes(phrase) === false ? undefined : ended
  return {
    broken: doc || running ? undefined : brokenRun(own, null),
    missed: newest && doc ? brokenRun(own, doc.body.observedAt) : undefined,
  }
}

// The switches and the colours on the map, or why there are no points.
function OnMap({
  surface,
  depth,
  broken,
  live,
  points,
  other,
  changes,
  top,
}: {
  surface: LocalSurface
  depth: number
  broken: ReturnType<typeof failuresOf>['broken']
  live: boolean
  points: readonly SidePoint[]
  other: { name: string; versus: Versus } | undefined
  changes: boolean
  top: ReactNode
}) {
  if (broken)
    return (
      <div className="lr-map-say lr-on-map">
        <RunFailure run={broken} />
      </div>
    )
  return (
    <>
      {!live && top}
      <Legend
        {...{ surface, depth }}
        gaps={points.some((entry) => entry.checked === null && !entry.waiting)}
        look={other?.versus === 'who' ? other.name : undefined}
        changes={changes && !live && !other}
      />
    </>
  )
}

export function LocalDetail(props: DetailProps) {
  const { surface, doc, busy, phrase, place, plan } = props
  const { t, locale, site } = usePage()
  const { row, live, running, spots, area, square } = useSpots(props)
  const { bases, base, setBase, strip } = useBefore(props, live)
  const [band, setBand] = useState<Band>('all')
  const [rival, setRival] = useState<{ key: string; name: string }>()
  const [versus, setVersus] = useState<Versus>('who')
  const [changes, showChanges] = useState(false)
  // By its place, because another measurement can list the same points in another order.
  const [spot, keep] = useState<string>()
  const [said, say] = useState<ReactNode>()
  // Only a chosen point asks for the results of the earlier measurement.
  const prior = useLocalDocument(surface, base?.id, spot !== undefined && !live)

  if (!area) return <Loading label={t('loading')} />
  const settled = live ? undefined : doc
  const { points, shown, before, against } = measured(
    props,
    { area, spots, base, band, live, square },
    t,
    locale,
  )
  const counts = countPoints(shown, surface)
  const theirs = rival && settled && rivalSpots(settled.body, rival.key)
  const other = theirs && { name: rival.name, spots: theirs, versus }
  const choose = (index?: number) => {
    const next = index === undefined ? undefined : points[index]
    keep(next && coordinateKey(next))
  }
  const chosen = settled && spot ? points.find((entry) => coordinateKey(entry) === spot) : undefined
  const newest = !!settled && row?.id === settled.id
  const { broken, missed } = failuresOf(props, running, newest)
  const look = {
    own: site.domain,
    rival: other,
    base: changes && base && before ? { at: base.at, spots: before } : undefined,
  }
  const pins = points.map((entry) =>
    pinOf(entry, { ...look, quiet: !inBand(entry, band, area.radiusM) }, t, locale),
  )

  return (
    <section className="panel lr-card lr-detail" aria-label={phrase} aria-busy={busy}>
      <Tools {...props} planned={row?.planned === true} />
      {!broken && (
        <Figures
          {...{ counts, surface, live }}
          against={live ? undefined : against}
          whole={wholeList(surface, area.depth)}
          points={shown}
          course={newest && band === 'all' ? row.course : []}
          step={
            <Next
              {...{ counts, surface, live, doc, say, plan, phrase }}
              points={shown}
              widen={() => props.edit(place)}
            />
          }
        />
      )}
      {missed && <RunFailure run={missed} />}
      <div className="lr-body" data-full={!!broken}>
        <GridMap
          label={t('lrMap')}
          center={area.center}
          radiusM={area.radiusM}
          pins={broken ? pins.map((pin) => ({ ...pin, tone: 'gap', text: '–' })) : pins}
          chosen={chosen && String(chosen.index)}
          pick={live || broken ? undefined : (key) => choose(Number(key))}
          inset={surface === 'maps' ? mapsInset : webInset}
        >
          <OnMap
            {...{ surface, broken, live, points, other }}
            depth={area.depth}
            changes={!!look.base}
            top={
              <MapTop
                {...{ versus, setVersus, bases, base, setBase, changes, showChanges }}
                rival={other?.name}
                end={() => setRival(undefined)}
              />
            }
          />
        </GridMap>
        {!broken &&
          (chosen && settled ? (
            <HitPanel
              key={settled.id + '/' + spot}
              body={settled.body}
              before={prior.data?.body}
              point={chosen}
              close={() => choose()}
              step={(by) => choose((chosen.index + by + points.length) % points.length)}
            />
          ) : (
            <SidePanel
              id={doc?.id}
              surface={surface}
              body={doc?.body}
              points={shown}
              since={live ? undefined : base?.at}
              live={live}
              pick={(index) => {
                if (!live) choose(index)
              }}
              band={band}
              bandChange={(next) => {
                setBand(next)
                choose()
              }}
              rival={rival?.key}
              rivalChange={setRival}
            />
          ))}
      </div>
      {doc && <Strip {...props} {...strip} live={live ? spots : undefined} square={square} />}
      {said && (
        <Toast icon="done" close={() => say(undefined)}>
          {said}
        </Toast>
      )}
    </section>
  )
}
// What stands on the map keeps the outer points free.
const insetOf = (bottom: number) => (width: number) =>
  width < 500 ? { top: 42, bottom } : width < 640 ? { top: 44, bottom: 48 } : { top: 10, bottom: 34 }
const mapsInset = insetOf(62)
const webInset = insetOf(44)

// Place, keyword, device and the price of measuring this keyword again.
function Tools(props: DetailProps & { planned: boolean }) {
  const { t } = usePage()
  const { phrase, place, rows, openRow } = props
  const list = rows.filter((entry) => entry.id || entry.planned)
  const at = list.findIndex((entry) => entry.phrase === phrase)
  const step = (by: number) => {
    const next = list[(at + by + list.length) % list.length]
    if (next) openRow(next)
  }
  return (
    <div className="lr-tools">
      <Button
        icon="left"
        className="icon-only"
        aria-label={t('lrAllKeywords')}
        title={t('lrAllKeywords')}
        onClick={props.back}
      />
      <PlacePicker {...props} />
      <div className="lr-keys">
        <KeywordPicker
          {...props}
          sub={
            list.length > 1 && at >= 0
              ? t('lrKeywordOf', { number: at + 1, total: list.length })
              : t('lrOnlyKeyword')
          }
          list={list}
        />
        {list.length > 1 && (
          <span className="lr-step">
            {([-1, 1] as const).map((by) => (
              <Button
                key={by}
                icon={by < 0 ? 'left' : 'right'}
                className="icon-only"
                aria-label={t(by < 0 ? 'lrKeywordBefore' : 'lrKeywordNext')}
                title={t(by < 0 ? 'lrKeywordBefore' : 'lrKeywordNext')}
                onClick={() => step(by)}
              />
            ))}
          </span>
        )}
      </div>
      <DeviceSwitch device={place.device} devices={place.devices} change={props.device} />
      <span className="lr-grow" />
      {props.plan && <Measure {...props} />}
    </div>
  )
}
