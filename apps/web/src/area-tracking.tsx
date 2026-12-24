import './area-local.css'
import { useMemo, useState, useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  Button,
  Field,
  EmptyState,
  GhostGrid,
  GhostMap,
  GhostTable,
  PageHeader,
  Notice,
  Select,
} from '@crawlfoundry/ui'
import { useLocked } from './empty-state-owner.tsx'
import {
  AreaInfo,
  DocumentId,
  areaInfo,
  documentPage,
  sameAreaScope,
  coordinateKey,
  type AreaMeasurement,
  type AreaSchedule,
} from '@crawlfoundry/contracts/documents'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { periodStart } from './period.ts'
import { Pages, RemoveDocument } from './documents.tsx'
import {
  fraction,
  areaStats,
  areaTime,
  extractedCompetitors,
  type AreaRecord,
  type Band,
} from './area-data.ts'
import { AreaImport } from './area-import.tsx'
import { AreaMap } from './area-map.tsx'
import { AreaHistory, DomainComparison } from './area-history.tsx'
import { AreaSchedules, AreaSetupDialog } from './area-setup.tsx'
import { useSiteOptions } from './site-options.ts'

type Range = { from: string; to: string }
type PickRecord = (id: string | undefined) => void
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const kind = 'areaMeasurement'
function useAreaIndex(range: Range, page: number, series?: AreaRecord, text = '', enabled = true) {
  const { site, client } = usePage()
  const input = {
    ...range,
    kind,
    page,
    domain: site.domain,
    ...(series
      ? { areaSeries: series.id }
      : {
          latestPerArea: true as const,
          areaTrend: true as const,
          ...(text.trim() ? { text: text.trim() } : {}),
        }),
  } as const
  return useSiteQuery(
    ['documents', input],
    async (signal) => {
      const index = await client.browse(input, signal)
      if (index.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      const entries = index.items.map((row) => {
        const area = row.area
        if (
          row.workspaceId !== site.workspaceId ||
          row.kind !== kind ||
          !area ||
          area.domain !== site.domain ||
          day(area.observedAt) < range.from ||
          day(area.observedAt) > range.to ||
          (series && !sameAreaScope(area, series.area))
        )
          throw new RequestError('proxy')
        return { ...row, area }
      })
      return { entries, total: index.total }
    },
    enabled,
  )
}

function KeywordTrend({ values, area }: { values: (number | null)[] | undefined; area: AreaInfo }) {
  const { t } = usePage()
  if (!values || values.filter((v) => v !== null).length < 2) {
    const share = areaStats(area, area.domain, 'all')?.top10
    return (
      <span className="ar-count" title={t('kwTopTen')}>
        {share ? fraction(share) : '–'}
      </span>
    )
  }
  const label =
    t('kwTopTen') + ' · ' + values.map((v) => (v === null ? t('arGap') : v + '%')).join(' → ')
  const x = (i: number) => 3 + (54 * i) / (values.length - 1)
  const y = (v: number) => 21 - 0.18 * v
  return (
    <svg className="ar-count" width="60" height="24" viewBox="0 0 60 24" role="img" aria-label={label}>
      <title>{label}</title>
      {values.map((v, i) => {
        if (v === null) return null
        const prior = values[i - 1]
        return (
          <g key={i}>
            {prior != null && (
              <line
                x1={x(i - 1)}
                x2={x(i)}
                y1={y(prior)}
                y2={y(v)}
                stroke="currentColor"
                strokeWidth="1.5"
              />
            )}
            <circle cx={x(i)} cy={y(v)} r={i === values.length - 1 ? 2.4 : 1.55} fill="currentColor" />
          </g>
        )
      })}
    </svg>
  )
}

function Devices({
  entries,
  current,
  choose,
}: {
  entries: AreaRecord[]
  current: AreaRecord
  choose: PickRecord
}) {
  const { t } = usePage()
  const { area } = current
  const other = entries.find(
    ({ area: a }) =>
      a.market.device !== area.market.device &&
      sameAreaScope(area, { ...a, market: { ...a.market, device: area.market.device } }),
  )
  if (!other) return null
  return (
    <div className="ar-device" role="group" aria-label={t('kwDevice')}>
      {['mobile', 'desktop'].map((device) => (
        <Button
          variant="ghost"
          key={device}
          aria-pressed={device === area.market.device}
          onClick={() => {
            if (device !== area.market.device) choose(other.id)
          }}
        >
          {t(device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
        </Button>
      ))}
    </div>
  )
}

type Filters = { domain: string; point: string; band: Band; page: number }
type View = {
  current: AreaRecord
  body: AreaMeasurement
  entries: AreaRecord[]
  range: Range
  choose: PickRecord
  filters: Filters
  update: (next: Partial<Filters>) => void
  onSchedule?: (() => void) | undefined
}
function Measurement({ current, body, entries, range, choose, filters, update, onSchedule }: View) {
  const { t, locale } = usePage()
  const { area } = current
  const { domain: selected, point: pointKey, band, page } = filters
  const select = (domain: string) => update({ domain })
  const timeline = useRef<HTMLDivElement>(null)
  const series = useAreaIndex(range, page, current)
  useLayoutEffect(() => {
    function reveal() {
      const node = timeline.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      if (node?.parentElement)
        node.parentElement.scrollLeft =
          node.offsetLeft - node.parentElement.clientWidth / 2 + node.offsetWidth / 2
    }
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [series.data, current.id])
  const [delta, setDelta] = useState(true)
  const earlier = (row: AreaRecord) => row.area.observedAt < area.observedAt
  const previous = series.data?.entries.find(earlier)
  const atEnd = series.data?.entries.at(-1)?.id === current.id && page * documentPage < series.data.total
  const next = useAreaIndex(range, page + 1, current, '', atEnd && !previous)
  const competitors = useMemo(() => extractedCompetitors(body), [body])
  const allDomains = useMemo(() => [area.domain, ...competitors], [area.domain, competitors])
  const domain = allDomains.includes(selected) ? selected : area.domain
  const stats = areaStats(area, domain, band, body)
  if (!stats) return <Notice title={t('arAbsent')} />
  const point = stats.points.find((p) => p.key === pointKey) ?? stats.points[0]
  const halfway = (area.radiusM / 2).toLocaleString(locale)
  function chooseDate(id: string) {
    if (point) update({ point: point.key })
    choose(id)
  }
  const baseline = previous ?? (atEnd ? next.data?.entries.find(earlier) : undefined)
  const dayLabel = (at: number) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at)
  const history = (list: AreaRecord[]) => (
    <AreaHistory
      current={current}
      body={body}
      entries={list}
      domain={domain}
      band={band}
      point={point?.key}
      choose={chooseDate}
    />
  )
  return (
    <>
      <div className="ar-main">
        <div className="ar-tools">
          <div className="ar-current">
            <strong>{area.phrase}</strong>
            <span title={areaTime(area.observedAt, locale)}>
              {baseline && dayLabel(baseline.area.observedAt) + ' → '}
              {dayLabel(area.observedAt)}
            </span>
          </div>
          {baseline && (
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
              label={t('arDomain')}
              value={domain}
              change={select}
              options={allDomains.map((value) => ({ value, label: value }))}
            />
            <Select<Band>
              label={t('arBand')}
              value={band}
              change={(band) => update({ band })}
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
            <ResultPanel query={series}>
              {({ entries: dates, total }) => (
                <div className="ar-dates">
                  <div className="feature-row">
                    {(['arOlder', 'arNewer'] as const).map((label, i) => {
                      const index = dates.findIndex((row) => row.id === current.id)
                      const target = index < 0 ? undefined : dates[index + (i === 0 ? 1 : -1)]
                      return (
                        <Button
                          key={label}
                          icon={i === 0 ? 'left' : 'right'}
                          aria-label={t(label)}
                          disabled={!target}
                          onClick={() => {
                            if (target) chooseDate(target.id)
                          }}
                        />
                      )
                    })}
                  </div>
                  <div ref={timeline} className="ar-track">
                    {dates
                      .slice()
                      .reverse()
                      .map((row) => (
                        <Button
                          variant="ghost"
                          key={row.id}

                          title={areaTime(row.area.observedAt, locale)}
                          aria-label={
                            dayLabel(row.area.observedAt) + ' · ' + areaTime(row.area.observedAt, locale)
                          }
                          aria-pressed={row.id === current.id}
                          onClick={() => chooseDate(row.id)}
                        >
                          {dayLabel(row.area.observedAt)}
                        </Button>
                      ))}
                  </div>
                  {total > documentPage && (
                    <Pages
                      page={page}
                      total={total}
                      limit={documentPage}
                      change={(page) => update({ page })}
                    />
                  )}
                </div>
              )}
            </ResultPanel>
            <AreaMap
              delta={delta}
              previous={baseline}
              current={current}
              band={band}
              body={body}
              stats={stats}
              point={point}
              points={stats.points}
              domain={domain}
              choose={(point) => update({ point })}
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
          {areaTime(area.observedAt, locale)} · Google · {area.market.market} · {area.market.language} ·{' '}
          {t('arDepth', { n: area.depth })} · {t('source')} <bdi>{area.source}</bdi> {area.sourceVersion}
        </div>
      </div>
      {point && (
        <DomainComparison
          area={area}
          body={body}
          competitors={competitors}
          domain={domain}
          band={band}
          point={point.key}
          choose={select}
        />
      )}
      <ResultPanel query={series}>{(data) => history(data.entries)}</ResultPanel>
    </>
  )
}

type SetupModal =
  | { kind: 'new' }
  | { kind: 'edit'; schedule: AreaSchedule }
  | { kind: 'fromBody'; body: AreaMeasurement }

function Catalog({ range }: { range: Range }) {
  const { t, site, go, path, search, client } = usePage()
  const options = useSiteOptions()
  const canManage =
    site.canStart &&
    options.isSuccess &&
    options.data.workspaceId === site.workspaceId &&
    options.data.canManage
  const [page, show] = useState(1)
  const [importing, open] = useState(false)
  const [setup, setSetup] = useState<SetupModal | null>(null)
  const [filters, setFilters] = useState<Filters>({ domain: '', point: '', band: 'all', page: 1 })
  const [text, searchTerms] = useState('')
  const query = useAreaIndex(range, page, undefined, text)
  const id = search.areaDoc ?? query.data?.entries[0]?.id
  const record = useSiteQuery(
    ['area', id, range],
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
      const area = AreaInfo.parse(areaInfo(doc.body))
      const item = query.data?.entries.find((r) => r.id === key.data)
      if (item && (item.version !== doc.version || JSON.stringify(area) !== JSON.stringify(item.area)))
        throw new RequestError('conflict')
      return { current: { ...doc, area }, body: doc.body }
    },
    Boolean(id && query.isSuccess),
  )
  // Without a term in the period there is nothing to choose or search.
  const bare = query.data?.total === 0 && !text.trim() && page === 1 && !id
  // The empty state then carries the primary action.
  const vacant = query.isSuccess && !id && !text.trim()
  const choose: PickRecord = (areaDoc) => go(path, { ...search, areaDoc })
  return (
    <div className="stack ar-tracking">
      <PageHeader
        title={t('arTitle')}
        actions={
          site.canStart && (
            <div className="feature-row">
              {canManage && (
                <Button
                  variant={vacant ? 'plain' : 'primary'}
                  icon="clock"
                  title={t('arSetupNew')}
                  onClick={() => setSetup({ kind: 'new' })}
                >
                  {t('arPlan')}
                </Button>
              )}
              <Button variant="link" title={t('arImport')} icon="plus" onClick={() => open(true)}>
                {t('arImportShort')}
              </Button>
            </div>
          )
        }
      />
      {importing && site.canStart && (
        <AreaImport
          {...range}
          close={() => open(false)}
          saved={(value) => {
            open(false)
            show(1)
            choose(value)
          }}
        />
      )}
      {setup && canManage && (
        <AreaSetupDialog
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
                    {entries.map(({ area, id: key, areaTrend }) => (
                      <Button
                        variant="ghost"
                        key={key}
                        title={[
                          area.phrase,
                          area.market.location,
                          area.market.market,
                          area.market.language,
                          area.radiusM + ' m',
                          coordinateKey(area.center),
                          area.source,
                          area.sourceVersion,
                        ].join(' · ')}
                        aria-pressed={
                          key === id ||
                          Boolean(record.data && sameAreaScope(area, record.data.current.area))
                        }
                        onClick={() => {
                          setFilters({ ...filters, page: 1, point: '' })
                          choose(key)
                        }}
                      >
                        <strong>{area.phrase}</strong>
                        <small>
                          {area.market.location} ·{' '}
                          {t(area.market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')} · Top{' '}
                          {area.depth}
                        </small>
                        <KeywordTrend area={area} values={areaTrend} />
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
            {({ entries }) => (
              <>
                {!id ? (
                  text.trim() ? (
                    <Notice title={t('arNoTerms')} />
                  ) : (
                    <AreaEmpty
                      action={
                        canManage ? (
                          <Button
                            variant="primary"
                            icon="clock"
                            onClick={() => setSetup({ kind: 'new' })}
                          >
                            {t('arSetupNew')}
                          </Button>
                        ) : site.canStart ? (
                          <Button variant="primary" icon="plus" onClick={() => open(true)}>
                            {t('arImport')}
                          </Button>
                        ) : undefined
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
                          update={(next) => setFilters({ ...filters, ...next })}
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
                )}
              </>
            )}
          </ResultPanel>
        </div>
      </div>
      <AreaSchedules onEdit={(schedule) => setSetup({ kind: 'edit', schedule })} />
    </div>
  )
}

export function AreaTracking() {
  const { site, search } = usePage()
  const now = Date.now()
  const range = { from: day(periodStart(search.zeit ?? '30', now)), to: day(now) }
  return (
    <Catalog
      key={[site.workspaceId, site.accessRevision, range.from, range.to].join('/')}
      range={range}
    />
  )
}

// No area measurement in the period: the map and its result list as shape.
function AreaEmpty({ action }: { action: ReactNode }) {
  const { t } = usePage()
  const lock = useLocked(!action)
  return (
    <EmptyState
      state={action ? 'start' : 'locked'}
      backdrop={
        <GhostGrid columns="1.3fr 1fr">
          <GhostMap label={t('arTitle')} />
          <GhostTable
            label={t('esColPlace')}
            columns={[t('esColPlace'), t('esColPosition'), t('esColDomain')]}
            rows={9}
          />
        </GhostGrid>
      }
      title={t('arEmpty')}
      ask={lock.ask}
      action={action}
    />
  )
}
