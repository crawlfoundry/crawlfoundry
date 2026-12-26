import { useEffect, useMemo, useReducer, useState } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AutomationSchedule, RunLine } from '@crawlfoundry/contracts/automation'
import {
  FreeTool,
  type NewTool,
  type SaveSchedule,
  type SchedulePreview,
  type SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import { Button, Field, Icon, Notice } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { AutoMeter, euroCents } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import { parseEurCents, shortPrice, usdCeiling } from './order-money.tsx'
import { lineLabels } from './purchase-preview.tsx'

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
  const invalid = named.some(([, cents]) => cents === null)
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
  // The last answer stays readable while the next one is on its way.
  const shown =
    !invalid && !expired && result?.draft.workspaceId === workspaceId && result.draft.tool === tool
      ? result.preview
      : undefined
  const { totalCents = null } = shown?.limits ?? {}
  const agrees = !free && (!existing || !!shown?.previewId)

  // What the button sends. Recheck the deadline even if a background tab delayed its timer.
  function consent(): SaveSchedule | undefined {
    if (!access) return undefined
    const { tool: kind, ...input } = draft.input
    if (free && tool !== 'audit' && !existing) return { tool: FreeTool.parse(kind), ...settings }
    const preview = current?.preview
    if (!preview || issue || Date.now() >= deadline) return undefined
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
    // Another price can help here, another amount cannot.
    repeat: issue === 'koExpired' || issue === 'autoNoTrackingPrice' || issue === 'autoNoLinksPrice',
    error: current?.error,
    retry,
    consent,
    agrees,
    submitLabel: submitLabel(),
    nextRun: shown?.next[0] ?? null,
  }
}

type Costs = ReturnType<typeof useScheduleCosts>
type PageText = Pick<ReturnType<typeof usePage>, 't' | 'locale'>
// In the time zone of the schedule, which is the one its time was chosen in.
function Dates({ dates, zone }: { dates: number[]; zone: string | undefined }) {
  const { locale } = usePage()
  return (
    <span className="auto-date-chips">
      {dates.length > 0
        ? dates.slice(0, 4).map((d) => <span key={d}>{displayDate(d, locale, zone)}</span>)
        : '–'}
    </span>
  )
}

// The items of a run as in the dialog for measuring now. The possible second
// measurement explains itself where its price stands.
function RunLines({ lines }: { lines: RunLine[] }) {
  const { t, locale, linked } = usePage()
  return lines.map((line) => {
    const upTo = line.id === 'recheck'
    const label = { label: t(lineLabels[line.id]), count: line.quantity }
    const own = !linked && line.externalUsd !== null
    const amount =
      own && line.externalUsd !== null
        ? usdCeiling(line.externalUsd, locale)
        : euroCents(line.cents, locale)
    return (
      <div key={line.id}>
        <dt>
          {linked
            ? // The wallet pays in euro, the unit prices are the supplier's dollars.
              t(upTo ? 'ppLineCountUpTo' : 'ppLineCount', label)
            : t(upTo ? 'ppLineUpTo' : 'ppLine', {
                ...label,
                price: shortPrice(line.unit, locale, own ? 'USD' : 'EUR'),
              })}
          {upTo && <small className="sub">{t('ppRecheckNote')}</small>}
        </dt>
        <dd>{upTo ? t('ppUpTo', { price: amount }) : amount}</dd>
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

// Keep the editable limits mounted while a new price is pending or unavailable.
function PriceGrid({ costs }: { costs: Costs }) {
  const page = usePage()
  const { t, locale } = page
  const { shown, existing } = costs
  const { expected } = shown ?? {}
  const monthCap = shown?.limits.perMonthCents ?? 0
  const spent = existing?.monthSpentCents ?? 0
  const planned = expected?.thisMonthCents ?? 0
  const short =
    shown?.problems.includes('balance') || shown?.tightest === 'run' || spent + planned > monthCap
  const note = totalNote(costs, page)
  // Beside the shorter list of the two, so that no box stays half empty.
  const payer = (
    <>
      <div>
        <dt>{t('autoPayer')}</dt>
        <dd>{shown?.payer ?? '–'}</dd>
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
      <dl className="auto-cost-box">
        {expected ? (
          <>
            <div>
              <dt>{t('autoPricePerRun')}</dt>
              <dd>{euroCents(expected.perRunCents, locale)}</dd>
            </div>
            {expected.lines && <RunLines lines={expected.lines} />}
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
            {costs.tool === 'backlinks' && payer}
            <div className="is-total">
              <dt>{t('autoMonthRuns', { count: expected.runsThisMonth })}</dt>
              <dd>{euroCents(planned, locale)}</dd>
            </div>
          </>
        ) : (
          <div>
            <dt>{t('autoPricePerRun')}</dt>
            <dd>{costs.issue || costs.error !== undefined ? '–' : t('loading')}</dd>
          </div>
        )}
      </dl>
      <dl className="auto-cost-box">
        <div>
          <dt>{t('autoCapPerRun')}</dt>
          <dd>
            <Limit costs={costs} name="perRunCents" label={t('autoCapPerRun')} />
          </dd>
        </div>
        <div>
          <dt>{t('autoCapPerMonth')}</dt>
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
        {costs.tool !== 'backlinks' && payer}
      </dl>
      <dl className="auto-cost-box">
        <div className="is-stack">
          <dt>{t('autoNextDates')}</dt>
          <dd>
            <Dates dates={shown?.next ?? []} zone={shown?.rhythm?.timezone} />
          </dd>
        </div>
        {shown && (
          <>
            <div className="is-meter">
              <dt>
                {t('autoBudgetUsed', {
                  spent: euroCents(spent, locale),
                  planned: euroCents(planned, locale),
                })}
              </dt>
              <dd>
                <AutoMeter used={spent} planned={planned} limit={Math.max(1, monthCap)} />
              </dd>
            </div>
            <div className="is-total">
              <dt>{t(short ? 'autoBudgetWarn' : 'autoStaysUnderCap')}</dt>
              <dd>{euroCents(monthCap, locale)}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  )
}

type Quota = NonNullable<SchedulePreview['quota']>
function QuotaGrid({
  shown: { expected, next, quota, rhythm },
  domain,
  maxPages,
}: {
  shown: SchedulePreview & { quota: Quota }
  domain: string
  maxPages: number
}) {
  const { t, locale } = usePage()
  return (
    <div className="auto-cost-grid">
      <dl className="auto-cost-box">
        <div>
          <dt>{t('autoQuotaSiteMonth', { domain })}</dt>
          <dd>
            {t('autoQuotaOf', {
              used: quota.siteUsed,
              planned: quota.sitePlanned,
              limit: quota.siteLimit,
            })}
          </dd>
        </div>
        <div>
          <dt>{t('autoAccountQuota')}</dt>
          <dd>
            {t('autoQuotaOf', {
              used: quota.accountUsed,
              planned: quota.accountPlanned,
              limit: quota.accountLimit,
            })}
          </dd>
        </div>
        <div>
          <dt>{t('autoThisScheduleMonth')}</dt>
          <dd>{t('autoRunsCount', { count: expected.runsThisMonth })}</dd>
        </div>
        <div>
          <dt>{t('autoPagesPerRun')}</dt>
          <dd>{maxPages}</dd>
        </div>
        <div className="is-total">
          <dt>{t('autoCosts')}</dt>
          <dd>{euroCents(0, locale)}</dd>
        </div>
      </dl>
      <dl className="auto-cost-box">
        <div className="is-meter">
          <dt>{t('autoSiteQuota')}</dt>
          <dd>
            <AutoMeter used={quota.siteUsed} planned={quota.sitePlanned} limit={quota.siteLimit} />
          </dd>
        </div>
        <div className="is-meter">
          <dt>{t('autoAccountQuota')}</dt>
          <dd>
            <AutoMeter
              used={quota.accountUsed}
              planned={quota.accountPlanned}
              limit={quota.accountLimit}
            />
          </dd>
        </div>
        <div className="is-total">
          <dt>{t('autoQuotaLeft')}</dt>
          <dd>
            {t('autoRunsCount', {
              count: Math.max(0, quota.siteLimit - quota.siteUsed - quota.sitePlanned),
            })}
          </dd>
        </div>
      </dl>
      <dl className="auto-cost-box">
        <div className="is-stack">
          <dt>{t('autoNextDates')}</dt>
          <dd>
            <Dates dates={next} zone={rhythm?.timezone} />
          </dd>
        </div>
        <div className="is-total">
          <dt>{t('autoIncludedTariff')}</dt>
          <dd>{euroCents(0, locale)}</dd>
        </div>
      </dl>
    </div>
  )
}

export function ScheduleCosts({
  costs,
  domain,
  maxPages,
}: {
  costs: Costs
  domain: string
  maxPages: number
}) {
  const { t, locale } = usePage()
  const { shown, error, issue, repeat, retry, tool } = costs
  if (tool === 'reports') return <Notice tone="teal" icon="wallet" title={t('autoReportFree')} />
  if (tool === 'watch') return <Notice tone="teal" icon="wallet" title={t('autoWatchFree')} />
  if (tool === 'index') return <Notice tone="teal" icon="wallet" title={t('autoIndexFree')} />
  if (tool === 'audit' && !shown && error === undefined) return null
  const quota = shown?.quota
  return (
    <section className="auto-modal-cost" aria-label={t('autoSectionCostsQuota')}>
      <h3>
        <Icon name="wallet" />
        {tool === 'audit' ? t('autoTariffRules') : t('autoCosts')}
        <small className="sub">
          {quota
            ? t('autoQuotaRule', { site: quota.siteLimit, account: quota.accountLimit })
            : shown?.expiresAt
              ? t('autoPriceBinding', { date: displayDate(shown.expiresAt, locale) })
              : ''}
        </small>
      </h3>
      {error !== undefined && <LoadProblem error={error} retry={retry} />}
      {issue && (
        <Notice
          tone="amber"
          icon="warning"
          title={issue}
          action={
            repeat && (
              <Button icon="refresh" onClick={retry}>
                {t('retry')}
              </Button>
            )
          }
        />
      )}
      {quota && <QuotaGrid shown={{ ...shown, quota }} domain={domain} maxPages={maxPages} />}
      {tool !== 'audit' && <PriceGrid costs={costs} />}
      {quota?.exceeded && <Notice tone="amber" icon="warning" title={t('autoQuotaWarn')} />}
    </section>
  )
}
