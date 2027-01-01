import './local-rankings.css'
import { useEffect, useRef, useState } from 'react'
import {
  ActionMenu,
  Button,
  Dialog,
  Loading,
  Notice,
  PageHeader,
  PagePeriod,
  ToolButton,
  HeadNote,
} from '@crawlfoundry/ui'
import {
  areaMaxKeywords,
  type LocalOverview,
  type AreaRunNow,
  type LocalOverviewPlace,
  type LocalOverviewRow,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { LocalCourse } from './area-course.tsx'
import { useArrival, useLocalDocument, type LocalDocument } from './area-detail-data.ts'
import { LocalDetail } from './area-detail.tsx'
import { draftFrom } from './area-draft.ts'
import { LocalEmpty } from './area-empty.tsx'
import { exportPlan } from './area-export.ts'
import { AreaImport } from './area-import.tsx'
import { KeywordTable } from './area-keywords.tsx'
import { useEndedRun, useGridRun, type EndedRun } from './area-measure.tsx'
import { PlaceCards, usePlaceActions } from './area-places.tsx'
import { Price } from './order-money.tsx'
import { runFacts, startsNow } from './area-run.tsx'
import { usePlanRoom, usePlansAreas } from './area-plan.tsx'
import { useAreaTabs } from './area-tabs.ts'
import { liveReadings, placeCode, rowFits, type Device, type RowFilter } from './area-view.ts'
import { LocalWindow, type LocalWindowProps, type WindowStep } from './area-window.tsx'
import { BusinessProfiles } from './business-profiles.tsx'
import { usePage, type Search } from './context.ts'
import { collectPages } from './collect-pages.ts'
import { Toast } from './page-toast.tsx'
import { RemoveDocument } from './documents.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { useMarketExport } from './market-export.tsx'
import { useSitePeriod } from './period-header.tsx'

export function AreaTracking() {
  const { site, search } = usePage()
  const { arSurface = 'organic' } = search
  const key = [site.workspaceId, site.accessRevision, arSurface].join('/')
  return arSurface === 'profiles' ? (
    <BusinessProfiles key={key} />
  ) : (
    <LocalRankings key={key} surface={arSurface} />
  )
}

type Open =
  | { kind: 'new' | 'import' | 'remove' }
  | { kind: 'edit'; place: LocalOverviewPlace; step?: WindowStep | undefined }
const deviceOf = ({ device }: Search): Device | undefined =>
  device === 'mobile' || device === 'desktop' ? device : undefined

type Ask = { place?: string | undefined; document?: string | undefined }
// All places with the keywords of one of them. Looks again while a measurement is due or running.
function useOverview(surface: LocalSurface, { place, document }: Ask) {
  const { client, search } = usePage()
  const device = deviceOf(search)
  return useSiteQuery(
    ['documents', { part: 'local-overview:' + surface, place, document, device }],
    async (signal) => {
      let overview: LocalOverview | undefined
      const items = await collectPages<LocalOverviewRow>(
        async (page) => {
          const part = await client.localOverview({ surface, page, place, document, device }, signal)
          if (page === 1) overview = part
          return { total: part.rows.total, rows: part.rows.items, stamp: part.chosen ?? '' }
        },
        (row) => row.id ?? row.phrase,
      )
      return { ...overview!, rows: { total: items.length, items } }
    },
    true,
    ({ places }) =>
      places.some(({ schedule }) => schedule && (!!schedule.running || startsNow(schedule))),
  )
}

// The chosen place, the opened keyword and its measurement, as the address and the last clicks say.
function useOpened(surface: LocalSurface) {
  const { search, path, go, site } = usePage()
  // Opened from the list before its first measurement has an address.
  const [phrase, choose] = useState<string>()
  // Which place an opened measurement belongs to, so its keywords stay on screen.
  const [owners, own] = useState<Record<string, string>>({})
  // The list can still point at a deleted measurement before the next revision starts loading.
  const [removed, forget] = useState<{ id: string; revision: number }>()
  const { areaDoc } = search
  const place = search.arPlace ?? (areaDoc && owners[areaDoc])
  const query = useOverview(surface, { place, document: place ? undefined : areaDoc })
  const { data } = query
  const current = data?.places.find(({ key }) => key === data.chosen)
  const rows = data?.rows.items ?? []
  const wanted = areaDoc ? undefined : phrase
  const inside = areaDoc !== undefined || wanted !== undefined
  const list = inside ? undefined : current?.key
  const [selection, select] = useState<{ list: string; filter: RowFilter }>()
  if (selection && selection.list !== list) select(undefined)
  const sought =
    wanted === undefined || query.isPlaceholderData
      ? undefined
      : (rows.find((row) => row.phrase === wanted) ?? rows[0])
  const available = (row?: LocalOverviewRow) =>
    !row?.id || query.isFetching || (removed?.id === row.id && removed.revision === site.revision)
      ? undefined
      : row.id
  const arrived = available(sought)
  const id = areaDoc ?? arrived
  const record = useLocalDocument(surface, id)
  // The measurement before stays until the next one is there, so nothing jumps.
  const kept = useRef<LocalDocument>(undefined)
  if (record.data && !record.isPlaceholderData) kept.current = record.data
  const doc = id || query.isPlaceholderData ? kept.current : undefined
  const shown = doc && doc.id === id ? doc.body.phrase : (sought?.phrase ?? doc?.body.phrase ?? wanted)

  const move = (next: Partial<Search>, replace = false) =>
    go(path, { ...search, page: undefined, areaDoc: undefined, arPlace: undefined, ...next }, replace)
  const openDocument = (next: string, replace = false) => {
    if (current) own({ ...owners, [next]: placeCode(current.key) })
    choose(undefined)
    move({ areaDoc: next }, replace)
  }
  // The first finished measurement of a keyword, or the one of another device or place.
  const arrive = useRef(openDocument)
  arrive.current = openDocument
  useEffect(() => {
    if (arrived) arrive.current(arrived, true)
  }, [arrived])
  return {
    ...{ surface, areaDoc, query, record, current, rows, doc, shown, move, openDocument, choose },
    forget,
    inside,
    filter: selection?.filter ?? 'all',
    chooseFilter: (filter: RowFilter) => select(list ? { list, filter } : undefined),
    waits: query.isPlaceholderData || (id !== undefined && doc?.id !== id),
    openRow: (next: LocalOverviewRow) => {
      // While the list is renewed its measurement can already be gone. The keyword finds the next one.
      const nextId = available(next)
      if (nextId) openDocument(nextId)
      else {
        choose(next.phrase)
        if (areaDoc && current) move({ arPlace: placeCode(current.key) })
      }
    },
    back: () => {
      choose(undefined)
      kept.current = undefined
      move({ arPlace: current ? placeCode(current.key) : place })
    },
  }
}
type Opened = ReturnType<typeof useOpened>

// The run of the chosen grid. An opened keyword moves on to its new measurement by itself.
function useRuns({ current, rows, areaDoc, shown, openDocument }: Opened, plan: boolean) {
  const { data, isPending } = useGridRun(current?.schedule)
  const run = data?.run ?? null
  const ended = useEndedRun(current?.schedule, run, plan)
  const row = rows.find((entry) => entry.phrase === shown)
  const live = !!liveReadings(run, shown ?? '', current?.device ?? 'mobile')
  useArrival(live && (!areaDoc || row?.id === areaDoc), row?.id, (next) => {
    if (areaDoc) openDocument(next, true)
  })
  return { run, known: !isPending, ended, running: run?.open === true || !!current?.schedule?.running }
}

function LocalRankings({ surface }: { surface: LocalSurface }) {
  const { t, site } = usePage()
  const tabs = useAreaTabs()
  const plan = usePlansAreas()
  const planRoom = usePlanRoom()
  const service = useService(plan)
  const [open, show] = useState<Open>()
  const [said, say] = useState<{ text: string; usd: string | null | undefined }>()
  const opened = useOpened(surface)
  const period = useSitePeriod()
  const { query, record, rows, areaDoc } = opened
  const runs = useRuns(opened, plan)
  useFinished(runs.run, runs.ended, (cost) =>
    say({ text: [t('lrFinished'), cost].filter(Boolean).join(' '), usd: runs.ended?.chargedUsd }),
  )
  const actions = usePlaceActions(query.data?.places)
  const add = () => show({ kind: 'new' })
  const addLabel = t(surface === 'maps' ? 'lrAddBusiness' : 'lrAddPlace')
  return (
    <div className="stack lr-page">
      {/* One keyword on the map is the same in every period. */}
      <PagePeriod period={opened.inside ? null : period}>
        <PageHeader
          title={t('arTitle')}
          tabs={tabs}
          status={
            runs.running ? (
              <span
                className="audit-live-line cr-bar pending"
                role="img"
                aria-label={t('lrMeasuring')}
              />
            ) : undefined
          }
          actions={
            <>
              <More
                surface={surface}
                ids={
                  areaDoc
                    ? [areaDoc]
                    : rows.filter(rowFits[opened.filter]).flatMap((entry) => entry.id ?? [])
                }
                start={site.canStart}
                removable={!!areaDoc && !!record.data}
                act={(kind) => show({ kind })}
              />
              {planRoom && <ToolButton icon="plus" label={addLabel} disabled={!plan} onClick={add} />}
            </>
          }
        />
      </PagePeriod>
      {service && <Notice tone="amber" title={t('amStopped')} description={t('amStoppedNote')} />}
      <Content
        {...{ opened, runs, plan, add }}
        edit={(place, step) => show({ kind: 'edit', place, step })}
        act={actions.act}
      />
      {open && <Windows {...{ open, opened, plan }} show={show} />}
      {actions.windows}
      {said && (
        <Toast icon="done" close={() => say(undefined)}>
          <Price invoice={said.usd ? { usd: said.usd, charged: true, rate: site.eurPerUsd } : undefined}>
            {said.text}
          </Price>
        </Toast>
      )}
    </div>
  )
}

// The places with the keywords of the chosen one, or one keyword on the map.
function Content({
  opened,
  runs: { run, known, ended },
  plan,
  add,
  edit,
  act,
}: {
  opened: Opened
  runs: ReturnType<typeof useRuns>
  plan: boolean
  add: () => void
  edit: (place: LocalOverviewPlace, step?: WindowStep) => void
  act: ReturnType<typeof usePlaceActions>['act']
}) {
  const { t, search } = usePage()
  const { surface, areaDoc, query, record, current, rows, doc, shown, inside } = opened
  const { move, choose, openRow, openDocument, back } = opened
  const { data } = query
  const lost = areaDoc !== undefined && record.data === null
  if (query.isError) return <LoadProblem query={query} />
  if (!data) return <Loading label={t('loading')} />
  if (areaDoc && record.isError) return <LoadProblem query={record} />
  if (lost || (areaDoc && !current))
    return (
      <Notice title={t('mkUnavailable')} action={<Button onClick={back}>{t('lrAllKeywords')}</Button>} />
    )
  if (!current) return <LocalEmpty surface={surface} add={plan ? add : undefined} />
  if (inside && shown === undefined) return <Loading label={t('loading')} />
  if (inside && shown !== undefined)
    return (
      <LocalDetail
        key={current.key + '/' + current.device}
        {...{ surface, doc, rows, run, known, ended, plan, back, openRow, openDocument, edit, add, act }}
        phrase={shown}
        place={current}
        places={data.places}
        busy={opened.waits}
        openPlace={(next) => {
          choose(shown)
          move({ arPlace: placeCode(next.key) })
        }}
        device={(device) => {
          choose(shown)
          move({ arPlace: placeCode(current.key), device })
        }}
      />
    )
  return (
    <>
      <PlaceCards
        places={data.places}
        surface={surface}
        // The click shows at once, an unknown place leads to the first.
        chosen={(query.isPlaceholderData && search.arPlace) || placeCode(current.key)}
        choose={(next) => move({ arPlace: placeCode(next.key) })}
        add={plan ? add : undefined}
        edit={plan ? edit : undefined}
        act={act}
      />
      {data.places.some(({ measured }) => measured > 0) && (
        <LocalCourse
          surface={surface}
          place={current}
          several={data.places.length > 1}
          device={current.device}
        />
      )}
      <KeywordTable
        key={current.key}
        filter={opened.filter}
        choose={opened.chooseFilter}
        {...{ surface, rows, run, known, ended, plan }}
        place={current}
        busy={query.isPlaceholderData}
        open={openRow}
        device={(device) => move({ arPlace: search.arPlace, device })}
        add={() => edit(current, 'words')}
      />
    </>
  )
}

function Windows({
  open,
  opened: { surface, query, record, doc, choose, move, back, forget },
  plan,
  show,
}: {
  open: Open
  opened: Opened
  plan: boolean
  show: (open: Open | undefined) => void
}) {
  const { site } = usePage()
  const close = () => show(undefined)
  const leave = (next: Partial<Search>) => {
    close()
    choose(undefined)
    move(next)
  }
  switch (open.kind) {
    case 'new':
      return plan ? (
        <LocalWindow
          surface={surface}
          places={query.data?.places ?? []}
          listings={listed(doc?.body)}
          close={close}
          edit={(place) => show({ kind: 'edit', place })}
          saved={({ id }) => leave({ arPlace: placeCode(id) })}
        />
      ) : null
    case 'edit':
      return plan ? (
        <EditPlace
          key={open.place.key}
          surface={surface}
          place={open.place}
          step={open.step}
          listings={listed(doc?.body)}
          close={close}
          // The same grid stays where it is. A new one opens with its list.
          saved={({ id }) => (id === open.place.key ? close() : leave({ arPlace: placeCode(id) }))}
        />
      ) : null
    case 'import':
      return site.canStart ? <AreaImport close={close} saved={(areaDoc) => leave({ areaDoc })} /> : null
    case 'remove':
      return record.data ? (
        <RemoveDocument
          record={record.data}
          closed={close}
          done={({ id }) => {
            forget({ id, revision: site.revision })
            close()
            back()
          }}
        />
      ) : null
  }
}

// Says once that a run brought its results, and what it cost.
function useFinished(
  run: AreaRunNow | null,
  ended: EndedRun | undefined,
  tell: (cost: string | null) => void,
) {
  const { t, locale, site } = usePage()
  const watched = useRef<{ id: string; at: number | null; before: string }>(undefined)
  useEffect(() => {
    // The report can arrive before the grid stops showing the same run as open.
    const last = ended ? [ended.scheduleId, ended.at, ended.state].join() : ''
    const active = watched.current
    if (run?.open) {
      if (active?.id !== run.scheduleId || active.at !== run.at)
        watched.current = { id: run.scheduleId, at: run.at, before: last }
      return
    }
    if (!active || !ended || active.id !== ended.scheduleId) return
    // Only a waiting run has no acceptance time yet.
    if (active.at === null ? active.before === last : active.at !== ended.at) return
    watched.current = undefined
    if (ended.state === 'ready' || ended.state === 'partial')
      tell(runFacts(ended, t, locale, site.eurPerUsd).cost ?? null)
  }, [run, ended, tell, t, locale, site.eurPerUsd])
}

// Without the service nothing that is due will start.
function useService(plan: boolean) {
  const { client } = usePage()
  const { data } = useSiteQuery(['area-schedules', 1], (signal) => client.areaSchedules(1, signal), plan)
  return !!data?.total && (data.service === 'stopped' || data.service === 'missing')
}

function More({
  surface,
  ids,
  start,
  removable,
  act,
}: {
  surface: LocalSurface
  // The measurements on screen.
  ids: string[]
  start: boolean
  removable: boolean
  act: (kind: 'import' | 'remove') => void
}) {
  const { t, client } = usePage()
  const output = useMarketExport([surface, ids])
  const items = [
    ...(ids.length
      ? [
          {
            ...{ id: 'csv', label: t('lrCsv'), icon: 'download' as const },
            act: () => output.run((signal) => exportPlan(client, surface, ids, t, signal)),
          },
        ]
      : []),
    ...(start && surface === 'organic'
      ? [
          {
            ...{ id: 'import', label: t('lrImport'), icon: 'plus' as const },
            act: () => act('import'),
          },
        ]
      : []),
    ...(start && removable
      ? [
          {
            ...{ id: 'remove', label: t('lrRemoveMeasurement'), icon: 'trash' as const },
            ...{ danger: true, act: () => act('remove') },
          },
        ]
      : []),
  ]
  return (
    <>
      {items.length ? (
        <ActionMenu label={t('lrMore')} hint={t('lrMore')} items={items} />
      ) : (
        // Without use on this tab the button stays, so nothing beside it moves.
        <ToolButton icon="more" label={t('lrMore')} disabled />
      )}
      <HeadNote>{output.problem}</HeadNote>
    </>
  )
}

// Listings of a stored measurement, to follow one of them for free.
const listed = (body: LocalDocument['body'] | undefined) =>
  body?.kind === 'mapsMeasurement' ? body.places : []

// A place without a grid brings what was measured there.
function EditPlace({
  place,
  ...props
}: Omit<LocalWindowProps, 'from' | 'places' | 'edit'> & { place: LocalOverviewPlace }) {
  return place.schedule ? (
    <LocalWindow {...props} place={place} />
  ) : (
    <PlanMeasured {...props} place={place} />
  )
}
function PlanMeasured({
  place,
  ...props
}: Omit<LocalWindowProps, 'from' | 'places' | 'edit'> & { place: LocalOverviewPlace }) {
  const { t } = usePage()
  const query = useOverview(props.surface, { place: place.key })
  const rows = query.data?.chosen === place.key ? query.data.rows.items : []
  const record = useLocalDocument(props.surface, rows.find((row) => row.id)?.id ?? undefined)
  const body = record.data?.body
  if (body)
    return (
      <LocalWindow
        {...props}
        place={place}
        listings={listed(body)}
        from={draftFrom(body, rows.map(({ phrase }) => phrase).slice(0, areaMaxKeywords))}
      />
    )
  return (
    <Dialog title={t('lrPlanHere')} closeLabel={t('close')} close={props.close}>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : record.isError ? (
        <LoadProblem query={record} />
      ) : (
        <Loading label={t('loading')} />
      )}
    </Dialog>
  )
}
