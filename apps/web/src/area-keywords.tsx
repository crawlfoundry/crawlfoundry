import { useState } from 'react'
import { Button, Check, DataTable, Icon, Segments, SelectionBar, type Column } from '@crawlfoundry/ui'
import type {
  AreaRunNow,
  AreaSchedule,
  LocalOverviewPlace,
  LocalOverviewRow,
  LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { localOverviewRows } from '@crawlfoundry/contracts/documents'
import { Pages } from './documents.tsx'
import { MiniGrid } from './area-grid-map.tsx'
import {
  brokenRun,
  type EndedRun,
  MeasureNow,
  PriceDetails,
  RunFailure,
  RunProgress,
  useMeasureOffer,
} from './area-measure.tsx'
import { Change, shortDay } from './area-places.tsx'
import { Spark } from './area-spark.tsx'
import { over, storeGrid } from './area-store.ts'
import {
  averageLevel,
  countPoints,
  liveReadings,
  rowFits,
  squareGrid,
  trendOf,
  type Counts,
  type Device,
  type Reading,
  type RowFilter,
} from './area-view.ts'
import { usePage } from './context.ts'
import { useCommand } from './evidence.tsx'

type Row = LocalOverviewRow & {
  // The points on screen: the running measurement as far as it has come, otherwise the newest one.
  readings: readonly Reading[]
  live: boolean
  counts: Counts | null
}
const filters = [
  ['all', 'lrAll'],
  ['better', 'lrBetter'],
  ['worse', 'lrWorse'],
  ['nowhere', 'lrNowhere'],
] as const satisfies readonly (readonly [RowFilter, string])[]

export function DeviceSwitch({
  device,
  devices,
  change,
}: {
  device: Device
  devices: readonly Device[]
  change: (device: Device) => void
}) {
  const { t } = usePage()
  if (devices.length < 2) return null
  return (
    <Segments<Device>
      label={t('kwDevice')}
      value={device}
      change={change}
      options={[
        { value: 'mobile', icon: 'phone', label: t('kwMobile') },
        { value: 'desktop', icon: 'monitor', label: t('kwDesktop') },
      ]}
    />
  )
}

export function KeywordTable({
  filter,
  choose,
  surface,
  place,
  rows,
  run,
  known,
  ended,
  busy,
  plan,
  open,
  device,
  add,
}: {
  filter: RowFilter
  choose: (filter: RowFilter) => void
  surface: LocalSurface
  place: LocalOverviewPlace
  rows: readonly LocalOverviewRow[]
  run: AreaRunNow | null
  // Whether something runs has been answered. Before that no price is asked for.
  known: boolean
  ended: EndedRun | undefined
  // Rows of the place before are still on screen.
  busy: boolean
  // Only for people who may measure.
  plan: boolean
  open: (row: LocalOverviewRow) => void
  device: (device: Device) => void
  // Plans a place that was only measured or imported.
  add: () => void
}) {
  const { t, locale } = usePage()
  const [picked, pick] = useState<string[]>([])
  const { schedule } = place
  const square = squareGrid(schedule?.config.grid, place.points)
  const list = rows.map((row): Row => {
    const live = liveReadings(run, row.phrase, place.device)
    const readings = live ?? row.points
    const counts = readings.length ? countPoints(readings, surface) : null
    return { ...row, readings, live: !!live, counts }
  })
  const shown = list.filter(rowFits[filter])
  const [sheet, turn] = useState(1)
  const page = Math.max(1, Math.min(sheet, Math.ceil(shown.length / localOverviewRows)))
  const chosen = list.filter((row) => row.planned && picked.includes(row.phrase))
  const running = run?.open === true
  const selectable = plan && !!schedule
  const maps = surface === 'maps'
  const average = (value: number) =>
    value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const tick = (row: Row, on: boolean) =>
    pick(on ? [...picked, row.phrase] : picked.filter((phrase) => phrase !== row.phrase))
  const free = shown.filter((row) => row.planned)
  const all = free.length > 0 && free.every((row) => picked.includes(row.phrase))

  const columns: Column<Row>[] = [
    ...(selectable
      ? [
          {
            id: 'pick',
            title: t('lrPick'),
            mobile: true,
            header: (
              <Check
                hiddenLabel
                label={t('lrPickAll')}
                checked={all}
                mixed={!all && chosen.length > 0}
                change={(on) => pick(on ? free.map((row) => row.phrase) : [])}
              />
            ),
            display: (row: Row) =>
              row.planned ? (
                <Check
                  hiddenLabel
                  label={t('lrPickOne', { phrase: row.phrase })}
                  checked={picked.includes(row.phrase)}
                  change={(on) => tick(row, on)}
                />
              ) : null,
          },
        ]
      : []),
    {
      id: 'phrase',
      title: t('lrKeyword'),
      mobile: true,
      sort: (row) => row.phrase,
      display: (row) => (
        <>
          <Button
            variant="ghost"
            className="lr-phrase"
            disabled={!row.id && !row.live}
            onClick={() => open(row)}
          >
            {row.phrase}
          </Button>
          <small className="lr-narrow">
            {row.live
              ? t('lrInterim')
              : row.counts
                ? t(maps ? 'lrShortFound' : 'lrShortFront', {
                    count: row.counts.front,
                    total: row.counts.measured,
                  })
                : t('lrNotMeasured')}
          </small>
        </>
      ),
    },
    {
      id: 'grid',
      title: t('lrGrid'),
      mobile: true,
      display: (row) =>
        row.readings.length ? (
          <MiniGrid points={row.readings} square={square} />
        ) : (
          <MiniGrid
            points={Array.from({ length: place.points }, () => ({ checked: null, rank: null }))}
            square={square}
          />
        ),
    },
    {
      id: 'average',
      title: t('lrAverage'),
      mobile: true,
      numeric: true,
      sort: ({ counts }) => counts?.average ?? 1000,
      display: (row) => {
        const trend = !row.live && trendOf(row)
        const value = row.counts?.average ?? null
        if (value === null) return <Dash why={t(whyNoAverage(row, maps))} />
        return (
          <span className="lr-pair">
            {trend && trend.average !== null && row.change && (
              <Change
                value={trend.average}
                digits={1}
                hint={t('lrSince', { date: shortDay(row.change.observedAt, locale) })}
              />
            )}
            <strong className={'lr-' + averageLevel(value)}>{average(value)}</strong>
          </span>
        )
      },
    },
    {
      id: 'front',
      title: t(maps ? 'lrFound' : 'lrFront'),
      numeric: true,
      sort: ({ counts }) => counts?.front ?? -1,
      display: ({ counts }) =>
        counts?.measured ? (
          <Bar hits={counts.front} of={counts.measured} own />
        ) : (
          <Dash why={t('lrNoResults')} />
        ),
    },
    {
      id: 'top',
      title: t('lrTop3'),
      numeric: true,
      sort: ({ counts }) => counts?.top3 ?? -1,
      display: ({ counts }) =>
        counts?.measured ? (
          <b>{counts.top3 + '/' + counts.measured}</b>
        ) : (
          <Dash why={t('lrNoResults')} />
        ),
    },
    {
      id: 'leader',
      title: t('lrLeader'),
      sort: ({ leader }) => (leader?.own ? '' : (leader?.name ?? '￿')),
      display: ({ leader, live }) =>
        leader && !live ? (
          <>
            {leader.own ? (
              <b className="lr-good">{t('lrYou')}</b>
            ) : (
              <bdi className="lr-cut">{leader.name ?? t('lrUnnamed')}</bdi>
            )}
            <small>{t('lrAtPoints', { count: leader.points })}</small>
          </>
        ) : (
          <Dash why={t(live ? 'lrAfterRun' : 'lrNoResults')} />
        ),
    },
    ...(list.some((row) => row.course.length > 2)
      ? [
          {
            id: 'course',
            title: t('lrCourse'),
            numeric: true,
            display: ({ course, phrase }: Row) => (
              <Spark
                reverse
                values={course.map((day) => day.average)}
                read={average}
                label={t('lrCourseOf', { name: phrase })}
              />
            ),
          },
        ]
      : []),
  ]
  const broken = brokenRun(ended, place.observedAt)
  return (
    <section className="panel lr-card" aria-label={t('lrKeywords')} aria-busy={busy}>
      <div className="lr-tools">
        <div className="table-quick" role="group" aria-label={t('lrFilter')}>
          {filters.map(([id, label]) => {
            const count = list.filter(rowFits[id]).length
            return (
              (count > 0 || id === 'all' || id === filter) && (
                <Button
                  key={id}
                  variant="ghost"
                  className="table-chip"
                  aria-pressed={id === filter}
                  onClick={() => {
                    turn(1)
                    choose(id)
                  }}
                >
                  {t(label)} <b>{count}</b>
                </Button>
              )
            )
          })}
        </div>
        <DeviceSwitch device={place.device} devices={place.devices} change={device} />
        <span className="lr-grow" />
        {plan &&
          (running ? (
            <RunProgress run={run} />
          ) : schedule ? (
            <MeasureAll key={schedule.id} grid={schedule} enabled={!busy && known} />
          ) : (
            <Button variant="primary" icon="plus" onClick={add}>
              {t('lrPlanHere')}
            </Button>
          ))}
      </div>
      {broken && <RunFailure run={broken} />}
      <div className="lr-keywords">
        <DataTable<Row>
          caption={t('lrKeywords')}
          rows={shown}
          page={{ number: page, size: localOverviewRows }}
          columns={columns}
          identify={(row) => row.phrase + (row.id ?? '')}
          empty={<p className="lr-nothing">{t('lrFilterEmpty')}</p>}
          pick={(row) => {
            if (row.id || row.live) open(row)
          }}
        />
      </div>
      {shown.length > localOverviewRows && (
        <Pages page={page} total={shown.length} limit={localOverviewRows} change={turn} />
      )}
      {selectable && chosen.length > 0 && (
        <Selection
          grid={schedule}
          phrases={chosen.map((row) => row.phrase)}
          running={running || !!schedule.running}
          clear={() => pick([])}
        />
      )}
    </section>
  )
}

const whyNoAverage = ({ counts }: Row, maps: boolean) =>
  !counts?.measured ? 'lrNoResults' : maps ? 'lrNoAverageMaps' : 'lrNoAverage'

export function Dash({ why }: { why: string }) {
  return (
    <span className="sub" title={why}>
      –
    </span>
  )
}

export function Bar({ hits, of, own = false }: { hits: number; of: number; own?: boolean }) {
  return (
    <span className="lr-bar">
      <progress value={hits} max={Math.max(of, 1)} data-own={own} aria-hidden="true" />
      <b className={hits ? '' : 'lr-bad'}>{hits + '/' + of}</b>
    </span>
  )
}

function MeasureAll({ grid, enabled }: { grid: AreaSchedule; enabled: boolean }) {
  const { t } = usePage()
  const { keywords, devices } = grid.config
  const offer = useMeasureOffer(grid, { keywords, devices }, enabled)
  return (
    <MeasureNow
      grid={grid}
      offer={offer}
      label={t(keywords.length > 1 ? 'lrMeasureAll' : 'lrMeasure')}
    />
  )
}

function Selection({
  grid,
  phrases,
  running,
  clear,
}: {
  grid: AreaSchedule
  phrases: string[]
  running: boolean
  clear: () => void
}) {
  const { t, client } = usePage()
  const { keywords, devices } = grid.config
  const offer = useMeasureOffer(grid, { keywords: phrases, devices }, !running)
  const command = useCommand(grid.id)
  const rest = keywords.filter((phrase) => !phrases.includes(phrase))
  const ready = offer.state === 'ready' && !running
  // The rhythm needs a new consent after every change, so an active schedule only changes in its window.
  const fixed = running || grid.state === 'active' || !(grid.canEdit || over(grid)) || !rest.length
  const remove = () =>
    command.run(async () => {
      const stored = await storeGrid(client, grid, {
        ...{ config: { ...grid.config, keywords: rest }, cadence: grid.cadence },
        ...{ maximumRuns: Math.max(1, grid.maximumRuns - (over(grid) ? grid.admitted : 0)) },
        ...{ firstAt: null, capPerRunCents: grid.capPerRunCents, capTotalCents: grid.capTotalCents },
      })
      await stored.settle()
    }, clear)
  const failed = command.error !== undefined
  // Asks for the price again before anything can be bought.
  const stale = !running && (offer.state === 'expired' || offer.state === 'error')
  return (
    <SelectionBar
      label={t('lrSelection')}
      count={t('lrSelected', { count: phrases.length })}
      extra={
        offer.quote && ready ? (
          <PriceDetails
            grid={grid}
            quote={offer.quote}
            face={<span className="sr">{t('lrPriceDetails')}</span>}
          />
        ) : (
          (failed || offer.state !== 'pricing') &&
          !running && (
            <span className="lr-say">
              <Icon name="warning" /> {t(failed ? 'lrFailed' : sayings[offer.state])}
            </span>
          )
        )
      }
      measureExtra={<Icon name="info" />}
      actions={[
        {
          ...{ id: 'measure', icon: 'refresh' },
          label: t(stale ? 'lrRenew' : 'lrMeasure'),
          short: t(stale ? 'lrRenew' : 'lrMeasure'),
          price: ready ? t('lrAtMost', { price: offer.price ?? '' }) : undefined,
          priority: 1,
          busy: offer.busy || (offer.state === 'pricing' && !running),
          disabled: !ready && !stale,
          run: () => (stale ? offer.renew() : offer.buy(clear)),
        },
        {
          id: 'remove',
          label: t(fixed ? (rest.length ? 'lrRemoveLater' : 'lrRemoveLast') : 'lrRemoveWords'),
          ...{ short: t('lrRemove'), icon: 'trash', iconOnly: true, priority: 2 },
          busy: command.busy,
          disabled: fixed,
          run: remove,
        },
      ]}
      close={clear}
      closeLabel={t('lrUnselect')}
      moreLabel={t('lrMore')}
    />
  )
}
const sayings = {
  none: 'lrNothingChosen',
  error: 'lrFailed',
  pricing: 'lrPricing',
  unpriced: 'lrUnpriced',
  short: 'lrShort',
  expired: 'lrExpired',
  ready: 'lrMeasure',
} as const
