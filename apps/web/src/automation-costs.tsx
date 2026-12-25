import { useEffect, useMemo, useReducer, useState } from 'react'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type {
  CostPreviewRequest,
  CostPreviewResponse,
  RunLine,
  ScheduleId,
  ScheduleRhythm,
  ScheduleScope,
} from '@crawlfoundry/contracts/automation'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { Button, Field, Icon, Notice } from '@crawlfoundry/ui'
import { automationApi, siteAccess } from './automation-api.ts'
import { AutoMeter, euroCents } from './automation-helpers.tsx'
import { displayDate, usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'
import { parseEurCents, shortPrice, usdCeiling } from './order-money.tsx'
import { lineLabels } from './purchase-preview.tsx'

// Both schedule ceilings are PostgreSQL integer columns.
const maximumCents = 2_147_483_647

function previewIssue(
  request: CostPreviewRequest,
  preview: CostPreviewResponse,
  domain: string | undefined,
): Label | undefined {
  if (preview.mode === 'quota') return request.toolKind === 'audit' ? undefined : 'koStale'
  if (
    request.toolKind === 'audit' ||
    preview.capPerRunCents !== request.capPerRunCents ||
    preview.capPerMonthCents !== request.capPerMonthCents
  )
    return 'koStale'
  if (
    request.toolKind === 'tracking' &&
    (preview.rateVersion === null || preview.priceValidUntil === null)
  )
    return 'autoNoTrackingPrice'
  if (request.toolKind === 'links' && preview.rateVersion === null)
    return domain && marketDomain(domain) !== domain ? 'autoNoLinksWww' : 'autoNoLinksPrice'
  return undefined
}

export function useScheduleCosts(
  workspaceId: WorkspaceId,
  scope: ScheduleScope,
  rhythm: ScheduleRhythm,
  excludeScheduleId: ScheduleId | undefined,
  initial: { capPerRunRaw: string; capPerMonthRaw: string },
) {
  const { data, t, locale } = usePage()
  const { session } = data.identity
  const access = siteAccess(data.sites, workspaceId)
  const domain = data.sites.find((s) => s.workspaceId === workspaceId)?.domain
  const isQuotaTool = scope.kind === 'audit'
  const isReport = scope.kind === 'reports'
  const isIndex = scope.kind === 'index'
  const isFree = isQuotaTool || isReport || isIndex
  const [capPerRunRaw, setCapPerRunRaw] = useState(initial.capPerRunRaw)
  const [capPerMonthRaw, setCapPerMonthRaw] = useState(initial.capPerMonthRaw)
  const capPerRunCents = isFree ? null : parseEurCents(capPerRunRaw, maximumCents)
  const capPerMonthCents = isFree ? null : parseEurCents(capPerMonthRaw, maximumCents)
  function checkCaps() {
    if (isFree) return null
    if (!capPerRunRaw.trim() || !capPerMonthRaw.trim()) return t('autoCapsRequired')
    if (capPerRunCents === null || capPerMonthCents === null)
      return t('autoInvalidCap', { maximum: euroCents(maximumCents, locale) })
    return capPerRunCents > capPerMonthCents ? t('autoCapsOrder') : null
  }
  const capProblem = checkCaps()
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  // A new draft invalidates the displayed price on render, before the next debounced request.
  const draft = useMemo(
    () => ({
      session,
      workspaceId,
      access,
      attempt,
      input: {
        toolKind: scope.kind,
        scope,
        rhythm,
        capPerRunCents,
        capPerMonthCents,
        ...(excludeScheduleId && { excludeScheduleId }),
      },
    }),
    [
      session,
      workspaceId,
      access,
      attempt,
      scope,
      rhythm,
      capPerRunCents,
      capPerMonthCents,
      excludeScheduleId,
    ],
  )
  const [result, setResult] = useState<{
    draft: typeof draft
    price?: CostPreviewResponse
    error?: unknown
  }>()
  useEffect(() => {
    if (capProblem) return
    let active = true
    const timer = setTimeout(() => {
      automationApi
        .preview(draft.session, draft.workspaceId, draft.input)
        .then((price) => {
          if (active) setResult({ draft, price })
        })
        .catch((error: unknown) => {
          if (active) setResult({ draft, error })
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [draft, capProblem])

  const settled = result?.draft === draft ? result : undefined
  const price = settled?.price
  const deadline = price?.priceValidUntil ?? Infinity
  const expired = useExpired(deadline)
  const issue = expired ? 'koExpired' : price && previewIssue(draft.input, price, domain)
  const preview = issue ? undefined : price
  // Recheck the deadline at the click even if a background tab delayed its timer.
  const current = () =>
    !!access && (isReport || isIndex || (!!preview && !capProblem && Date.now() < deadline))
  const monthCap = capPerMonthCents ?? 0
  const submitLabel = excludeScheduleId
    ? t('autoSaveSchedule')
    : isFree
      ? t('autoActivateFree', { amount: euroCents(0, locale) })
      : t('autoActivatePaid', { amount: euroCents(monthCap, locale) })
  return {
    access,
    capPerRunCents,
    capPerMonthCents,
    capPerRunRaw,
    capPerMonthRaw,
    setCapPerRunRaw,
    setCapPerMonthRaw,
    preview,
    issue,
    error: settled?.error,
    retry,
    current,
    isReport,
    isIndex,
    isLinks: scope.kind === 'links',
    isQuotaTool,
    capProblem,
    monthCap,
    submitLabel,
    nextRun: preview?.nextDates[0] ?? null,
  }
}

type Costs = ReturnType<typeof useScheduleCosts>
function Dates({ dates }: { dates: number[] }) {
  const { locale } = usePage()
  return (
    <span className="auto-date-chips">
      {dates.length > 0
        ? dates.slice(0, 4).map((d) => <span key={d}>{displayDate(d, locale)}</span>)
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

// Keep both editable limits mounted while a new price is pending or unavailable.
function PriceGrid({ costs }: { costs: Costs }) {
  const { t, locale } = usePage()
  const { preview, monthCap, capPerRunRaw, setCapPerRunRaw, capPerMonthRaw, setCapPerMonthRaw } = costs
  const shown = preview?.mode === 'cents' ? preview : undefined
  return (
    <div className="auto-cost-grid">
      <dl className="auto-cost-box">
        {shown ? (
          <>
            <div>
              <dt>{t('autoPricePerRun')}</dt>
              <dd>{euroCents(shown.pricePerRunCents, locale)}</dd>
            </div>
            {shown.lines && <RunLines lines={shown.lines} />}
            <div>
              {costs.isLinks ? (
                <>
                  <dt>{t('autoLinksRows')}</dt>
                  <dd>{t('autoLinksRowsMax', { count: shown.itemCount })}</dd>
                </>
              ) : (
                <>
                  <dt>{t('autoKeywordsMatched', { count: shown.itemCount })}</dt>
                  <dd>{t('autoCachedFree', { count: shown.cachedCount })}</dd>
                </>
              )}
            </div>
            <div className="is-total">
              <dt>{t('autoMonthRuns', { count: shown.runsInMonth })}</dt>
              <dd>{euroCents(shown.thisScheduleMonthCents, locale)}</dd>
            </div>
          </>
        ) : (
          <div>
            <dt>{t('autoPricePerRun')}</dt>
            <dd>{costs.issue || costs.capProblem || costs.error !== undefined ? '–' : t('loading')}</dd>
          </div>
        )}
      </dl>
      <dl className="auto-cost-box">
        <div>
          <dt>{t('autoCapPerMonth')}</dt>
          <dd>
            <span className="auto-field-tiny">
              <Field
                type="text"
                label={t('autoCapPerMonth')}
                value={capPerMonthRaw}
                change={setCapPerMonthRaw}
              />
            </span>
          </dd>
        </div>
        <div>
          <dt>{t('autoCapPerRun')}</dt>
          <dd>
            <span className="auto-field-tiny">
              <Field
                type="text"
                label={t('autoCapPerRun')}
                value={capPerRunRaw}
                change={setCapPerRunRaw}
              />
            </span>
          </dd>
        </div>
        <div>
          <dt>{t('autoPayer')}</dt>
          <dd>{shown?.payerName ?? '–'}</dd>
        </div>
        {shown?.availableCents !== null && (
          <div>
            <dt>{t('autoAvailable')}</dt>
            <dd>{shown ? euroCents(shown.availableCents, locale) : '–'}</dd>
          </div>
        )}
      </dl>
      <dl className="auto-cost-box">
        <div className="is-stack">
          <dt>{t('autoNextDates')}</dt>
          <dd>
            <Dates dates={shown?.nextDates ?? []} />
          </dd>
        </div>
        {shown && (
          <>
            <div className="is-meter">
              <dt>
                {t('autoBudgetUsed', {
                  spent: euroCents(shown.monthSpentCents, locale),
                  planned: euroCents(shown.monthPlannedCents, locale),
                })}
              </dt>
              <dd>
                <AutoMeter
                  used={shown.monthSpentCents}
                  planned={shown.monthPlannedCents}
                  limit={Math.max(1, monthCap)}
                />
              </dd>
            </div>
            <div className="is-total">
              <dt>
                {shown.exceedsMonthCap || shown.exceedsRunCap || shown.exceedsBalance
                  ? t('autoBudgetWarn')
                  : t('autoStaysUnderCap')}
              </dt>
              <dd>{euroCents(monthCap, locale)}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  )
}

function QuotaGrid({
  shown,
  domain,
  maxPages,
}: {
  shown: Extract<CostPreviewResponse, { mode: 'quota' }>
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
              used: shown.siteUsedThisMonth,
              planned: shown.sitePlannedThisMonth,
              limit: shown.siteLimit,
            })}
          </dd>
        </div>
        <div>
          <dt>{t('autoAccountQuota')}</dt>
          <dd>
            {t('autoQuotaOf', {
              used: shown.accountUsedThisMonth,
              planned: shown.accountPlannedThisMonth,
              limit: shown.accountLimit,
            })}
          </dd>
        </div>
        <div>
          <dt>{t('autoThisScheduleMonth')}</dt>
          <dd>{t('autoRunsCount', { count: shown.thisScheduleRunsInMonth })}</dd>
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
            <AutoMeter
              used={shown.siteUsedThisMonth}
              planned={shown.sitePlannedThisMonth}
              limit={shown.siteLimit}
            />
          </dd>
        </div>
        <div className="is-meter">
          <dt>{t('autoAccountQuota')}</dt>
          <dd>
            <AutoMeter
              used={shown.accountUsedThisMonth}
              planned={shown.accountPlannedThisMonth}
              limit={shown.accountLimit}
            />
          </dd>
        </div>
        <div className="is-total">
          <dt>{t('autoQuotaLeft')}</dt>
          <dd>
            {t('autoRunsCount', {
              count: Math.max(0, shown.siteLimit - shown.siteUsedThisMonth - shown.sitePlannedThisMonth),
            })}
          </dd>
        </div>
      </dl>
      <dl className="auto-cost-box">
        <div className="is-stack">
          <dt>{t('autoNextDates')}</dt>
          <dd>
            <Dates dates={shown.nextDates} />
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
  const { preview: shown, error, issue, retry, isQuotaTool, capProblem } = costs
  if (costs.isReport) return <Notice tone="teal" icon="wallet" title={t('autoReportFree')} />
  if (costs.isIndex) return <Notice tone="teal" icon="wallet" title={t('autoIndexFree')} />
  if (isQuotaTool && !shown && !issue && error === undefined) return null
  return (
    <section className="auto-modal-cost" aria-label={t('autoSectionCostsQuota')}>
      <h3>
        <Icon name="wallet" />
        {isQuotaTool ? t('autoTariffRules') : t('autoCosts')}
        <small className="sub">
          {shown?.mode === 'quota'
            ? t('autoQuotaRule', { site: shown.siteLimit, account: shown.accountLimit })
            : shown?.mode === 'cents' && shown.priceValidUntil
              ? t('autoPriceBinding', { date: displayDate(shown.priceValidUntil, locale) })
              : ''}
        </small>
      </h3>
      {error !== undefined && <LoadProblem error={error} retry={retry} />}
      {issue && (
        <Notice
          tone="amber"
          icon="warning"
          title={t(issue)}
          action={
            <Button icon="refresh" onClick={retry}>
              {t('retry')}
            </Button>
          }
        />
      )}
      {shown?.mode === 'quota' && <QuotaGrid shown={shown} domain={domain} maxPages={maxPages} />}
      {!isQuotaTool && <PriceGrid costs={costs} />}
      {shown?.mode === 'quota' && (shown.exceedsSiteQuota || shown.exceedsAccountQuota) && (
        <Notice tone="amber" icon="warning" title={t('autoQuotaWarn')} />
      )}
      {capProblem && <Notice tone="amber" icon="warning" title={capProblem} />}
    </section>
  )
}
