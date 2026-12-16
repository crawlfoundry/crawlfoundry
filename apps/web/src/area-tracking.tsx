import { useMemo, useState } from 'react'
import { Button, Heading, Notice, Select } from '@crawlfoundry/ui'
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
import { areaStats, areaTime, extractedCompetitors, type AreaRecord, type Band } from './area-data.ts'
import { AreaImport } from './area-import.tsx'
import { AreaMap, AreaTotals } from './area-map.tsx'
import { AreaHistory, DomainComparison } from './area-history.tsx'
import { AreaSchedules, AreaSetupDialog } from './area-setup.tsx'
import { useSiteOptions } from './site-options.ts'

type Range = { from: string; to: string }
type PickRecord = (id: string | undefined) => void
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
const kind = 'areaMeasurement'
function useAreaIndex(range: Range, page: number, series?: AreaRecord, enabled = true) {
  const { site, client } = usePage()
  const input = { ...range, kind, page, domain: site.domain, areaSeries: series?.id } as const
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

function AreaPicker({
  entries,
  current,
  choose,
}: {
  entries: AreaRecord[]
  current: AreaRecord
  choose: PickRecord
}) {
  const { t, locale } = usePage()
  const rows = entries.some((row) => row.id === current.id) ? entries : [current, ...entries]
  const { area } = current
  const place = (a: AreaInfo) =>
    JSON.stringify([
      a.market.location,
      a.market.market,
      a.market.language,
      coordinateKey(a.center),
      a.radiusM,
    ])
  const nearby = rows.filter((row) => place(row.area) === place(area))
  const terms = nearby.filter((row) => row.area.phrase === area.phrase)
  const dates = terms.filter((row) => row.area.market.device === area.market.device)
  const areas = new Map(rows.map(({ area: a }) => [place(a), a]))
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'short',
    timeStyle: 'short',
    hour12: false,
    timeZone: 'UTC',
  })
  function pick(rows: AreaRecord[]) {
    const match =
      rows.find((r) => r.area.phrase === area.phrase && r.area.market.device === area.market.device) ??
      rows.find((r) => r.area.market.device === area.market.device) ??
      rows[0]
    if (match) choose(match.id)
  }
  return (
    <div className="ar-filters">
      <Select
        label={t('arArea')}
        value={place(area)}
        options={Array.from(areas, ([value, a]) => ({
          value,
          label:
            a.market.location +
            ' · ' +
            a.radiusM.toLocaleString(locale) +
            ' m' +
            (areas.size > 1
              ? ' · ' + a.market.market + ' · ' + a.market.language + ' · ' + coordinateKey(a.center)
              : ''),
        }))}
        change={(key) => pick(rows.filter((r) => place(r.area) === key))}
      />
      <Select
        label={t('keyword')}
        value={area.phrase}
        options={Array.from(new Set(nearby.map((r) => r.area.phrase)), (value) => ({
          value,
          label: value,
        }))}
        change={(phrase) => pick(nearby.filter((r) => r.area.phrase === phrase))}
      />
      <Select
        label={t('kwDevice')}
        value={area.market.device}
        options={Array.from(new Set(terms.map((r) => r.area.market.device)), (value) => ({
          value,
          label: t(value === 'mobile' ? 'kwMobile' : 'kwDesktop'),
        }))}
        change={(device) => pick(terms.filter((r) => r.area.market.device === device))}
      />
      <Select
        label={t('arObservation')}
        value={current.id}
        options={dates.map((r) => ({
          value: String(r.id),
          label: dates.some(
            (other) =>
              other.id !== r.id && date.format(other.area.observedAt) === date.format(r.area.observedAt),
          )
            ? [
                areaTime(r.area.observedAt, locale),
                r.area.source,
                r.area.sourceVersion,
                t('arDepth', { n: r.area.depth }),
              ].join(' · ')
            : date.format(r.area.observedAt),
        }))}
        change={choose}
      />
    </div>
  )
}

type Filters = { domain: string; point: string; band: Band; page: number }
type View = {
  current: AreaRecord
  body: AreaMeasurement
  entries: AreaRecord[]
  total: number
  range: Range
  choose: PickRecord
  filters: Filters
  update: (next: Partial<Filters>) => void
  onSchedule?: (() => void) | undefined
}
function Measurement({
  current,
  body,
  entries,
  total,
  range,
  choose,
  filters,
  update,
  onSchedule,
}: View) {
  const { t, locale } = usePage()
  const { area } = current
  const { domain: selected, point: pointKey, band, page } = filters
  const select = (domain: string) => update({ domain })
  const series = useAreaIndex(range, page, current, total > documentPage)
  const competitors = useMemo(() => extractedCompetitors(body), [body])
  const allDomains = useMemo(() => [area.domain, ...competitors], [area.domain, competitors])
  const domain = allDomains.includes(selected) ? selected : area.domain
  const stats = areaStats(area, domain, band, body)
  if (!stats) return <Notice title={t('arAbsent')} />
  const point = stats.points.find((p) => p.key === pointKey) ?? stats.points[0]
  const halfway = (area.radiusM / 2).toLocaleString(locale)
  const history = (list: AreaRecord[]) => (
    <AreaHistory
      current={current}
      body={body}
      entries={list}
      domain={domain}
      band={band}
      point={point?.key}
      choose={choose}
    />
  )
  return (
    <>
      <AreaPicker
        entries={entries}
        current={current}
        choose={(id) => {
          update({ page: 1 })
          choose(id)
        }}
      />
      <div className="feature-row split">
        <div className="feature-row ar-domain-filters">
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
        <div className="feature-row">
          {onSchedule && (
            <Button icon="clock" variant="link" onClick={onSchedule}>
              {t('arSetupFromCurrent')}
            </Button>
          )}
          <RemoveDocument record={current} done={() => choose(undefined)} />
        </div>
      </div>
      <div className="sub ar-caption">
        {areaTime(area.observedAt, locale)} · Google · {area.market.market} · {area.market.language} ·{' '}
        {t('arDepth', { n: area.depth })} · {t('source')} <bdi>{area.source}</bdi> {area.sourceVersion}
      </div>
      {point ? (
        <>
          <AreaTotals stats={stats} />
          <AreaMap
            body={body}
            stats={stats}
            point={point}
            points={stats.points}
            domain={domain}
            choose={(point) => update({ point })}
          />
          <DomainComparison
            area={area}
            body={body}
            competitors={competitors}
            domain={domain}
            band={band}
            point={point.key}
            choose={select}
          />
        </>
      ) : (
        <Notice title={t('arNoPoints')} />
      )}
      {total <= documentPage ? (
        history(entries.filter((row) => sameAreaScope(area, row.area)))
      ) : (
        <ResultPanel query={series}>
          {(data) => (
            <>
              {history(data.entries)}
              <Pages
                page={page}
                total={data.total}
                limit={documentPage}
                change={(page) => update({ page })}
              />
            </>
          )}
        </ResultPanel>
      )}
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
  const query = useAreaIndex(range, page)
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
  const choose: PickRecord = (areaDoc) => go(path, { ...search, areaDoc })
  return (
    <div className="stack ar-tracking">
      <Heading
        title={t('arTitle')}
        subtitle={t('arIntro')}
        actions={
          site.canStart && (
            <div className="feature-row">
              {canManage && (
                <Button icon="clock" onClick={() => setSetup({ kind: 'new' })}>
                  {t('arSetupNew')}
                </Button>
              )}
              <Button variant="primary" icon="plus" onClick={() => open(true)}>
                {t('arImport')}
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
      <ResultPanel query={query}>
        {({ entries, total }) => (
          <>
            {(total > documentPage || page > 1) && (
              <div className="feature-row split">
                <span className="sub">{t('arCatalog')}</span>
                <Pages
                  page={page}
                  total={total}
                  limit={documentPage}
                  change={(p) => {
                    show(p)
                    choose(undefined)
                  }}
                />
              </div>
            )}
            {!id ? (
              <Notice
                icon="target"
                title={t('arEmpty')}
                description={t(site.canStart ? 'arStart' : 'arReadOnly')}
              />
            ) : (
              <ResultPanel query={record}>
                {(snapshot) =>
                  snapshot ? (
                    <Measurement
                      {...snapshot}
                      filters={filters}
                      update={(next) => setFilters({ ...filters, ...next })}
                      entries={entries}
                      total={total}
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
