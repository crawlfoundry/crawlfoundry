import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, CardEmpty, Loading, Segments, TimeChart } from '@crawlfoundry/ui'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import type {
  LocalClicks,
  LocalDay,
  LocalDaysQuery,
  LocalOverviewPlace,
  LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { averageLevel, courseDays, dayOf, type CourseDay, type Device } from './area-view.ts'
import { Change, placeTitle, shortDay } from './area-places.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { InstallScript } from './source-install.tsx'
import { useSource } from './overview-sources.ts'
import { periodStart } from './period.ts'
import { dayLabel } from './rankings-cards.tsx'
import { SourcePicker } from './source-picker.tsx'

const foundShare = ({ figures: { found, measured } }: LocalDay) =>
  measured ? (100 * found) / measured : null

// Missing search phrases come once from the connected Search Console. It costs nothing.
function useMissingClicks(clicks: LocalClicks | undefined) {
  const { client, site, generation } = usePage()
  const cache = useQueryClient()
  const asked = useRef<string>(undefined)
  const key = site.workspaceId + ':' + generation
  const due = clicks?.canLoad === true
  const [state, set] = useState<'loading' | 'failed'>()
  const load = useRef<() => void>(undefined)
  load.current = () => {
    set('loading')
    client
      .loadLocalClicks()
      .then(async ({ state: answer }) => {
        if (answer === 'loaded')
          await cache.invalidateQueries({
            predicate: ({ queryKey }) => queryKey[5] === 'documents' && queryKey[6] === 'local-days',
          })
        set(answer === 'failed' ? 'failed' : undefined)
      })
      .catch(() => set('failed'))
  }
  useEffect(() => {
    if (!due || asked.current === key) return
    asked.current = key
    load.current?.()
  }, [due, key])
  return { state, again: () => load.current?.() }
}

export function LocalCourse({
  surface,
  place,
  several,
  device,
}: {
  surface: LocalSurface
  place: LocalOverviewPlace
  several: boolean
  device: Device
}) {
  const { t, locale, search, client } = usePage()
  const [everywhere, widen] = useState(false)
  const [hover, setHover] = useState<number>()
  const now = Date.now()
  const window = { from: dayOf(periodStart(search.zeit ?? '30', now)), to: dayOf(now) }
  const query: LocalDaysQuery = {
    ...window,
    ...{ surface, device },
    ...(!everywhere && {
      ...{ location: place.location, market: place.market },
      ...(place.business && { businessId: place.business.id }),
    }),
  }
  const data = useSiteQuery(
    ['documents', 'local-days', { part: surface, ...query }],
    (signal) => client.localDays(query, signal),
    true,
  )
  const loading = useMissingClicks(data.data?.clicks)
  if (data.isError) return <LoadProblem query={data} />
  const items = data.data?.items ?? []
  const clicks = data.data?.clicks
  const days = clicks ? courseDays(window, items, clicks) : []
  const shown = hover === undefined ? undefined : days[hover]
  const chart: Shared = {
    ...{ tick: dayLabel(locale), height: 114, legend: false },
    hover: { index: hover, change: setHover },
  }
  const shared = { surface, items, days, shown, chart, pending: data.isPending }
  return (
    <section className="panel lr-course" aria-label={t('lrCourse')}>
      {several && (
        <header className="lr-course-head">
          <h2>{t('lrCourse')}</h2>
          <Segments<'one' | 'all'>
            label={t('lrCourseScope')}
            value={everywhere ? 'all' : 'one'}
            change={(next) => widen(next === 'all')}
            options={[
              { value: 'one', label: placeTitle(place) },
              { value: 'all', label: t(surface === 'maps' ? 'lrAllBusinesses' : 'lrAllPlaces') },
            ]}
          />
        </header>
      )}
      <div className="lr-histories">
        <Position {...shared} />
        {surface === 'maps' ? (
          <Found {...shared} />
        ) : (
          <Clicks {...{ clicks, loading, days, shown, chart }} />
        )}
      </div>
    </section>
  )
}

type Shared = Pick<ComponentProps<typeof TimeChart>, 'tick' | 'height' | 'legend' | 'hover'>
type CourseProps = {
  surface: LocalSurface
  items: readonly LocalDay[]
  days: readonly CourseDay[]
  shown: CourseDay | undefined
  chart: Shared
  pending: boolean
}
// Days on which the measured keywords or the grid changed carry a mark.
function useEvents(items: readonly LocalDay[]) {
  const { t } = usePage()
  const changed = new Map(
    items.flatMap((item) =>
      item.keywordsChanged || item.gridChanged
        ? [[item.day, t(item.keywordsChanged ? 'lrKeywordsChanged' : 'lrGridChanged')] as const]
        : [],
    ),
  )
  return changed.size ? { events: { label: t('lrChangedDay'), byDay: changed } } : {}
}
// The change since the first measured day of the window, never while one day is pointed at.
function Since({
  items,
  read,
  better,
  digits = 0,
}: {
  items: readonly LocalDay[]
  read: (item: LocalDay) => number | null
  better: 1 | -1
  digits?: number
}) {
  const { t, locale } = usePage()
  const [first, last] = [items[0], items.at(-1)]
  const [was, is] = [first && read(first), last && read(last)]
  if (!first || first === last || was == null || is == null) return null
  const hint = t('lrSince', { date: shortDay(first.day, locale) })
  return <Change value={(is - was) * better} digits={digits} hint={hint} />
}
function NoCourse({ items, pending }: Pick<CourseProps, 'items' | 'pending'>) {
  const { t } = usePage()
  return pending ? (
    <Loading label={t('loading')} />
  ) : (
    <CardEmpty shape="line" text={t(items.length ? 'lrCourseSoon' : 'lrCourseNone')} />
  )
}

function Position({ surface, items, days, shown, chart, pending }: CourseProps) {
  const { t, locale } = usePage()
  const events = useEvents(items)
  const number = (value: number) =>
    value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const state = shown ? shown.state : items.at(-1)
  const average = state?.figures.average ?? null
  const name = t(surface === 'maps' ? 'lrMapsPosition' : 'lrWebPosition')
  const asOf =
    shown?.state && !shown.fresh ? ', ' + t('lrAsOf', { date: shortDay(shown.state.day, locale) }) : ''
  return (
    <History
      name={name}
      sub={shown ? dayLabel(locale)(shown.day) + asOf : t('lrAcrossKeywords')}
      hint={t(surface === 'maps' ? 'lrMapsPositionHint' : 'lrWebPositionHint')}
      value={
        <b className={'rk-num ' + (average === null ? 'sub' : 'lr-' + averageLevel(average))}>
          {average === null ? '–' : number(average)}
        </b>
      }
      change={
        !shown && <Since items={items} read={(day) => day.figures.average} better={-1} digits={1} />
      }
    >
      {pending || items.length < 2 ? (
        <NoCourse items={items} pending={pending} />
      ) : items.every((day) => day.figures.average === null) ? (
        <CardEmpty shape="line" text={t('lrNowhere')} />
      ) : (
        <TimeChart
          {...chart}
          {...events}
          title={name}
          source="rankings"
          reverse
          floor={1}
          fractional
          display={number}
          series={{
            label: t('lrAverage'),
            points: days.map((entry) => ({
              date: entry.day,
              value: entry.state?.figures.average ?? null,
              ...(entry.state?.averageReason === 'nothing_found' && { note: t('lrNowhere') }),
            })),
          }}
        />
      )}
    </History>
  )
}

function Found({ items, days, shown, chart, pending }: CourseProps) {
  const { t, locale } = usePage()
  const events = useEvents(items)
  const percent = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 0 }) + ' %'
  const state = shown ? shown.state : items.at(-1)
  const share = state ? foundShare(state) : null
  return (
    <History
      name={t('lrFound')}
      sub={shown ? dayLabel(locale)(shown.day) : t('lrFoundShare')}
      hint={t('lrFoundHint')}
      value={<b className="rk-num">{share === null ? '–' : percent(share)}</b>}
      change={!shown && <Since items={items} read={foundShare} better={1} />}
    >
      {pending || items.length < 2 ? (
        <NoCourse items={items} pending={pending} />
      ) : (
        <TimeChart
          {...chart}
          {...events}
          title={t('lrFound')}
          source="rankings"
          display={percent}
          series={{
            label: t('lrFoundShare'),
            points: days.map((entry) => ({
              date: entry.day,
              value: entry.state && foundShare(entry.state),
            })),
          }}
        />
      )}
    </History>
  )
}

function History({
  name,
  sub,
  hint,
  value,
  change,
  children,
}: {
  name: string
  sub: ReactNode
  hint: string
  value: ReactNode
  change?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="rk-history">
      <header>
        <span className="rk-history-name" title={hint}>
          <span>{name}</span>
          <span className="sub">{sub}</span>
        </span>
        {value}
        {change ? change : <span />}
      </header>
      {children}
    </div>
  )
}

const missing = {
  maps: 'lrClicksNone',
  not_connected: 'lrClicksConnect',
  no_right: 'lrClicksNoRight',
  not_measured: 'lrCourseNone',
  not_loaded: 'lrClicksNotLoaded',
} as const
function Clicks({
  clicks,
  loading,
  days,
  shown,
  chart,
}: Pick<CourseProps, 'days' | 'shown' | 'chart'> & {
  clicks: LocalClicks | undefined
  loading: ReturnType<typeof useMissingClicks>
}) {
  const { t, locale } = usePage()
  const number = (value: number) => value.toLocaleString(locale)
  const partly = clicks && !clicks.reason && clicks.loaded < clicks.keywords
  const scope = partly
    ? 'lrClicksPartly'
    : clicks?.scope === 'country'
      ? 'lrClicksCountry'
      : 'lrClicksScope'
  const sum = clicks && !clicks.reason ? clicks.days.reduce((all, day) => all + day.clicks, 0) : null
  const value = shown ? shown.clicks : sum
  return (
    <History
      name={t('lrClicks')}
      sub={
        shown
          ? dayLabel(locale)(shown.day)
          : t(scope, { loaded: clicks?.loaded ?? 0, total: clicks?.keywords ?? 0 })
      }
      hint={t('lrClicksHint')}
      value={<b className="rk-num">{value === null ? '–' : number(value)}</b>}
    >
      {!clicks || (loading.state === 'loading' && clicks.reason === 'not_loaded') ? (
        <Loading label={t(loading.state ? 'lrClicksLoading' : 'loading')} />
      ) : loading.state === 'failed' && clicks.reason === 'not_loaded' ? (
        <CardEmpty
          shape="line"
          text={t('lrClicksFailed')}
          action={
            <Button icon="refresh" onClick={loading.again}>
              {t('reload')}
            </Button>
          }
        />
      ) : clicks.reason ? (
        <CardEmpty
          shape="line"
          text={t(missing[clicks.reason])}
          action={clicks.reason === 'not_connected' && <ConnectSearch />}
        />
      ) : (
        <TimeChart
          {...chart}
          title={t('lrClicks')}
          source="search"
          display={number}
          series={{
            label: t('lrClicks'),
            points: days.map((entry) => ({ date: entry.day, value: entry.clicks })),
          }}
        />
      )}
    </History>
  )
}

// Connects Search Console right here.
function ConnectSearch() {
  const { t } = usePage()
  const source = useSource('googleSearch')
  const [open, show] = useState<{ kind: 'choose' | 'install'; state: SourceState }>()
  const { data } = source
  const close = () => {
    show(undefined)
    source.refetch().catch(() => undefined)
  }
  if (!data?.canManage) return null
  return (
    <>
      <Button icon="link" onClick={() => show({ kind: 'choose', state: data })}>
        {t('lrConnect')}
      </Button>
      {open?.kind === 'choose' && (
        <SourcePicker
          state={open.state}
          close={close}
          complete={(next) => {
            if (next.install) show({ kind: 'install', state: next })
            else close()
          }}
        />
      )}
      {open?.kind === 'install' && <InstallScript initial={open.state} close={close} />}
    </>
  )
}
