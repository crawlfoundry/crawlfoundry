import { useEffect, useMemo, useReducer, useState } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AutomationSchedule, AutomationToolKind, RunLine } from '@crawlfoundry/contracts/automation'
import {
  FreeTool,
  type NewTool,
  type SaveSchedule,
  type SchedulePreview,
  type SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import { Button, Field } from '@crawlfoundry/ui'
import { dayIn, formatDay } from './analytics-labels.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { AutoMeter, euroCents } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import { parseEurCents, Price, shareTexts } from './order-money.tsx'
import { lineLabels, lineText } from './purchase-preview.tsx'

// The ceilings are PostgreSQL integer columns.
const maximumCents = 2_147_483_647
type LimitName = 'perRunCents' | 'perMonthCents' | 'totalCents'
type Settings = Pick<SchedulePreviewInput, 'name' | 'scope' | 'rhythm' | 'alerts'>

export const eurInput = (cents: number | null | undefined) =>
  cents ? (cents / 100).toFixed(2).replace('.', ',') : ''

// Why a preview cannot be saved.
const noPrice: Partial<Record<SchedulePreview['tool'], Label>> = {
  backlinks: 'autoNoLinksPrice',
  metrics: 'autoNoMetricsPrice',
}
function previewIssue({ tool, problems, limits }: SchedulePreview): Label | undefined {
  if (problems.includes('no_price')) return noPrice[tool] ?? 'autoNoTrackingPrice'
  if (problems.includes('nothing_to_measure'))
    return tool === 'metrics' ? 'autoNoMetrics' : 'autoNoKeywords'
  if (!problems.includes('below_expected')) return undefined
  const { perRunCents: run, perMonthCents: month, totalCents: total } = limits
  const above = (limit: number | null) => limit !== null && (run ?? 0) > limit
  return above(month) || above(total) ? 'autoCapsOrder' : 'autoCapsShort'
}

// The server prices every draft and holds its answer. Saving sends back exactly that answer.
export function useScheduleCosts(
  workspaceId: WorkspaceId,
  tool: NewTool,
  settings: Settings,
  existing: AutomationSchedule | null | undefined,
  suggestedRunCents: number | undefined,
  invalidScope = false,
) {
  const { data, t, locale } = usePage()
  const { session } = data.identity
  const access = siteAccess(data.sites, workspaceId)
  const free = FreeTool.safeParse(tool).success
  // Only amounts somebody typed. All others follow the price.
  const [typed, setTyped] = useState<Partial<Record<LimitName, string>>>({
    ...(suggestedRunCents && { perRunCents: eurInput(suggestedRunCents) }),
  })
  const named = useMemo(
    () =>
      Object.entries(free ? {} : typed)
        .filter(([, text]) => text.trim())
        .map(([name, text]) => [name, parseEurCents(text, maximumCents) || null] as const),
    [free, typed],
  )
  const invalid = invalidScope || named.some(([, cents]) => cents === null)
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  // A new draft withdraws the consent on render, before the next debounced request.
  const draft = useMemo(() => {
    const input: SchedulePreviewInput = {
      ...(existing ? { scheduleId: existing.id, version: existing.version } : { tool }),
      ...settings,
      ...(named.length && { limits: Object.fromEntries(named) }),
    }
    return { session, workspaceId, access, attempt, tool, input }
  }, [session, workspaceId, access, attempt, tool, settings, existing, named])
  const [result, setResult] = useState<{
    draft: typeof draft
    preview?: SchedulePreview
    error?: unknown
  }>()
  useEffect(() => {
    if (invalid) return
    let active = true
    const timer = setTimeout(() => {
      automationApi
        .preview(draft.session, draft.access, draft.workspaceId, draft.input)
        .then((preview) => {
          if (active) setResult({ draft, preview })
        })
        .catch((error: unknown) => {
          if (active) setResult({ draft, error })
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [draft, invalid])

  const current = result?.draft === draft ? result : undefined
  const deadline = current?.preview?.expiresAt ?? Infinity
  const expired = useExpired(deadline)
  const issue = expired ? 'koExpired' : current?.preview && previewIssue(current.preview)
  // No amount helps here, so nobody has to go through the other steps first.
  const stopped =
    !expired && !!current?.preview?.problems.some((p) => p === 'no_price' || p === 'nothing_to_measure')
  // The last answer stays readable while the next one is on its way.
  const shown =
    !invalid && !expired && result?.draft.workspaceId === workspaceId && result.draft.tool === tool
      ? result.preview
      : undefined
  const { totalCents = null } = shown?.limits ?? {}
  const agrees = !free && (!existing || !!shown?.previewId)

  // What the button sends. Recheck the deadline even if a background tab delayed its timer.
  function consent(): SaveSchedule | undefined {
    if (!access || invalidScope) return undefined
    const { tool: kind, ...input } = draft.input
    if (free && tool !== 'audit' && !existing) return { tool: FreeTool.parse(kind), ...settings }
    const preview = current?.preview
    if (!preview || issue || Date.now() >= deadline) return undefined
    if (
      settings.scope?.kind === 'links' &&
      settings.scope.lostLinks &&
      !preview.expected.linkLists?.some(({ list }) => list === 'lostLinks')
    )
      return undefined
    if (preview.previewId) return { previewId: preview.previewId }
    if (existing) return { ...input, scheduleId: existing.id, version: existing.version }
    return free ? { tool: FreeTool.parse(kind), ...settings } : undefined
  }
  function submitLabel() {
    if (free && !existing) return t('autoActivateFree', { amount: euroCents(0, locale) })
    if (!agrees) return t('autoSaveSchedule')
    if (!totalCents) return t(existing ? 'autoSaveSchedule' : 'autoActivateSchedule')
    const amount = euroCents(totalCents, locale)
    return t(existing ? 'autoSavePaid' : 'autoActivatePaid', { amount })
  }
  return {
    access,
    tool,
    existing,
    typed,
    type: (name: LimitName, text: string) => setTyped((before) => ({ ...before, [name]: text })),
    shown,
    issue: invalid
      ? t('autoInvalidCap', { maximum: euroCents(maximumCents, locale) })
      : issue && t(issue),
    stopped,
    // Another price can help here, another amount cannot.
    repeat: issue === 'koExpired' || issue === 'autoNoTrackingPrice' || issue === 'autoNoLinksPrice',
    error: current?.error,
    retry,
    consent,
    agrees,
    submitLabel: submitLabel(),
  }
}

type Costs = ReturnType<typeof useScheduleCosts>
type PageText = Pick<ReturnType<typeof usePage>, 't' | 'locale'>
// Why there is no price or no run, with the way to ask again.
function Issue({ costs: { issue, repeat, retry } }: { costs: Costs }) {
  const { t } = usePage()
  return (
    <span className="auto-issue" role="alert">
      {issue}{' '}
      {repeat && (
        <Button variant="link" onClick={retry}>
          {t('retry')}
        </Button>
      )}
    </span>
  )
}

// In the time zone of the schedule, which is the one its time was chosen in.
export function NextDates({ costs, zone }: { costs: Costs; zone: string }) {
  const { locale } = usePage()
  if (costs.stopped) return <Issue costs={costs} />
  const days = costs.shown?.next.slice(0, 4).map((at) => formatDay(dayIn(at, zone), locale, false))
  return <span className="auto-numbers">{days?.length ? days.join(', ') : '–'}</span>
}

const freeNotes: Partial<Record<AutomationToolKind, Label>> = {
  reports: 'autoReportFree',
  watch: 'autoWatchFree',
  index: 'autoIndexFree',
}
export function FreeOfCharge({ tool }: { tool: AutomationToolKind }) {
  const { t } = usePage()
  const note = freeNotes[tool]
  if (!note) return null
  return (
    <div className={'auto-form-row' + (tool === 'watch' ? ' is-wide' : '')}>
      <span>{t('autoCosts')}</span>
      <span title={t(note)}>{t('autoFreeStored')}</span>
    </div>
  )
}

// The items of a run as in the dialog for measuring now. The possible second
// measurement explains itself where its price stands.
function RunLines({
  lines,
  cents,
  linked,
}: {
  lines: RunLine[]
  // The price of the run, which the lines add up to.
  cents: number
  linked: boolean
}) {
  const { t, locale } = usePage()
  const invoiced = linked ? [] : lines.flatMap((line) => line.externalUsd ?? [])
  const shares = invoiced.length === lines.length ? shareTexts(invoiced, cents, locale) : undefined
  return lines.map((line, index) => {
    const upTo = line.id === 'recheck'
    const amount = shares?.[index] ?? euroCents(line.cents, locale)
    return (
      <div key={line.id} title={upTo ? t('ppRecheckNote') : undefined}>
        <dt>
          {/* The amounts are in euros, the unit prices of an own account are the supplier's dollars. */}
          {lineText(t, locale, {
            label: t(lineLabels[line.id]),
            quantity: line.quantity,
            unit: linked || shares ? undefined : line.unit,
            upTo,
          })}
        </dt>
        <dd>
          <Price invoice={shares && { usd: line.externalUsd, unit: line.unit, quantity: line.quantity }}>
            {upTo ? t('ppUpTo', { price: amount }) : amount}
          </Price>
        </dd>
      </div>
    )
  })
}

function Limit({ costs, name, label }: { costs: Costs; name: LimitName; label: string }) {
  const { shown, existing, typed, type } = costs
  const stored = {
    perRunCents: existing?.capPerRunCents,
    perMonthCents: existing?.capPerMonthCents,
    totalCents: existing?.capTotalCents,
  }
  // Emptied, the field shows what the server chooses.
  const usual = eurInput(shown ? shown.limits[name] : stored[name])
  return (
    <span className="auto-field-tiny">
      <Field
        type="text"
        optional
        inputMode="decimal"
        label={label}
        value={typed[name] ?? usual}
        placeholder={usual}
        change={(text) => type(name, text)}
      />
    </span>
  )
}

// What the total stands for: the runs until the end, or what is left of the one agreed to before.
function totalNote({ shown, existing, agrees, typed }: Costs, { t, locale }: PageText) {
  if (!shown) return ''
  if (agrees) {
    const { runs, rhythm } = shown
    if (existing) return t('autoTotalAgain')
    return runs && rhythm?.endDate
      ? t('autoTotalRuns', { count: runs, date: formatDay(rhythm.endDate, locale) })
      : ''
  }
  if (typed.totalCents?.trim()) return ''
  const left = existing?.totalLeftCents
  return left == null ? t('autoNoTotal') : t('autoTotalLeft', { left: euroCents(left, locale) })
}

// What the month has cost already, and whether the limits carry what is planned.
function monthNote({ shown, existing }: Costs, { t, locale }: PageText) {
  const spent = existing?.monthSpentCents ?? 0
  const planned = shown?.expected.thisMonthCents ?? 0
  if (!shown) return undefined
  const short =
    shown.problems.includes('balance') ||
    shown.tightest === 'run' ||
    spent + planned > (shown.limits.perMonthCents ?? 0)
  if (short) return { text: t('autoBudgetWarn'), short }
  const amounts = { spent: euroCents(spent, locale), planned: euroCents(planned, locale) }
  return spent ? { text: t('autoBudgetUsed', amounts), short } : undefined
}

// Keep the editable limits mounted while a new price is pending or unavailable.
export function PriceGrid({ costs }: { costs: Costs }) {
  const page = usePage()
  const { t, locale } = page
  const { shown, error, issue, retry } = costs
  const { expected } = shown ?? {}
  const month = monthNote(costs, page)
  const note = totalNote(costs, page)
  // Beside the shorter list of the two, so that no box stays half empty.
  const payer = (
    <>
      <div>
        <dt>{t('autoPayer')}</dt>
        <dd>{shown?.paidFrom === 'connect' ? t('cnBalanceAt') : (shown?.payer ?? '–')}</dd>
      </div>
      {shown?.availableCents !== null && (
        <div>
          <dt>{t('autoAvailable')}</dt>
          <dd>{shown ? euroCents(shown.availableCents, locale) : '–'}</dd>
        </div>
      )}
    </>
  )
  return (
    <div className="auto-cost-grid">
      {error !== undefined ? (
        <div className="auto-cost-box is-problem">
          <LoadProblem error={error} retry={retry} />
        </div>
      ) : (
        <dl className="auto-cost-box">
          <div>
            <dt>{t('autoPricePerRun')}</dt>
            <dd>{expected ? euroCents(expected.perRunCents, locale) : issue ? '–' : t('loading')}</dd>
          </div>
          {expected && (
            <>
              {expected.lines && (
                <RunLines
                  lines={expected.lines}
                  cents={expected.perRunCents}
                  linked={shown?.paidFrom === 'connect'}
                />
              )}
              {expected.linkLists ? (
                expected.linkLists.map(({ list, rows, maximumCents }) => (
                  <div key={list}>
                    <dt>{t(list === 'referrers' ? 'autoLinksRows' : 'autoLostRows')}</dt>
                    <dd>
                      {t('autoLinksRowsMax', { count: rows })} ·{' '}
                      {t('ppUpTo', { price: euroCents(maximumCents, locale) })}
                    </dd>
                  </div>
                ))
              ) : (
                <div>
                  {costs.tool === 'backlinks' ? (
                    <>
                      <dt>{t('autoLinksRows')}</dt>
                      <dd>{t('autoLinksRowsMax', { count: expected.items })}</dd>
                    </>
                  ) : (
                    <>
                      <dt>{t('autoKeywordsMatched', { count: expected.items })}</dt>
                      <dd>{t('autoCachedFree', { count: expected.reusedItems })}</dd>
                    </>
                  )}
                </div>
              )}
              {costs.tool !== 'tracking' && payer}
              <div className="is-total">
                <dt>{t('autoMonthRuns', { count: expected.runsThisMonth })}</dt>
                <dd>{euroCents(expected.thisMonthCents, locale)}</dd>
              </div>
            </>
          )}
        </dl>
      )}
      <dl className="auto-cost-box">
        <div>
          <dt>{t('autoCapPerRun')}</dt>
          <dd>
            <Limit costs={costs} name="perRunCents" label={t('autoCapPerRun')} />
          </dd>
        </div>
        <div>
          <dt className="auto-stack-sm">
            <span>{t('autoCapPerMonth')}</span>
            {month && <small className={month.short ? 'auto-issue' : undefined}>{month.text}</small>}
          </dt>
          <dd>
            <Limit costs={costs} name="perMonthCents" label={t('autoCapPerMonth')} />
          </dd>
        </div>
        <div>
          <dt className="auto-stack-sm">
            <span>{t('autoCapTotal')}</span>
            {note && <small>{note}</small>}
          </dt>
          <dd>
            <Limit costs={costs} name="totalCents" label={t('autoCapTotal')} />
          </dd>
        </div>
        {costs.tool === 'tracking' && payer}
        {/* The price and what keeps it from holding share one place. */}
        <div className="is-total">
          {issue ? (
            <dt>
              <Issue costs={costs} />
            </dt>
          ) : (
            <>
              <dt>{t('autoValidUntil')}</dt>
              <dd>{shown?.expiresAt ? displayDate(shown.expiresAt, locale) : '–'}</dd>
            </>
          )}
        </div>
      </dl>
    </div>
  )
}

// What the month still holds. An audit costs nothing beyond that.
export function AuditQuota({ costs: { shown, error, retry } }: { costs: Costs }) {
  const { t, locale } = usePage()
  const quota = shown?.quota
  if (error !== undefined) return <LoadProblem error={error} retry={retry} />
  const { siteUsed = 0, sitePlanned = 0, siteLimit = 0 } = quota ?? {}
  const { accountUsed = 0, accountPlanned = 0, accountLimit = 0 } = quota ?? {}
  const meter = (label: string, used: number, planned: number, limit: number) => (
    <div className="is-meter">
      <dt>{label}</dt>
      <dd>
        <AutoMeter used={used} planned={planned} limit={limit} />
        <small>{quota ? t('autoQuotaOf', { used, planned, limit }) : '–'}</small>
      </dd>
    </div>
  )
  return (
    <>
      <h3 className="auto-part">
        {t('autoTariffRules')}
        {quota?.exceeded && (
          <strong role="alert" className="auto-issue">
            {quota.conflict
              ? t('autoQuotaMismatch', {
                  scope: t(quota.conflict.scope === 'site' ? 'autoSiteQuota' : 'autoAccountQuota'),
                  runs: quota.conflict.runs,
                  limit: quota.conflict.limit,
                })
              : t('autoQuotaWarn')}
          </strong>
        )}
      </h3>
      <div className="auto-cost-grid">
        <dl className="auto-cost-box">
          {meter(t('autoSiteQuota'), siteUsed, sitePlanned, siteLimit)}
          <div className="is-total">
            <dt>{t('autoQuotaLeft')}</dt>
            <dd>
              {quota
                ? t('autoRunsCount', { count: Math.max(0, siteLimit - siteUsed - sitePlanned) })
                : '–'}
            </dd>
          </div>
        </dl>
        <dl className="auto-cost-box">
          {meter(t('autoAccountQuota'), accountUsed, accountPlanned, accountLimit)}
          <div className="is-total">
            <dt>{t('autoIncludedTariff')}</dt>
            <dd>{euroCents(0, locale)}</dd>
          </div>
        </dl>
      </div>
    </>
  )
}
