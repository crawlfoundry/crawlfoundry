import { useMemo, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  Field,
  GhostGrid,
  GhostMap,
  GhostTable,
  Notice,
  PageHeader,
  Select,
} from '@crawlfoundry/ui'
import {
  DocumentId,
  MapsInfo,
  coordinateKey,
  documentPage,
  mapsInfo,
  sameMapsScope,
  type AreaSchedule,
  type MapsMeasurement,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { areaTime, fraction, type Band } from './area-data.ts'
import { runFacts, runTitle, useAreaRun } from './area-run.tsx'
import { AreaSchedules } from './area-schedules.tsx'
import { AreaSetupDialog } from './area-setup.tsx'
import { useAreaTabs } from './area-tabs.ts'
import { AreaTimeline, dayLabel } from './area-timeline.tsx'
import { MeasureBar } from './area-now.tsx'
import type { MeasureMemory } from './area-now-data.ts'
import { usePage } from './context.ts'
import { Pages, RemoveDocument } from './documents.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { compareMaps, mapsRivals, mapsStats, type MapsRecord } from './maps-data.ts'
import { BusinessComparison, MapsHistory, useMapsBody } from './maps-history.tsx'
import { MapsMap } from './maps-map.tsx'
import { useSiteOptions } from './site-options.ts'

type Range = { from: string; to: string }
type PickRecord = (id: string | undefined) => void
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const kind = 'mapsMeasurement'

function useMapsIndex(range: Range, page: number, series?: MapsRecord, text = '', enabled = true) {
  const { site, client } = usePage()
  const input = {
    ...range,
    kind,
    page,
    domain: site.domain,
    ...(series
      ? { areaSeries: series.id }
      : { latestPerArea: true as const, ...(text.trim() ? { text: text.trim() } : {}) }),
  } as const
  return useSiteQuery(
    // The same question keeps its rows while the website has a newer revision.
    ['documents', { part: JSON.stringify(input) }],
    async (signal) => {
      const index = await client.browse(input, signal)
      if (index.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const entries = index.items.map((row) => {
        const maps = row.maps
        if (
          row.workspaceId !== site.workspaceId ||
          row.kind !== kind ||
          !maps ||
          maps.domain !== site.domain ||
          day(maps.observedAt) < range.from ||
          day(maps.observedAt) > range.to ||
          (series && !sameMapsScope(maps, series.maps))
        )
          throw new RequestError('proxy')
        return { ...row, maps }
      })
      return { entries, total: index.total }
    },
    enabled,
  )
}

function Devices({
  entries,
  current,
  choose,
}: {
  entries: MapsRecord[]
  current: MapsRecord
  choose: PickRecord
}) {
  const { t } = usePage()
  const { maps } = current
  // Each device shows its own section of the map, so the zoom may differ.
  const other = entries.find(
    ({ maps: m }) =>
      m.market.device !== maps.market.device &&
      sameMapsScope(maps, {
        ...m,
        zoom: maps.zoom,
        market: { ...m.market, device: maps.market.device },
      }),
  )
  if (!other) return null
  return (
    <div className="ar-device" role="group" aria-label={t('kwDevice')}>
      {['mobile', 'desktop'].map((device) => (
        <Button
          variant="ghost"
          key={device}
          aria-pressed={device === maps.market.device}
          onClick={() => {
            if (device !== maps.market.device) choose(other.id)
          }}
        >
          {t(device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
        </Button>
      ))}
    </div>
  )
}

type Filters = { rival: string; point: string; band: Band; page: number; measure: MeasureMemory }
type View = {
  current: MapsRecord
  body: MapsMeasurement
  entries: MapsRecord[]
  range: Range
  choose: PickRecord
  filters: Filters
  update: (next: Partial<Filters>) => void
  onSchedule?: (() => void) | undefined
}
function Measurement({ current, body, entries, range, choose, filters, update, onSchedule }: View) {
  const { t, locale } = usePage()
  const { maps } = current
  const { band, page } = filters
  const series = useMapsIndex(range, page, current)
  const [delta, setDelta] = useState(true)
  const earlier = (row: MapsRecord) => row.maps.observedAt < maps.observedAt
  const previous = series.data?.entries.find(earlier)
  const atEnd = series.data?.entries.at(-1)?.id === current.id && page * documentPage < series.data.total
  const next = useMapsIndex(range, page + 1, current, '', atEnd && !previous)
  const baseline = previous ?? (atEnd ? next.data?.entries.find(earlier) : undefined)
  const rivals = useMemo(() => mapsRivals(maps, body), [maps, body])
  const rival = rivals.find((row) => row.key === filters.rival)
  const earlierBody = useMapsBody(baseline, Boolean(rival))
  const name = rival?.place.name ?? maps.business.name
  const stats = mapsStats(maps, band, rival && { place: rival.place, body })
  // Another business stays without a change until the earlier listings are loaded.
  const before = !baseline
    ? undefined
    : !rival
      ? mapsStats(baseline.maps, band)
      : earlierBody.data
        ? mapsStats(baseline.maps, band, { place: rival.place, body: earlierBody.data })
        : undefined
  const comparison = baseline && before ? compareMaps(maps, baseline.maps, stats, before) : null
  const point = stats.points.find((p) => p.key === filters.point) ?? stats.points[0]
  const halfway = (maps.radiusM / 2).toLocaleString(locale)
  function chooseDate(id: string) {
    if (point) update({ point: point.key })
    choose(id)
  }
  return (
    <>
      <div className="ar-main">
        <div className="ar-tools">
          <div className="ar-current">
            <strong>{maps.phrase}</strong>
            <span title={areaTime(maps.observedAt, locale)}>
              {baseline && dayLabel(baseline.maps.observedAt, locale) + ' → '}
              {dayLabel(maps.observedAt, locale)}
            </span>
          </div>
          {comparison && (
            <div className="ar-device" role="group" aria-label={t('arMap')}>
              <Button variant="ghost" aria-pressed={delta} onClick={() => setDelta(true)}>
                {t('arDelta')}
              </Button>
              <Button variant="ghost" aria-pressed={!delta} onClick={() => setDelta(false)}>
                {t('kwPosition')}
              </Button>
            </div>
          )}
          <Devices
            entries={entries}
            current={current}
            choose={(id) => {
              update({ page: 1 })
              choose(id)
            }}
          />
          <div className="ar-domain-filters">
            <Select
              label={t('amBusiness')}
              value={rival?.key ?? ''}
              change={(key) => update({ rival: key })}
              options={[
                { value: '', label: maps.business.name },
                ...rivals.map(({ key, place }) => ({ value: key, label: place.name ?? '' })),
              ]}
            />
            <Select<Band>
              label={t('arBand')}
              value={band}
              change={(value) => update({ band: value })}
              options={[
                { value: 'all', label: t('arEntire') },
                { value: 'inner', label: t('arInner', { n: halfway }) },
                { value: 'outer', label: t('arOuter', { n: halfway }) },
              ]}
            />
          </div>
        </div>
        {point ? (
          <>
            {series.isPending ? (
              // The open measurement is known before its series, so the row keeps its height.
              <AreaTimeline
                dates={[{ id: current.id, observedAt: maps.observedAt }]}
                selected={current.id}
                choose={chooseDate}
                page={1}
                total={1}
                change={() => undefined}
              />
            ) : (
              <ResultPanel query={series}>
                {({ entries: dates, total }) => (
                  <AreaTimeline
                    dates={dates.map((row) => ({ id: row.id, observedAt: row.maps.observedAt }))}
                    selected={current.id}
                    choose={chooseDate}
                    page={page}
                    total={total}
                    change={(value) => update({ page: value })}
                  />
                )}
              </ResultPanel>
            )}
            <MapsMap
              measure={
                onSchedule && (
                  <MeasureBar
                    shown={{
                      id: current.id,
                      observedAt: maps.observedAt,
                      device: maps.market.device,
                    }}
                    series={series.data?.entries.map((row) => row.id)}
                    memory={filters.measure}
                    remember={(measure) => update({ measure })}
                    setup={onSchedule}
                    choose={chooseDate}
                  />
                )
              }
              delta={delta}
              previous={baseline}
              comparison={comparison}
              current={current}
              body={body}
              stats={stats}
              point={point}
              business={rival?.place ?? maps.business}
              name={name}
              choose={(key) => update({ point: key })}
            />
          </>
        ) : (
          <Notice title={t('arNoPoints')} />
        )}
      </div>
      <div className="ar-extras">
        <div className="feature-row">
          {onSchedule && (
            <Button icon="clock" variant="link" onClick={onSchedule}>
              {t('arSetupFromCurrent')}
            </Button>
          )}
          <RemoveDocument record={current} done={() => choose(undefined)} />
        </div>
        <div className="sub ar-caption">
          {areaTime(maps.observedAt, locale)} · Google Maps · {maps.market.market} ·{' '}
          {maps.market.language} · {t('arDepth', { n: maps.depth })} · {t('source')}{' '}
          <bdi>{maps.source}</bdi> {maps.sourceVersion}
        </div>
      </div>
      {point && (
        <BusinessComparison
          own={maps.business.name}
          rivals={rivals}
          selected={rival?.key ?? ''}
          band={band}
          point={point.key}
          record={current}
          body={body}
          choose={(key) => update({ rival: key })}
        />
      )}
      <ResultPanel query={series}>
        {(data) => (
          <MapsHistory
            key={current.id}
            current={current}
            body={body}
            entries={data.entries}
            rival={rival?.place}
            name={name}
            band={band}
            choose={chooseDate}
          />
        )}
      </ResultPanel>
    </>
  )
}

type SetupModal =
  | { kind: 'new' }
  | { kind: 'edit'; schedule: AreaSchedule }
  | { kind: 'fromBody'; body: MapsMeasurement }

export function MapsCatalog({ range }: { range: Range }) {
  const { t, site, go, path, search, client } = usePage()
  const options = useSiteOptions()
  const canManage =
    site.canStart &&
    options.isSuccess &&
    options.data.workspaceId === site.workspaceId &&
    options.data.canManage
  const [page, show] = useState(1)
  const [setup, setSetup] = useState<SetupModal | null>(null)
  const [filters, setFilters] = useState<Filters>(() => ({
    ...{ rival: '', point: '', band: 'all', page: 1 },
    measure: { since: Date.now() },
  }))
  const [text, searchTerms] = useState('')
  const query = useMapsIndex(range, page, undefined, text)
  const id = search.areaDoc ?? query.data?.entries[0]?.id
  const record = useSiteQuery(
    ['maps', id, { part: JSON.stringify(range) }],
    async (signal) => {
      const key = DocumentId.safeParse(id)
      if (!key.success) return null
      const doc = await client.document(kind, key.data, signal).catch((error: unknown) => {
        if (error instanceof RequestError && error.code === 'not_found') return null
        throw error
      })
      if (!doc) return null
      if (
        doc.kind !== kind ||
        doc.id !== key.data ||
        doc.workspaceId !== site.workspaceId ||
        doc.body.kind !== kind ||
        doc.body.domain !== site.domain
      )
        throw new RequestError('proxy')
      const date = day(doc.body.observedAt)
      if (date < range.from || date > range.to) return null
      const maps = MapsInfo.parse(mapsInfo(doc.body))
      const item = query.data?.entries.find((r) => r.id === key.data)
      if (item && item.version !== doc.version) throw new RequestError('conflict')
      return { current: { ...doc, maps }, body: doc.body }
    },
    Boolean(id && query.isSuccess && !query.isPlaceholderData),
  )
  // Without a term in the period there is nothing to choose or search.
  const bare = query.data?.total === 0 && !text.trim() && page === 1 && !id
  const choose: PickRecord = (areaDoc) => go(path, { ...search, areaDoc })
  const tabs = useAreaTabs()
  const plan = () => setSetup({ kind: 'new' })
  const listings: readonly MapsPlace[] = record.data?.body.places ?? []
  return (
    <div className="stack ar-tracking">
      <PageHeader
        title={t('arTitle')}
        tabs={tabs}
        actions={
          canManage && (
            <Button icon="clock" title={t('arSetupNew')} onClick={plan}>
              {t('arPlan')}
            </Button>
          )
        }
      />
      {setup && canManage && (
        <AreaSetupDialog
          surface="maps"
          listings={listings}
          {...(setup.kind === 'edit' ? { schedule: setup.schedule } : {})}
          {...(setup.kind === 'fromBody' ? { fromBody: setup.body } : {})}
          close={() => setSetup(null)}
          saved={() => setSetup(null)}
        />
      )}
      <div className={bare ? 'stack' : 'ar-browser'}>
        {!bare && (
          <aside>
            <strong>
              {t('arTerms')} · {query.data?.total ?? '…'}
            </strong>
            <Field
              maxLength={200}
              label={t('arSearch')}
              value={text}
              change={(value) => {
                searchTerms(value)
                show(1)
                setFilters({ ...filters, page: 1 })
                choose(undefined)
              }}
            />
            <ResultPanel query={query}>
              {({ entries, total }) => (
                <>
                  <div className="ar-terms">
                    {entries.map(({ maps, id: key }) => (
                      <Button
                        variant="ghost"
                        key={key}
                        title={[
                          maps.phrase,
                          maps.business.name,
                          maps.market.location,
                          maps.market.market,
                          maps.market.language,
                          maps.radiusM + ' m',
                          coordinateKey(maps.center),
                        ].join(' · ')}
                        aria-pressed={
                          key === id ||
                          Boolean(record.data && sameMapsScope(maps, record.data.current.maps))
                        }
                        onClick={() => {
                          setFilters({ ...filters, rival: '', page: 1, point: '' })
                          choose(key)
                        }}
                      >
                        <strong>{maps.phrase}</strong>
                        <small>
                          {maps.business.name} · {maps.market.location} ·{' '}
                          {t(maps.market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
                        </small>
                        <span className="ar-count" title={t('klRankThree')}>
                          {fraction(mapsStats(maps, 'all').top3)}
                        </span>
                      </Button>
                    ))}
                  </div>
                  {(total > documentPage || page > 1) && (
                    <Pages
                      page={page}
                      total={total}
                      limit={documentPage}
                      change={(p) => {
                        show(p)
                        setFilters({ ...filters, page: 1 })
                        choose(undefined)
                      }}
                    />
                  )}
                </>
              )}
            </ResultPanel>
          </aside>
        )}
        <div className="stack">
          <ResultPanel query={query}>
            {({ entries }) =>
              !id ? (
                text.trim() ? (
                  <Notice title={t('arNoTerms')} />
                ) : (
                  <MapsEmpty
                    canManage={canManage}
                    action={
                      canManage && (
                        <Button variant="primary" icon="clock" onClick={plan}>
                          {t('arSetupNew')}
                        </Button>
                      )
                    }
                  />
                )
              ) : (
                <ResultPanel query={record}>
                  {(snapshot) =>
                    snapshot ? (
                      <Measurement
                        {...snapshot}
                        filters={filters}
                        update={(change) => setFilters((prior) => ({ ...prior, ...change }))}
                        entries={entries}
                        range={range}
                        choose={choose}
                        {...(canManage
                          ? { onSchedule: () => setSetup({ kind: 'fromBody', body: snapshot.body }) }
                          : {})}
                      />
                    ) : (
                      <Notice
                        title={t('mkUnavailable')}
                        action={<Button onClick={() => choose(undefined)}>{t('arLatest')}</Button>}
                      />
                    )
                  }
                </ResultPanel>
              )
            }
          </ResultPanel>
        </div>
      </div>
      <AreaSchedules onEdit={(schedule) => setSetup({ kind: 'edit', schedule })} />
    </div>
  )
}

// Nothing measured in the period. The active or newest Maps schedule says whether a first
// result is on its way or why it did not come.
function MapsEmpty({ canManage, action }: { canManage: boolean; action: ReactNode }) {
  const { t, locale, site, client } = usePage()
  const lock = useLocked(!action)
  const schedules = useSiteQuery(
    ['area-schedules', 1],
    async (signal) => {
      const data = await client.areaSchedules(1, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    canManage,
  )
  // A draft measures nothing, so it never hides a plan that does.
  const plans = schedules.data?.items.filter(
    (row) => row.config.surface === 'maps' && row.state !== 'draft',
  )
  const latest = plans?.find((row) => row.state === 'active') ?? plans?.[0]
  const { data: report } = useAreaRun(latest)
  const running =
    report?.state === 'running' || (report?.state === 'waiting' && latest?.state === 'active')
  const failed =
    report?.state === 'failed' || report?.state === 'unresolved' || report?.state === 'refused'
  const facts = report && runFacts(report, t, locale)
  const backdrop = (
    <GhostGrid columns="1.3fr 1fr">
      <GhostMap label={t('amMaps')} />
      <GhostTable
        label={t('amListings')}
        columns={[t('esColPlace'), t('esColPosition'), t('amBusiness')]}
        rows={9}
      />
    </GhostGrid>
  )
  if (running)
    return (
      <EmptyState
        state="running"
        backdrop={backdrop}
        title={runTitle(report, t)}
        note={
          report.state === 'waiting' && latest?.nextAt
            ? t('amFirstAt', { time: areaTime(latest.nextAt, locale) })
            : t('amRunNote')
        }
      />
    )
  if (failed && facts)
    return (
      <EmptyState
        state="failed"
        backdrop={backdrop}
        title={runTitle(report, t)}
        note={facts.reason || facts.stopped}
        action={action}
        fine={facts.cost}
        reference={
          facts.reference
            ? {
                text: t('fvReference', { id: facts.reference }),
                value: report.scheduleId,
                copyLabel: t('amCopyReference'),
              }
            : undefined
        }
      />
    )
  return (
    <EmptyState
      state={action ? 'start' : 'locked'}
      backdrop={backdrop}
      title={t('arEmpty')}
      note={action ? t('amStartNote') : undefined}
      ask={lock.ask}
      action={action || undefined}
    />
  )
}
