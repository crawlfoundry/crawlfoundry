import { useEffect, useState } from 'react'
import {
  Button,
  DataTable,
  EmptyState,
  Field,
  GhostGrid,
  GhostList,
  GhostTable,
  Icon,
  MoveChart,
  Notice,
  Pager,
  Panel,
  PickBar,
  PickList,
  PickTiles,
  RoundBar,
  Select,
  CardEmpty,
  type Column,
} from '@crawlfoundry/ui'
import {
  IndexAge,
  IndexMove,
  IndexStatus,
  type IndexPage,
  type IndexState,
  type IndexStatusFilter,
  type IndexWatch,
} from '@crawlfoundry/contracts/index-monitor'
import type { Connection, SourceState } from '@crawlfoundry/contracts/sources'
import { useWorkspaceSchedules } from './automation-api.ts'
import { AutomationModal } from './automation-modal.tsx'
import { usePage, type Search } from './context.ts'
import { exportRows } from './delimited.ts'
import { useCommand, ResultPanel } from './feature-state.tsx'
import { GooglePicker } from './google-picker.tsx'
import { SitemapReport } from './google-index.tsx'
import { inspectionSource } from './google-index-history.tsx'
import { CheckDialog, PageDialog, StartDialog } from './index-monitor-dialogs.tsx'
import { useIndexCommands, useIndexPages, useIndexState } from './index-monitor-api.ts'
import { covered, legend, matching, pageQuery, readFilter } from './index-monitor-parts.ts'
import { shortDay, StatusText, useAgo } from './index-monitor-text.tsx'
import { pagerText } from './overview-pager.ts'
import { useSource } from './overview-sources.ts'
import { useInspectionDraft } from './search-audit-inspection.ts'

// Changes of the view stay in the address. A filter is a step for Back, typing is not.
function useView() {
  const { go, search } = usePage()
  return {
    search,
    filter: readFilter(search),
    set: (next: Partial<Search>, replace = false) =>
      go('/audit', { ...search, page: undefined, ...next }, replace),
  }
}
const cleared = { status: undefined, ixMove: undefined, ixAge: undefined, ixText: undefined } as const
// The table stands far below the filters on a phone. A new filter leads there.
const reveal = () => {
  if (window.matchMedia('(max-width: 760px)').matches)
    requestAnimationFrame(() =>
      document.querySelector('.ix-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    )
}

function Coverage({ watch }: { watch: IndexWatch }) {
  const { t, locale } = usePage()
  const { filter, set } = useView()
  const n = (value: number) => value.toLocaleString(locale)
  const rows = legend(watch, filter.move)
  const pick = (status: IndexStatus) => {
    const off = filter.status === status
    set({ status: off ? undefined : status })
    if (!off) reveal()
  }
  const named = rows.map((row) => ({
    id: row.status,
    label: t(`ixStatus_${row.status}`),
    value: n(row.count),
    count: row.count,
    of: filter.move && t('ixOf', { count: n(row.all) }),
  }))
  return (
    <Panel title={t('ixIndexTitle')}>
      <div className="ix-card">
        <div className="ix-total">
          <strong>{n(matching(watch.statuses, 'indexed'))}</strong>
          <span className="sub">{t('ixIndexOf', { count: watch.checked })}</span>
        </div>
        <PickBar
          parts={named.map((row, i) => ({
            ...row,
            value: n(rows[i]?.all ?? 0),
            count: rows[i]?.all ?? 0,
          }))}
          active={covered(filter.status)}
          pick={pick}
        />
        <PickList
          label={t('ixStatus')}
          items={named}
          active={IndexStatus.safeParse(filter.status).data}
          pick={pick}
        />
      </div>
    </Panel>
  )
}

function Progress({
  watch,
  source,
  state,
  check,
}: {
  watch: IndexWatch
  source: Connection
  state: SourceState
  check: () => void
}) {
  const { t, locale } = usePage()
  const { command } = useIndexCommands()
  const { run, pending, problem } = useCommand(source.id)
  const [connecting, connect] = useState(false)
  const n = (value: number) => value.toLocaleString(locale)
  const { pause, round, quota } = watch
  const send = (action: 'pause' | 'resume') =>
    run(
      () => command({ source: source.id, action }),
      () => undefined,
    )
  return (
    <Panel
      title={t('ixProgress')}
      tools={
        <div className="feature-row">
          {!pause && (
            <Button variant="ghost" disabled={pending} onClick={() => send('pause')}>
              {t('ixPause')}
            </Button>
          )}
          {(!pause || pause === 'user') && (
            <Button icon="search" onClick={check}>
              {t('ixCheck')}
            </Button>
          )}
        </div>
      }
    >
      <div className="ix-card">
        {problem}
        {pause ? (
          <div className="ix-stopped" role="status">
            <Icon name="warning" />
            <div>
              <strong>{t(`ixPaused_${pause}`)}</strong>
              <p className="sub">{t('ixPausedNote')}</p>
            </div>
            {pause === 'user' || pause === 'property' ? (
              <Button variant="primary" disabled={pending} onClick={() => send('resume')}>
                {t('ixResume')}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => connect(true)}>
                {t('ixReconnect')}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="ix-progress">
              <div className="ix-line">
                <span>{t(round.first ? 'ixFirstRound' : 'ixNextRound', { days: n(round.days) })}</span>
                <strong>{t('ixDone', { done: n(round.done), total: n(watch.pages) })}</strong>
              </div>
              <RoundBar label={t('ixProgress')} done={round.done} total={watch.pages} />
              <div className="ix-line sub">
                <span>{round.endsAt && t('ixEnds', { date: shortDay(round.endsAt, locale) })}</span>
                <span>{t('ixToday', { used: n(quota.used), limit: n(quota.limit) })}</span>
              </div>
            </div>
            <p className="sub">{t('ixHint', { limit: n(quota.limit) })}</p>
          </>
        )}
      </div>
      {connecting && (
        <GooglePicker
          provider="gsc"
          state={state}
          close={() => connect(false)}
          complete={() => connect(false)}
        />
      )}
    </Panel>
  )
}

// One schedule per website evaluates the stored checks. The dialog of the schedules edits it.
function Alert() {
  const { t, site, data } = usePage()
  const [open, show] = useState(false)
  const query = useWorkspaceSchedules(site.workspaceId, !!data.identity.session)
  const existing = query.data?.items.find((row) => row.toolKind === 'index')?.automationSchedule
  const rule = existing?.rules.find((row) => row.event === 'threshold_reached' && row.enabled)
  return (
    <>
      <Button
        variant="ghost"
        icon="bell"
        disabled={!site.canStart || !query.data}
        onClick={() => show(true)}
      >
        {existing?.state === 'active' && rule
          ? t('ixAlertOn', { count: rule.threshold?.value ?? 1 })
          : t(existing ? 'ixAlertOff' : 'ixAlertSet')}
      </Button>
      {open && (
        <AutomationModal
          workspaceId={site.workspaceId}
          domain={site.domain}
          toolKind="index"
          existing={existing ?? null}
          close={() => show(false)}
        />
      )}
    </>
  )
}

function Moves({ watch }: { watch: IndexWatch }) {
  const { t, locale } = usePage()
  const { filter, set } = useView()
  const n = (value: number) => value.toLocaleString(locale)
  const total = (move: IndexMove) => matching(watch.moves[move], undefined)
  const first = watch.days[0]
  const none = !IndexMove.options.some(total) && !watch.days.some((day) => day.gained || day.dropped)
  return (
    <Panel title={t('ixMoves')} tools={<Alert />}>
      <div className="ix-card">
        {none || !first ? (
          <CardEmpty shape="bars" text={t('ixMovesNone')} />
        ) : (
          <>
            <PickTiles
              label={t('ixMoves')}
              active={filter.move}
              items={IndexMove.options.map((id) => {
                const count = matching(watch.moves[id], filter.status)
                return {
                  id,
                  count,
                  label: t(`ixMove_${id}`),
                  value: n(count),
                  of: filter.status && t('ixOf', { count: n(total(id)) }),
                }
              })}
              pick={(move) => {
                const off = filter.move === move
                set({ ixMove: off ? undefined : move, ixSort: undefined })
                if (!off) reveal()
              }}
            />
            <MoveChart
              label={t('ixTrend', {
                days: watch.days.length,
                gained: n(watch.days.reduce((sum, day) => sum + day.gained, 0)),
                dropped: n(watch.days.reduce((sum, day) => sum + day.dropped, 0)),
              })}
              from={shortDay(Date.parse(first.day), locale)}
              to={t('ixTodayAxis')}
              days={watch.days.map((day) => ({
                key: day.day,
                up: day.gained,
                down: day.dropped,
                title: t('ixTrendDay', {
                  day: shortDay(Date.parse(day.day), locale),
                  gained: n(day.gained),
                  dropped: n(day.dropped),
                }),
              }))}
            />
          </>
        )}
      </div>
    </Panel>
  )
}

// Typing filters after a short pause and replaces the address instead of adding steps.
function SearchField() {
  const { t } = usePage()
  const { search, set } = useView()
  const stored = search.ixText ?? ''
  const [text, type] = useState({ from: stored, value: stored })
  const value = text.from === stored ? text.value : stored
  useEffect(() => {
    if (value === stored) return
    const timer = setTimeout(() => set({ ixText: value.trim() || undefined }, true), 300)
    return () => clearTimeout(timer)
  })
  return (
    <Field
      label={t('ixSearch')}
      value={value}
      maxLength={200}
      change={(next) => type({ from: stored, value: next })}
    />
  )
}

function Pages({ source, open }: { source: Connection; open: (page: number) => void }) {
  const { t, locale, site } = usePage()
  const { search, filter, set } = useView()
  const ago = useAgo()
  const { rows: load } = useIndexCommands()
  const query = pageQuery(source.id, search)
  const list = useIndexPages(query)
  const { run, pending, problem } = useCommand(JSON.stringify([source.id, filter]))
  const n = (value: number) => value.toLocaleString(locale)
  const moved = filter.move !== undefined
  const filtered = Object.keys(filter).length > 0
  const status = (row: IndexPage) => <StatusText row={row} moved={moved} />
  const clicks: Column<IndexPage> = {
    id: 'clicks',
    title: t('ixClicks'),
    numeric: true,
    sort: (row) => row.clicks,
    display: (row) => n(row.clicks),
  }
  const columns: Column<IndexPage>[] = [
    {
      id: 'path',
      title: t('ixPage'),
      mobile: true,
      sort: (row) => row.path,
      display: (row) => (
        <Button variant="link" onClick={() => open(row.id)}>
          <bdi>{row.path}</bdi>
        </Button>
      ),
    },
    { id: 'status', title: t(moved ? 'ixStatusNow' : 'ixStatus'), mobile: true, display: status },
    ...(moved
      ? ([
          {
            id: 'before',
            title: t('ixBefore'),
            display: (row) => (row.move ? t(`ixStatus_${row.move.was}`) : '–'),
          },
          {
            id: 'since',
            title: t('ixSince'),
            numeric: true,
            sort: (row) => row.move?.at ?? 0,
            display: (row) => (row.move ? shortDay(row.move.at, locale) : '–'),
          },
          clicks,
        ] satisfies Column<IndexPage>[])
      : ([
          clicks,
          {
            id: 'crawled',
            title: t('ixCrawled'),
            numeric: true,
            display: (row) => (row.crawledAt ? ago(row.crawledAt) : '–'),
          },
          {
            id: 'checked',
            title: t('ixChecked'),
            numeric: true,
            sort: (row) => row.checkedAt ?? 0,
            display: (row) => (row.checkedAt ? ago(row.checkedAt) : t('ixNotYet')),
          },
        ] satisfies Column<IndexPage>[])),
  ]
  const day = (at: number | null | undefined) => (at ? new Date(at).toISOString() : null)
  const download = () =>
    run(
      () => load(source.id, filter),
      (rows) =>
        exportRows(site.domain + '-google-index', [
          [
            'URL',
            t('ixStatus'),
            t('ixMoves'),
            t('ixBefore'),
            t('ixSince'),
            t('ixClicks'),
            t('ixImpressions'),
            t('ixCrawled'),
            t('ixChecked'),
          ],
          ...rows.map((row) => [
            (site.origin ?? 'https://' + site.domain) + row.path,
            t(`ixStatus_${row.status ?? 'unchecked'}`),
            row.move && t(`ixMove_${row.move.kind}`),
            row.move && t(`ixStatus_${row.move.was}`),
            day(row.move?.at),
            row.clicks,
            row.impressions,
            day(row.crawledAt),
            day(row.checkedAt),
          ]),
        ]),
    )
  const statuses: IndexStatusFilter[] = ['excluded', ...IndexStatus.options, 'unchecked']
  return (
    <Panel className="ix-table">
      <div className="toolbar">
        <SearchField />
        <Select
          label={t('ixStatus')}
          value={filter.status ?? 'all'}
          options={[
            { value: 'all', label: t('ixAnyStatus') },
            ...statuses.map((id) => ({ value: id, label: t(`ixStatus_${id}`) })),
          ]}
          change={(id) => set({ status: id === 'all' ? undefined : id })}
        />
        <Select
          label={t('ixMoves')}
          value={filter.move ?? 'all'}
          options={[
            { value: 'all', label: t('ixAnyMove') },
            ...IndexMove.options.map((id) => ({ value: id, label: t(`ixMove_${id}`) })),
          ]}
          change={(id) => set({ ixMove: id === 'all' ? undefined : id, ixSort: undefined })}
        />
        <Select
          label={t('ixAge')}
          value={filter.age ?? 'all'}
          options={[
            { value: 'all', label: t('ixAnyAge') },
            ...IndexAge.options.map((id) => ({ value: id, label: t(`ixAge_${id}`) })),
          ]}
          change={(id) => set({ ixAge: id === 'all' ? undefined : id })}
        />
        {filtered && (
          <Button variant="ghost" icon="close" onClick={() => set(cleared)}>
            {t('ixClear')}
          </Button>
        )}
        <span className="count" role="status">
          {list.data && t('ixPages', { count: list.data.total })}
        </span>
        <Button
          icon={pending ? 'loading' : 'download'}
          disabled={pending || !list.data?.total}
          onClick={download}
        >
          {t('ixExport')}
        </Button>
      </div>
      {problem}
      <ResultPanel query={list}>
        {(data) => (
          <>
            <DataTable
              caption={t('ixAnyMove')}
              rows={data.rows}
              identify={(row) => String(row.id)}
              columns={columns}
              serverSort={{
                column: query.sort,
                descending: query.descending,
                change: (id, descending) => set({ ixSort: (descending ? '-' : '') + id }),
              }}
              empty={
                <div className="ix-none">
                  <strong>{t('ixNoMatch')}</strong>
                  {filtered && <Button onClick={() => set(cleared)}>{t('ixClear')}</Button>}
                </div>
              }
            />
            {data.total > 25 && (
              <Pager
                page={data.page}
                pageSize={query.size}
                total={data.total}
                text={pagerText(t, locale)}
                change={({ page, pageSize }) =>
                  set({
                    page: page > 1 ? page : undefined,
                    ixSize: pageSize === 50 ? '50' : pageSize === 100 ? '100' : undefined,
                  })
                }
              />
            )}
          </>
        )}
      </ResultPanel>
    </Panel>
  )
}

function Start({ offer, open }: { offer: IndexState['offer']; open: () => void }) {
  const { t } = usePage()
  const ready = !!offer?.pages
  return (
    <EmptyState
      state={ready ? 'start' : 'empty'}
      title={t('ixStartTitle')}
      note={ready ? undefined : t('ixStartNoPages')}
      action={
        ready ? (
          <Button variant="primary" onClick={open}>
            {t('ixStart')}
          </Button>
        ) : undefined
      }
      fine={ready ? t('ixStartFree') : undefined}
      backdrop={
        <>
          <GhostGrid columns="1fr 1fr">
            <GhostList label={t('ixIndexTitle')} rows={6} />
            <GhostList label={t('ixMoves')} rows={6} />
          </GhostGrid>
          <GhostTable
            label={t('ixAnyMove')}
            columns={[t('ixPage'), t('ixStatus'), t('ixClicks'), t('ixChecked')]}
          />
        </>
      }
    />
  )
}

// The offer stays with its dialog: the answer to the start no longer carries one.
type Open =
  | { kind: 'start'; offer: NonNullable<IndexState['offer']> }
  | { kind: 'check' }
  | { kind: 'page'; page: number }
function Monitor({ source, state }: { source: Connection; state: SourceState }) {
  const { t, search, go } = usePage()
  const draft = useInspectionDraft()
  const query = useIndexState(source.id)
  // Other areas hand over addresses for an immediate check.
  const handed = draft.initial(source)
  const [open, show] = useState<Open | undefined>(handed ? { kind: 'check' } : undefined)
  const [alertFailed, warn] = useState(false)
  const close = () => {
    show(undefined)
    if (search.entry || search.term) go('/audit', { ...search, entry: undefined, term: undefined }, true)
  }
  return (
    <ResultPanel query={query}>
      {({ watch, offer }) => (
        <>
          {alertFailed && <Notice tone="amber" icon="warning" title={t('ixAlertFailed')} />}
          {watch ? (
            <div className="stack ix">
              <div className="ix-top">
                <Coverage watch={watch} />
                <div className="ix-side">
                  <Progress
                    watch={watch}
                    source={source}
                    state={state}
                    check={() => show({ kind: 'check' })}
                  />
                  <Moves watch={watch} />
                </div>
              </div>
              <Pages source={source} open={(page) => show({ kind: 'page', page })} />
            </div>
          ) : (
            <Start offer={offer} open={() => offer && show({ kind: 'start', offer })} />
          )}
          {open?.kind === 'start' && (
            <StartDialog source={source} offer={open.offer} close={close} failed={() => warn(true)} />
          )}
          {open?.kind === 'check' && (
            <CheckDialog source={source} initial={handed ?? ''} close={close} />
          )}
          {open?.kind === 'page' && (
            <PageDialog
              source={source}
              page={open.page}
              paused={!!watch?.pause && watch.pause !== 'user'}
              close={close}
            />
          )}
        </>
      )}
    </ResultPanel>
  )
}

export function AuditGoogleIndex() {
  const { t, search } = usePage()
  const query = useSource('googleSearch')
  return (
    <ResultPanel query={query}>
      {(state) => {
        const source = inspectionSource(state)
        return (
          <>
            {source ? (
              <Monitor key={source.id + (search.entry ?? '')} source={source} state={state} />
            ) : (
              <Notice tone="amber" icon="warning" title={t('giPickAccess')} />
            )}
            <SitemapReport state={state} />
          </>
        )
      }}
    </ResultPanel>
  )
}
