import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AutomationSchedule, AutomationToolKind } from '@crawlfoundry/contracts/automation'
import {
  Button,
  Dialog,
  Field,
  HeadRoom,
  Icon,
  Notice,
  PageHeader,
  Panel,
  Table,
  ToolButton,
} from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import {
  automationApi,
  managesSite,
  plansTool,
  runsTool,
  siteAccess,
  useAutomationCalendar,
  useAutomationPolicy,
  useWorkspaceSchedules,
} from './automation-api.ts'
import {
  PauseGlyph,
  RunStatusBadge,
  euroCents,
  formatRhythm,
  formatScope,
  formatTotal,
  nextSlots,
  runReason,
  AutoMeter,
} from './automation-helpers.tsx'
import { limitText } from './automation-alert-text.ts'
import { AutomationModal } from './automation-modal.tsx'
import { DeviceToggle } from './audit-devices.tsx'
import { useAuditTabs } from './audit-tabs.ts'
import { usePage } from './context.ts'
import { useCrumb } from './page-path.ts'
import { AuditExport } from './audit-export.tsx'
import { AuditMain, RunPicker } from './first-audit-crawl.tsx'
import { useStartState } from './start.tsx'

// The schedule of an area is a page below it. Its name stands in the path, the area before it
// leads back.
export function useSchedulePlace(area: string, title: ReactNode = area) {
  const { search, path, t } = usePage()
  const crumb = useCrumb()
  return search.ansicht === 'automation'
    ? { title: t('autoTitle'), trail: [crumb(area, path, { ...search, ansicht: undefined })] }
    : { title }
}

export function AutomationHeadControl({
  tool,
  activeView = false,
}: {
  tool: AutomationToolKind
  activeView?: boolean
}) {
  const { site, data, search, locale, go, path, t } = usePage()
  const [modalOpen, setModalOpen] = useState(false)

  const listQuery = useWorkspaceSchedules(site.workspaceId, !!data.identity.session)
  const items = (listQuery.data?.items ?? []).filter((s) => s.toolKind === tool)
  const hasSchedule = items.length > 0
  const activeSchedule = items.find((s) => s.state === 'active') ?? items[0]
  const hasActive = items.some((s) => s.state === 'active')
  const isViewOpen = activeView || search.ansicht === 'automation'
  // A scheduled report needs its report. Without one there is nothing to set up here.
  const needsReport = tool === 'reports' && !hasSchedule

  const labelText = activeSchedule?.automationSchedule
    ? (formatRhythm(activeSchedule.automationSchedule.rhythm, locale).split(' · ')[0] ??
      t('autoSetupSchedule'))
    : t('autoSetupSchedule')

  function handleClick() {
    if (hasSchedule) {
      go(path, { ...search, ansicht: 'automation' })
    } else {
      setModalOpen(true)
    }
  }

  if (needsReport) return null
  return (
    <>
      <ToolButton
        icon="clock"
        className="auto-ctl"
        label={`${t('autoTitle')}: ${labelText}`}
        hint={labelText}
        aria-pressed={isViewOpen}
        onClick={handleClick}
      >
        {hasSchedule && <span className={'auto-ctl-dot' + (!hasActive ? ' is-paused' : '')} />}
      </ToolButton>
      {modalOpen && (
        <AutomationModal
          workspaceId={site.workspaceId}
          domain={site.domain}
          toolKind={tool}
          close={() => setModalOpen(false)}
          saved={() => go(path, { ...search, ansicht: 'automation' })}
        />
      )}
    </>
  )
}

// The installation operator sets the monthly Site Audit runs per website and organization.
function PolicyDialog({ close, saved }: { close: () => void; saved: () => void }) {
  const { data, t } = usePage()
  const qc = useQueryClient()
  const policy = useAutomationPolicy()
  const current = policy.data
  const [site, setSite] = useState<string | null>(null)
  const [account, setAccount] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const siteValue = site ?? String(current?.siteRuns ?? '')
  const accountValue = account ?? String(current?.accountRuns ?? '')
  const siteRuns = Number.parseInt(siteValue, 10)
  const accountRuns = Number.parseInt(accountValue, 10)
  const valid =
    Number.isInteger(siteRuns) &&
    Number.isInteger(accountRuns) &&
    siteRuns >= 1 &&
    siteRuns <= 1000 &&
    accountRuns >= siteRuns &&
    accountRuns <= 100000
  async function save() {
    if (!current || !valid) return
    setPending(true)
    setProblem(null)
    try {
      await automationApi.savePolicy(data.identity.session, {
        version: current.version,
        siteRuns,
        accountRuns,
      })
      await qc.invalidateQueries({ queryKey: ['automation-policy'] })
      await qc.invalidateQueries({ queryKey: ['automation-schedules'] })
      saved()
      close()
    } catch (err) {
      setProblem(t(errorLabel(err)))
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog title={t('autoPolicyTitle')} close={close} closeLabel={t('close')} dismissible>
      <div className="stack">
        <p className="sub">{t('autoPolicyIntro')}</p>
        {problem && <Notice tone="red" icon="error" title={problem} />}
        <Field
          type="text"
          label={t('autoPolicySite')}
          value={siteValue}
          maxLength={4}
          change={setSite}
        />
        <Field
          type="text"
          label={t('autoPolicyAccount')}
          value={accountValue}
          maxLength={6}
          change={setAccount}
        />
        {current && !valid && <Notice tone="amber" icon="warning" title={t('autoPolicyInvalid')} />}
        <div className="actions">
          <Button variant="plain" onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={pending || !current || !valid}
            onClick={() => {
              save().catch(() => undefined)
            }}
          >
            {t('autoSaveSchedule')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

const eventKeys = {
  finished: 'autoEventFinished',
  failed: 'autoEventFailed',
  threshold_reached: 'autoEventThreshold',
  budget_low: 'autoEventBudgetLow',
} as const
const bundlingKeys = {
  immediate: 'autoBundlingImmediate',
  daily_08: 'autoBundlingDaily08',
  weekly: 'autoBundlingWeekly',
} as const

function mondayIso(): string {
  const now = new Date()
  const monday = new Date(now.getTime() - ((now.getDay() + 6) % 7) * 86_400_000)
  const m = String(monday.getMonth() + 1).padStart(2, '0')
  const d = String(monday.getDate()).padStart(2, '0')
  return `${monday.getFullYear()}-${m}-${d}`
}

function shortDate(at: number, locale: string, time = false) {
  return new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(new Date(at))
}

// Three widgets behind the clock symbol: schedules, recent scheduled runs and notifications.
export function AutomationToolView({ tool }: { tool: AutomationToolKind }) {
  const { site, data, locale, t, go, path, search, openSite } = usePage()
  const qc = useQueryClient()
  const [editing, setEditing] = useState<AutomationSchedule | null>(null)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [policyOpen, setPolicyOpen] = useState(false)
  const policy = useAutomationPolicy(tool === 'audit')
  // The outcome of a row action stays at its row.
  const [rowNote, setRowNote] = useState<{ id: string; failed: boolean; text: string } | null>(null)

  const listQuery = useWorkspaceSchedules(site.workspaceId)
  const calendar = useAutomationCalendar({
    workspaceId: site.workspaceId,
    tool,
    startDate: mondayIso(),
  })
  const items = (listQuery.data?.items ?? []).filter((x) => x.toolKind === tool)
  const schedules = items.map((x) => x.automationSchedule).filter((s): s is AutomationSchedule => !!s)
  const quota = listQuery.data?.siteQuota
  const access = siteAccess(data.sites, site.workspaceId)

  const allRuns = schedules
    .flatMap((s) => s.recentRuns.map((r) => ({ ...r, scheduleName: s.name })))
    .sort((a, b) => b.slotAt - a.slotAt)
  const runs = allRuns.slice(0, 4)
  const rules = schedules.flatMap((s) =>
    s.rules.filter((r) => r.enabled).map((r) => ({ ...r, toolKind: s.toolKind })),
  )
  const upcoming = nextSlots(calendar.data?.days)
  const spent = schedules.reduce((sum, s) => sum + s.monthSpentCents, 0)
  const cap = schedules.reduce((sum, s) => sum + (s.capPerMonthCents ?? 0), 0)
  const manages = managesSite(data, site)
  const canEdit = plansTool(tool, site.canStart, manages)
  const canRun = runsTool(tool, site.canStart, manages)
  const first = schedules[0]
  // Reports are scheduled from the report itself, which names the report.
  // A website has one backlink check and one index watch. A second one would only repeat it.
  const canCreate =
    canEdit && tool !== 'reports' && !((tool === 'links' || tool === 'index') && items.length > 0)

  async function runOnRow(id: string, fn: () => Promise<string | null>, done?: string) {
    setRowNote(null)
    try {
      const failure = await fn()
      await qc.invalidateQueries({ queryKey: ['automation-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-org-schedules'] })
      await qc.invalidateQueries({ queryKey: ['automation-calendar'] })
      const text = failure ?? done
      if (text) setRowNote({ id, failed: failure !== null, text })
    } catch (err) {
      const text =
        err instanceof RequestError && err.code === 'conflict' ? t('autoRunActive') : t(errorLabel(err))
      setRowNote({ id, failed: true, text })
    }
  }

  return (
    <div className="stack">
      {notice && (
        <Notice
          tone="teal"
          icon="done"
          title={notice}
          action={<Button variant="ghost" icon="close" onClick={() => setNotice(null)} />}
        />
      )}
      <div className="auto-tool-grid">
        <Panel
          className="auto-widget"
          title={
            <>
              <Icon name="clock" />
              {t('autoSchedules')}
            </>
          }
          tools={
            canEdit &&
            (tool === 'audit' && first ? (
              <Button variant="plain" icon="edit" onClick={() => setEditing(first)}>
                {t('autoEditSchedule')}
              </Button>
            ) : (
              canCreate && (
                <Button variant="plain" icon="plus" onClick={() => setCreating(true)}>
                  {t('autoNewSchedule')}
                </Button>
              )
            ))
          }
        >
          {schedules.length === 0 ? (
            <p className="auto-widget-empty sub">
              {t(tool === 'reports' ? 'autoNoReportSchedules' : 'autoNoSchedulesDesc')}
            </p>
          ) : (
            <div className="auto-table-wrap is-flush">
              <Table caption={t('autoSchedules')}>
                <thead>
                  <tr>
                    <th>{t('autoColScope')}</th>
                    <th>{t('autoColRhythm')}</th>
                    <th>{t('autoColNextRun')}</th>
                    <th>
                      {tool === 'audit'
                        ? t('autoQuotaShort')
                        : tool === 'reports'
                          ? t('autoCosts')
                          : t('autoColMonthCost')}
                    </th>
                    <th className="auto-col-actions">
                      <span className="sr">{t('autoColActions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((s) => {
                    const active = s.state === 'active'
                    const ended = s.state === 'ended'
                    return (
                      <tr key={s.id} className="auto-row">
                        <td>
                          <div className="auto-stack-sm">
                            <b>{s.name}</b>
                            {s.toolKind === 'audit' && s.lastResult?.status === 'blocked_quota' && (
                              <strong className="auto-issue">{t('autoBlockedRun')}</strong>
                            )}
                            <small>{formatScope(s.scope, locale)}</small>
                          </div>
                        </td>
                        <td>
                          <div className="auto-stack-sm">
                            <span>{formatRhythm(s.rhythm, locale).split(' · ')[0]}</span>
                            <small>
                              {active
                                ? s.rhythm.timeOfDay
                                : t(ended ? 'autoStateEnded' : 'autoStatePaused')}
                            </small>
                          </div>
                        </td>
                        <td>
                          {active && s.nextRunAt ? (
                            <div className="auto-stack-sm">
                              <span>{shortDate(s.nextRunAt, locale)}</span>
                              <small>{s.rhythm.timeOfDay}</small>
                            </div>
                          ) : (
                            '–'
                          )}
                        </td>
                        <td>
                          <div className="auto-stack-sm">
                            {s.toolKind === 'audit' ? (
                              <>
                                <b>{t('autoQuotaShort')}</b>
                                <small>{t('autoIncludedTariff')}</small>
                              </>
                            ) : s.toolKind === 'reports' ? (
                              <>
                                <b>{euroCents(0, locale)}</b>
                                <small>{t('autoReportStored')}</small>
                              </>
                            ) : (
                              <>
                                <b>{euroCents(s.monthSpentCents, locale)}</b>
                                <small>
                                  {s.capPerMonthCents !== null
                                    ? t('autoMaxAmount', {
                                        amount: euroCents(s.capPerMonthCents, locale),
                                      })
                                    : t('autoNoCap')}
                                </small>
                                {s.capPerMonthCents !== null && (
                                  <small>{formatTotal(s, t, locale)}</small>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                        <td className="auto-col-actions">
                          {(canEdit || (active && site.canStart)) && (
                            <>
                              <div className="auto-row-icons">
                                <Button
                                  variant="ghost"
                                  aria-label={
                                    active
                                      ? t('autoPause')
                                      : ended
                                        ? t('autoReactivate')
                                        : t('autoResume')
                                  }
                                  title={
                                    active
                                      ? t('autoPause')
                                      : ended
                                        ? t('autoReactivate')
                                        : t('autoResume')
                                  }
                                  onClick={() => {
                                    // An ended schedule runs again with a new end date or none.
                                    if (ended) {
                                      setEditing(s)
                                      return
                                    }
                                    runOnRow(s.id, async () => {
                                      await (active
                                        ? automationApi.pause(
                                            data.identity.session,
                                            access,
                                            site.workspaceId,
                                            s.id,
                                          )
                                        : automationApi.resume(
                                            data.identity.session,
                                            access,
                                            site.workspaceId,
                                            s.id,
                                          ))
                                      return null
                                    }).catch(() => undefined)
                                  }}
                                >
                                  {active ? <PauseGlyph /> : <Icon name="play" />}
                                </Button>
                                {canEdit && (
                                  <>
                                    {canRun && (
                                      <Button
                                        variant="ghost"
                                        icon="refresh"
                                        disabled={!active}
                                        aria-label={t('autoRunNow')}
                                        title={t('autoRunNow')}
                                        onClick={() => {
                                          runOnRow(
                                            s.id,
                                            async () => {
                                              const run = await automationApi.runNow(
                                                data.identity.session,
                                                access,
                                                site.workspaceId,
                                                s.id,
                                              )
                                              return run.status === 'started' ||
                                                run.status === 'completed'
                                                ? null
                                                : runReason(run.reason ?? run.status, t)
                                            },
                                            t('autoStartedNotice'),
                                          ).catch(() => undefined)
                                        }}
                                      />
                                    )}
                                    <Button
                                      variant="ghost"
                                      icon="edit"
                                      aria-label={t('autoEditSchedule')}
                                      title={t('autoEditSchedule')}
                                      onClick={() => setEditing(s)}
                                    />
                                  </>
                                )}
                              </div>
                              {rowNote?.id === s.id && (
                                <span
                                  className={rowNote.failed ? 'auto-row-note failed' : 'auto-row-note'}
                                  role={rowNote.failed ? 'alert' : 'status'}
                                >
                                  <Icon name={rowNote.failed ? 'error' : 'done'} />
                                  {rowNote.text}
                                </span>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </Table>
            </div>
          )}
          {tool === 'audit' && quota && schedules.length > 0 && (
            <div className="auto-widget-meters">
              <span className="sub">{t('autoSiteQuota')}</span>
              <AutoMeter
                used={quota.siteUsedThisMonth}
                planned={quota.sitePlannedThisMonth}
                limit={quota.siteLimit}
              />
              <b>
                {t('autoQuotaOf', {
                  used: quota.siteUsedThisMonth,
                  planned: quota.sitePlannedThisMonth,
                  limit: quota.siteLimit,
                })}
              </b>
              <span className="sub">{t('autoAccountQuota')}</span>
              <AutoMeter
                used={quota.accountUsedThisMonth}
                planned={quota.accountPlannedThisMonth}
                limit={quota.accountLimit}
              />
              <b>
                {t('autoQuotaOf', {
                  used: quota.accountUsedThisMonth,
                  planned: quota.accountPlannedThisMonth,
                  limit: quota.accountLimit,
                })}
              </b>
              {policy.data?.canChange && (
                <Button variant="plain" icon="sliders" onClick={() => setPolicyOpen(true)}>
                  {t('autoPolicyEdit')}
                </Button>
              )}
            </div>
          )}
          {tool === 'audit' && schedules.length === 0 && policy.data?.canChange && (
            <div className="auto-widget-next">
              <Button variant="plain" icon="sliders" onClick={() => setPolicyOpen(true)}>
                {t('autoPolicyEdit')}
              </Button>
            </div>
          )}
          {tool !== 'audit' && tool !== 'reports' && schedules.length > 0 && (
            <div className="auto-widget-meters">
              <span className="sub">{t('autoMonthBudget')}</span>
              <AutoMeter used={spent} planned={0} limit={cap} />
              <b>
                {t('autoOfLimit', { used: euroCents(spent, locale), limit: euroCents(cap, locale) })}
              </b>
            </div>
          )}
          {upcoming.length > 0 && (
            <div className="auto-widget-next">
              <span className="sub">{t('autoNextDates')}</span>
              <span className="auto-date-chips">
                {upcoming.map((at) => (
                  <span key={at}>{shortDate(at, locale)}</span>
                ))}
              </span>
            </div>
          )}
        </Panel>

        <Panel
          className="auto-widget"
          title={
            <>
              <Icon name="rows" />
              {t('autoWidgetLastRuns')}
            </>
          }
          tools={
            allRuns.length > 0 && (
              <span className="sub">
                {t('autoOfLimit', { used: runs.length, limit: allRuns.length })}
              </span>
            )
          }
        >
          {runs.length === 0 ? (
            <p className="auto-widget-empty sub">{t('autoNoRuns')}</p>
          ) : (
            <div className="auto-widget-list">
              {runs.map((r) => (
                <div key={r.id}>
                  <span className="auto-stack-sm">
                    <b title={r.scheduleName}>{r.scheduleName}</b>
                    <small>
                      {r.runNumber ? t('autoRunNumber', { number: r.runNumber }) + ' · ' : ''}
                      {shortDate(r.slotAt, locale, true)}
                      {typeof r.summary?.pagesChecked === 'number'
                        ? ' · ' + t('autoPagesChecked', { count: r.summary.pagesChecked })
                        : ''}
                      {r.reason ? ` · ${runReason(r.reason, t)}` : ''}
                      {r.requestedByName
                        ? ' · ' + t('autoRequestedBy', { name: r.requestedByName })
                        : ''}
                    </small>
                    {r.reportDocumentId && r.summary?.reportState === 'ready' && (
                      <Button
                        variant="link"
                        onClick={() =>
                          openSite(site, '/berichte', { entry: r.reportDocumentId ?? undefined })
                        }
                      >
                        {t('autoOpenEdition')}
                      </Button>
                    )}
                  </span>
                  <RunStatusBadge status={r.status} t={t} />
                  <b className="auto-widget-num">
                    {tool === 'audit' ? euroCents(0, locale) : euroCents(r.costCents ?? 0, locale)}
                  </b>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel
          className="auto-widget"
          title={
            <>
              <Icon name="mail" />
              {t('autoSectionNotify')}
            </>
          }
          tools={
            canEdit &&
            first && (
              <Button variant="plain" icon="edit" onClick={() => setEditing(first)}>
                {t('autoEdit')}
              </Button>
            )
          }
        >
          {rules.length === 0 ? (
            <p className="auto-widget-empty sub">{t('autoNoRules')}</p>
          ) : (
            <div className="auto-widget-list">
              {rules.map((r) => (
                <div key={r.id}>
                  <span className="auto-ctl-dot" />
                  <span className="auto-stack-sm">
                    <b>{t(eventKeys[r.event])}</b>
                    {r.event === 'threshold_reached' && (
                      <small>{limitText(r.toolKind, r.threshold, locale, t)}</small>
                    )}
                    <small>{t(bundlingKeys[r.bundling])}</small>
                  </span>
                  <span className="auto-widget-channels">
                    <span
                      className={r.channels.includes('in_app') ? 'is-on' : ''}
                      title={t('autoChannelInApp')}
                    >
                      <Icon name="monitor" />
                    </span>
                    <span
                      className={r.channels.includes('email') ? 'is-on' : ''}
                      title={t('autoChannelEmail')}
                    >
                      <Icon name="mail" />
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {policyOpen && (
        <PolicyDialog close={() => setPolicyOpen(false)} saved={() => setNotice(t('autoPolicySaved'))} />
      )}
      {(creating || editing) && (
        <AutomationModal
          workspaceId={site.workspaceId}
          domain={site.domain}
          toolKind={tool}
          existing={editing}
          close={() => {
            setCreating(false)
            setEditing(null)
          }}
          saved={() => {
            setNotice(t('autoSavedNotice'))
            if (search.ansicht !== 'automation') go(path, { ...search, ansicht: 'automation' })
          }}
        />
      )}
    </div>
  )
}

export function AuditAutomationScreen() {
  const { go, search, site, t } = usePage()
  const start = useStartState()
  const place = useSchedulePlace(t('audit'))
  const tabs = useAuditTabs('automation', site.latest, (id) =>
    go('/audit', { ...search, ansicht: id === 'summary' ? undefined : id }),
  )

  return (
    <div className="stack audit-screen">
      <PageHeader
        {...place}
        tabs={tabs}
        context={
          <>
            <HeadRoom on={false}>
              <DeviceToggle />
            </HeadRoom>
            <RunPicker shown={site.latest?.auditId} />
          </>
        }
        actions={
          <>
            <AutomationHeadControl tool="audit" activeView />
            {site.latest && <AuditExport key={site.latest.auditId} result={site.latest} />}
          </>
        }
        main={<AuditMain state={start} start={!!site.latest || !!site.operations.length} />}
      />
      <AutomationToolView tool="audit" />
    </div>
  )
}
