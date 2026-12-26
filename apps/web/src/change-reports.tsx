import { useState } from 'react'
import {
  Button,
  Check,
  DataTable,
  EmptyState,
  GhostKpis,
  GhostTable,
  Panel,
  SelectionBar,
  type Column,
} from '@crawlfoundry/ui'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { ChangeReport, ChangeReports as Reports } from '@crawlfoundry/contracts/change-reports'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import type { AnyTask } from '@crawlfoundry/contracts/task-work'
import { Kpi } from './action-impact.tsx'
import { openAtGoogle, useGoogleCheck } from './change-report-check.ts'
import { ChangeDialog, ReportDialog } from './change-report-dialogs.tsx'
import { ChangeSteps } from './change-report-steps.tsx'
import { displayDate, usePage } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import { ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import { useSource } from './overview-sources.ts'
import { SourcePicker } from './source-picker.tsx'
import { taskTitle } from './task-card.tsx'

const chips = ['report', 'google'] as const
type Chip = (typeof chips)[number]
const waits = (change: ChangeReport, at: Chip) =>
  at === 'report' ? change.counts.open > 0 : change.google !== 'indexed'
const openPages = (changes: ChangeReport[]) =>
  changes.flatMap(({ pages }) => pages.filter(openAtGoogle).map(({ path }) => path))

// Every change of the last weeks on its way: live, reported, in the Google index, measured.
export function ChangeReports({ tasks }: { tasks: AnyTask[] }) {
  const { t, client } = usePage()
  const query = useSiteQuery(['change-reports'], (signal) => client.changeReports(signal))
  const titles = new Map(tasks.map((task) => [task.packageId, taskTitle(t, task).title]))
  return (
    <ResultPanel query={query}>
      {(data) =>
        data.changes.length ? (
          <Changes
            data={data}
            title={(change) => titles.get(change.id) ?? change.pages[0]?.path ?? t('acTask')}
          />
        ) : (
          <NothingLive />
        )
      }
    </ResultPanel>
  )
}

function NothingLive() {
  const { t, site, openSite } = usePage()
  return (
    <EmptyState
      state="empty"
      title={t('cwEmpty')}
      note={t('cwEmptyHint')}
      action={
        <Button variant="primary" onClick={() => openSite(site, '/action', { action: 'plan' })}>
          {t('cwPlan')}
        </Button>
      }
      backdrop={
        <>
          <GhostKpis labels={[t('cwLive'), t('cwOpen'), t('cwArrived'), t('acClicksChanged')]} />
          <GhostTable
            label={t('cwTitle')}
            columns={[t('cwChange'), t('cwWay'), t('cwDaily'), t('cwEffect')]}
          />
        </>
      }
    />
  )
}

function Summary({ data: { summary, google } }: { data: Reports }) {
  const { t, locale } = usePage()
  const { open, openChanges, arrived, arrivalDays, unchecked, measured, clicks } = summary
  const n = (value: number) => value.toLocaleString(locale)
  const gain = clicks?.before ? clicks.after / clicks.before - 1 : null
  function arrival() {
    if (!google) return t('cwNotConnected')
    if (unchecked) return t('cwUnchecked', { count: n(unchecked) })
    if (!arrivalDays) return null
    const { from, to } = arrivalDays
    if (!to) return t('cwAfterSame')
    if (from === to) return t('cwAfterDays', { count: to })
    return from ? t('cwAfterSpan', { from, to }) : t('cwAfterWithin', { count: to })
  }
  return (
    <div className="panel ac-kpis">
      <Kpi
        label={t('cwLive')}
        value={n(summary.changes)}
        note={t('cwPages', { count: summary.pages })}
      />
      <Kpi
        label={t('cwOpen')}
        value={n(open)}
        tone={open ? 'warn' : 'good'}
        noteTone="quiet"
        note={open ? t('cwOpenIn', { count: open, changes: openChanges }) : t('cwAllReported')}
      />
      <Kpi
        label={t('cwArrived')}
        value={google ? t('cwArrivedOf', { count: n(arrived), of: n(summary.changes) }) : '—'}
        note={arrival()}
      />
      <Kpi
        label={t('acClicksChanged')}
        value={
          gain === null
            ? '—'
            : gain.toLocaleString(locale, {
                ...{ style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 0 },
              })
        }
        tone={gain === null ? 'quiet' : gain >= 0 ? 'good' : 'bad'}
        noteTone="quiet"
        note={t('cwMeasured', { count: measured })}
      />
    </div>
  )
}

function Effect({ impact: { state, change } }: { impact: ChangeReport['impact'] }) {
  const { t, locale } = usePage()
  if (change === null) return <span className="sub">–</span>
  const flat = Math.abs(change) < 0.005
  const text = change.toLocaleString(locale, {
    ...{ style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 0 },
  })
  return (
    <span className="cw-effect">
      <span
        className={'ca-delta ' + (flat ? 'flat' : change > 0 ? 'up' : 'down')}
        title={t('cwAgainst')}
      >
        <b>{text}</b>
      </span>
      {state === 'measuring' && <small>{t('cwSoFar')}</small>}
    </span>
  )
}

type Shown =
  | { kind: 'report'; ids: PackageId[] }
  | { kind: 'change'; id: PackageId }
  | { kind: 'connect'; state: SourceState }
function Changes({ data, title }: { data: Reports; title: (change: ChangeReport) => string }) {
  const { t, locale, search, site, openSite } = usePage()
  const [picked, pick] = useState<PackageId[]>([])
  const [shown, show] = useState<Shown>()
  const [toast, setToast] = useState<Toast>()
  const say = (text: string) => setToast({ text })
  const google = useGoogleCheck(data.google, say)
  const console_ = useSource('googleSearch').data
  const { changes, mayReport } = data
  const connected = !!data.google
  const mayCheck = data.google?.mayCheck === true
  const n = (value: number) => value.toLocaleString(locale)
  const filter = search.cwShow
  const rows = filter ? changes.filter((change) => waits(change, filter)) : changes
  const ids = rows.map(({ id }) => id)
  const chosen = changes.filter(({ id }) => picked.includes(id))
  const reportable = (some: ChangeReport[]) =>
    mayReport ? some.filter(({ counts }) => counts.open) : []
  const report = (some: ChangeReport[]) => {
    const open = reportable(some)
    return open.length ? () => show({ kind: 'report', ids: open.map(({ id }) => id) }) : undefined
  }
  const asked = openPages(changes)
  const opened = shown?.kind === 'change' ? changes.find(({ id }) => id === shown.id) : undefined
  const reported = shown?.kind === 'report' ? changes.filter(({ id }) => shown.ids.includes(id)) : []
  const columns: Column<ChangeReport>[] = [
    {
      id: 'select',
      title: t('cwPickAll'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('cwPickAll')}
          checked={ids.length > 0 && ids.every((id) => picked.includes(id))}
          change={(on) =>
            pick(on ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)))
          }
        />
      ),
      display: (change) => (
        <Check
          hiddenLabel
          label={t('cwPick', { name: title(change) })}
          checked={picked.includes(change.id)}
          change={(on) => pick(on ? [...picked, change.id] : picked.filter((id) => id !== change.id))}
        />
      ),
    },
    {
      id: 'change',
      title: t('cwChange'),
      mobile: true,
      sort: title,
      display: (change) => (
        <div className="cw-name">
          <Button variant="link" onClick={() => show({ kind: 'change', id: change.id })}>
            {title(change)}
          </Button>
          <small>
            {change.pages.length === 1
              ? change.pages[0]?.path
              : t('cwPages', { count: change.pages.length })}
          </small>
        </div>
      ),
    },
    {
      id: 'way',
      title: t('cwWay'),
      mobile: true,
      sort: ({ liveAt }) => liveAt,
      display: (change) => {
        const open = openPages([change])
        return (
          <ChangeSteps
            change={change}
            act={{
              ...{ busy: google.busy, connected, report: report([change]) },
              check: mayCheck && open.length ? () => google.check(open) : undefined,
            }}
          />
        )
      },
    },
    {
      id: 'daily',
      title: t('cwDaily'),
      numeric: true,
      mobile: true,
      sort: ({ impact }) => impact.after ?? -1,
      display: ({ impact: { before, after } }) =>
        before === null || after === null ? (
          <span className="sub">–</span>
        ) : (
          <span className="cw-daily">
            {n(before)} → <b>{n(after)}</b>
          </span>
        ),
    },
    {
      id: 'effect',
      title: t('cwEffect'),
      numeric: true,
      mobile: true,
      sort: ({ impact }) => impact.change ?? -2,
      display: ({ impact }) => <Effect impact={impact} />,
    },
  ]
  const clear = () => pick([])
  const free = data.google ? Math.max(0, data.google.limit - data.google.used) : 0
  return (
    <div className="stack cw">
      <Summary data={data} />
      <Panel
        className="cw-table"
        title={t('cwTitle')}
        tools={
          <div className="feature-row">
            {mayCheck ? (
              <Button
                icon={google.pending ? 'loading' : 'refresh'}
                disabled={google.pending || !asked.length}
                title={t('cwCheckHint', { count: asked.length, left: n(free) })}
                onClick={() => google.check(asked)}
              >
                {t('cwCheckLong')}
              </Button>
            ) : (
              !connected &&
              console_?.canManage &&
              console_.providers.length > 0 && (
                <Button icon="link" onClick={() => show({ kind: 'connect', state: console_ })}>
                  {t('cwConnect')}
                </Button>
              )
            )}
            {mayReport && data.summary.open > 0 && (
              <Button variant="primary" icon="globe" onClick={report(changes)}>
                {t('cwReportPages', { count: data.summary.open })}
              </Button>
            )}
          </div>
        }
      >
        <div className="table-filter-row" role="group" aria-label={t('cwTitle')}>
          <span className="table-quick">
            {([undefined, ...chips] as const).map((id) => (
              <Button
                key={id ?? 'all'}
                variant="ghost"
                className="table-chip"
                aria-pressed={filter === id}
                onClick={() => openSite(site, '/action', { action: 'meldungen', cwShow: id })}
              >
                {t(`cwShow_${id ?? 'all'}`)}{' '}
                <b>{n(id ? changes.filter((change) => waits(change, id)).length : changes.length)}</b>
              </Button>
            ))}
          </span>
        </div>
        {google.problem}
        <DataTable
          caption={t('cwTitle')}
          rows={rows}
          columns={columns}
          identify={({ id }) => id}
          empty={<p className="cw-none">{t('cwNoMatch')}</p>}
        />
      </Panel>
      <p className="sub ac-foot">
        {[
          t('cwFoot', { date: displayDate(data.at, locale) }),
          ...(data.google
            ? [t('cwFootQuota', { limit: n(data.google.limit), used: n(data.google.used) })]
            : []),
          t('cwFootCause'),
        ].join(' ')}
      </p>
      {picked.length > 0 && !shown && (
        <SelectionBar
          label={t('csSelection')}
          count={t('csPicked', { count: chosen.length })}
          actions={[
            ...(report(chosen)
              ? [
                  {
                    id: 'report',
                    label: t('cwReport'),
                    short: t('cwReport'),
                    icon: 'globe' as const,
                    priority: 1,
                    run: () => report(chosen)?.(),
                  },
                ]
              : []),
            ...(mayCheck
              ? [
                  {
                    id: 'check',
                    label: t('cwCheckLong'),
                    short: t('cwCheckLong'),
                    icon: 'refresh' as const,
                    priority: 2,
                    disabled: !openPages(chosen).length,
                    busy: google.pending,
                    run: () => google.check(openPages(chosen), clear),
                  },
                ]
              : []),
          ]}
          close={clear}
          closeLabel={t('csPickNone')}
          moreLabel={t('more')}
        />
      )}
      {opened && (
        <ChangeDialog
          change={opened}
          title={title(opened)}
          google={google}
          connected={connected}
          mayCheck={mayCheck}
          report={report([opened])}
          close={() => show(undefined)}
        />
      )}
      {shown?.kind === 'report' && (
        <ReportDialog
          changes={reported}
          say={(text) => {
            say(text)
            clear()
          }}
          close={() => show(undefined)}
        />
      )}
      {shown?.kind === 'connect' && (
        <SourcePicker
          state={shown.state}
          close={() => show(undefined)}
          complete={() => show(undefined)}
        />
      )}
      {toast && <ToastLine toast={toast} close={() => setToast(undefined)} />}
    </div>
  )
}
