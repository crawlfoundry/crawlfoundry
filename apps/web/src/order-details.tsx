import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api.ts'
import { Badge, Button, Dialog, Loading } from '@crawlfoundry/ui'
import { dashboardStart, reportSpans } from '@crawlfoundry/contracts/monitoring'
import type {
  BundleOrder,
  Order,
  OrderKind,
  OrderOrigin,
  OrderStatus,
} from '@crawlfoundry/contracts/orders'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { displayDate, elapsed, statusTone, usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { channelPayer } from './balance-wording.ts'
import { channels } from './keyword-orders-history.tsx'
import type { Label, Translate } from './messages.ts'
import { BudgetAmounts, euro, SupplierAmount } from './order-money.tsx'
import { reportLink, reportNames, reportOwner } from './market-report-data.ts'
import { useFailureLabel } from './failure-reasons.ts'
import { RunLines } from './visibility-run-lines.tsx'
import { JobScheduleBackrefButton } from './automation-job-backref.tsx'
import { refusalHints, visibilityRunHint } from './visibility-run-hint.ts'
import { volumeHint } from './local-volume-hint.ts'
import { AnswerLink, MarketLink, SupplierLink } from './provider-link.tsx'

const kinds = {
  audit: 'audit',
  metrics: 'odMetrics',
  serp: 'odSerp',
  tracking: 'odTracking',
  domainSnapshot: 'odDomain',
  marketLinks: 'odLinks',
  visibility: 'odQuery',
  companyBrief: 'odBrief',
  reviewAnswer: 'odReviewAnswer',
  websiteAnalysis: 'odWebsiteAnalysis',
  answerLab: 'odAnswerLab',
  contentComparison: 'odContentComparison',
  studyWording: 'odStudyWording',
  localVolume: 'odVolume',
  area: 'fundsArea',
  discovery: 'fundsDiscovery',
  agent: 'fundsAgent',
  domainCheck: 'odDomainCheck',
  linkCheck: 'linkCheck',
} as const satisfies Record<OrderKind, Label>
const origins = { manual: 'odManual', schedule: 'odSchedule', automatic: 'odAutomatic' } as const
const states = { waiting: 'koWaiting', partial: 'koPartial', checking: 'mlChecking' } as const
const tones = { ...statusTone, waiting: 'blue', partial: 'amber', checking: 'blue' } as const
export const orderKindLabel = (kind: OrderKind) => kinds[kind]
export type SingleOrder = Exclude<Order, BundleOrder>
const bundles = {
  domain: 'odBundleDomain',
  links: 'odBundleLinks',
  competitors: 'odBundleCompetitors',
  missing: 'odBundleMissing',
} as const
// A module order names its exact module instead of the generic purchase kind.
export function orderTitle(order: Order, t: Translate) {
  if (order.kind === 'bundle') return t(bundles[order.detail.name])
  const { kind, detail } = order
  return detail.channel === 'market' && detail.report
    ? t(reportNames[detail.report.type])
    : t(orderKindLabel(kind))
}
export const orderOriginLabel = (origin: OrderOrigin) => origins[origin]
export function orderStatusLabel(status: OrderStatus): Label {
  return status === 'waiting' || status === 'partial' || status === 'checking' ? states[status] : status
}
export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const { t } = usePage()
  return <Badge tone={tones[status]}>{t(orderStatusLabel(status))}</Badge>
}

type Detail = SingleOrder['detail']
const testOrder = (d: Order['detail']) => 'simulated' in d && d.simulated
const fromBalance = (d: Detail) => d.channel === 'brief' && d.priceVersion !== null
function receiptPayer(d: Detail) {
  if (d.channel === 'market' || d.channel === 'localVolume') return d.payer
  if (d.channel === 'selfhost' || d.channel === 'cloud' || d.channel === 'connect')
    return channelPayer[d.channel]
  return undefined
}

function billingLabel(d: Detail): Label | null {
  if (testOrder(d)) return null
  if (d.channel === 'work' || d.channel === 'audit' || d.channel === 'visibility') return null
  if (d.channel === 'brief') return fromBalance(d) ? channels.cloud : 'odDirect'
  if (d.channel === 'visibilityRun') return d.payer === 'operator' ? 'odDirect' : null
  if (d.channel === 'market' || d.channel === 'localVolume') {
    if (d.payer === 'wallet') return channels.cloud
    if (d.payer === 'connect') return channels.connect
    return d.payer === 'supplier' || d.externalUsd != null || ('budget' in d && d.budget)
      ? 'odDirect'
      : null
  }
  return channels[d.channel]
}

export function OrderCost({ order }: { order: Order }) {
  const { locale, t } = usePage()
  const d = order.detail
  function amount() {
    const market = d.channel === 'market' || d.channel === 'bundle' || d.channel === 'localVolume'
    if (d.channel === 'selfhost' || (market && d.externalUsd != null)) {
      // Use a single fallback rate only when all parts of the bundle share it.
      const budget = 'budget' in d ? d.budget : undefined
      const rates =
        d.channel === 'bundle' ? new Set(d.parts.map((p) => p.detail.budget?.eurPerUsd)) : null
      const [rate] = rates?.size === 1 ? rates : []
      const source = { workspaceId: order.workspaceId, rate: budget?.eurPerUsd ?? rate }
      const direct = d.channel !== 'selfhost'
      if (d.actualUsd != null)
        return (
          <SupplierAmount
            {...source}
            value={d.actualUsd}
            cents={budget?.usedCents ?? (direct ? d.chargedCents : null)}
          />
        )
      if (order.status === 'unresolved' || (market && d.finishedAt !== null)) return t('odNoAmount')
      if (d.externalUsd == null) return t('odNoAmount')
      return (
        <SupplierAmount
          {...source}
          value={d.externalUsd}
          cents={budget?.maximumCents ?? (direct ? d.maximumCents : null)}
          maximum
          label={(amount) => '≈ ' + amount}
        />
      )
    }
    if (d.chargedCents !== null) return euro(d.chargedCents, locale)
    if (d.maximumCents === null) return t('odHidden')
    if (order.status === 'unresolved') return t('odNoAmount')
    return t('odLimit', { price: euro(d.maximumCents, locale) })
  }
  return (
    <span>
      {testOrder(d) && t('odTest') + ' · '}
      {amount()}
    </span>
  )
}

// What was held and not used in the end.
function releasedCents(d: Detail, maximumCents: number) {
  if (d.channel === 'audit') return d.releasedCents
  if (d.chargedCents === null) return null
  if (d.channel === 'visibilityRun')
    return d.payer === 'wallet' ? maximumCents - d.chargedCents - (d.restCents ?? 0) : null
  return fromBalance(d) || ('simulated' in d && (d.simulated || d.channel === 'cloud'))
    ? maximumCents - d.chargedCents
    : null
}

// What the supplier invoices the operator for it, beside what the platform charged.
function SupplierCharge({
  charge,
  workspaceId,
  held,
  missing,
}: {
  charge: Pick<SingleOrder['detail'], 'chargedCents' | 'maximumCents'> & {
    externalUsd?: string | null | undefined
    actualUsd?: string | null | undefined
  }
  workspaceId: SingleOrder['workspaceId']
  held: boolean
  missing: string
}) {
  const { t } = usePage()
  const { externalUsd, actualUsd, chargedCents, maximumCents } = charge
  return (
    <>
      {externalUsd != null && (
        <>
          <dt>{t('odEstimate')}</dt>
          <dd>
            <SupplierAmount
              value={externalUsd}
              workspaceId={workspaceId}
              maximum
              cents={held ? maximumCents : null}
            />
          </dd>
        </>
      )}
      <dt>{t('odExternal')}</dt>
      <dd>
        {actualUsd == null ? (
          missing
        ) : (
          <SupplierAmount
            value={actualUsd}
            workspaceId={workspaceId}
            cents={held ? chargedCents : null}
          />
        )}
      </dd>
    </>
  )
}

function Charges({ order }: { order: SingleOrder }) {
  const { t, locale } = usePage()
  const d = order.detail
  const { chargedCents, maximumCents } = d
  if (maximumCents === null) return <p className="sub">{t('odHidden')}</p>
  const released = releasedCents(d, maximumCents)
  const budget = 'budget' in d ? d.budget : undefined
  const directMarket =
    (d.channel === 'brief' && !fromBalance(d)) ||
    (d.channel === 'market' && (!!budget || d.externalUsd != null)) ||
    (d.channel === 'localVolume' && !d.simulated && d.externalUsd !== null)
  const own = d.channel === 'selfhost' || directMarket
  const platformCharge = directMarket ? 0 : chargedCents
  const pending = ['queued', 'running', 'checking', 'waiting', 'acceptance_unknown'].includes(
    order.status,
  )
  const missing = t(pending ? 'koOpenAmount' : 'odNoAmount')
  const billing = billingLabel(d)
  return (
    <section className="ko-summary">
      <div className="feature-row split">
        <strong>{t(own ? 'odPlatform' : 'koBilled')}</strong>
        <strong>{platformCharge === null ? missing : euro(platformCharge, locale)}</strong>
      </div>
      <dl className="confirmation">
        {billing && (
          <>
            <dt>{t('odBilling')}</dt>
            <dd>{t(billing, undefined, receiptPayer(d))}</dd>
          </>
        )}
        {budget ? (
          <BudgetAmounts
            budget={budget}
            usd={'externalUsd' in d ? d.externalUsd : null}
            actualUsd={'actualUsd' in d ? d.actualUsd : null}
            missing={missing}
          />
        ) : (
          <>
            <dt>{t(directMarket ? 'odBudgetHeld' : own ? 'koPlatformPrice' : 'koPrice')}</dt>
            <dd>{euro(maximumCents, locale)}</dd>
            {directMarket && chargedCents !== null && (
              <>
                <dt>{t('odBudgetUsed')}</dt>
                <dd>{euro(chargedCents, locale)}</dd>
              </>
            )}
          </>
        )}
        {own && !budget && d.channel !== 'brief' && (
          <SupplierCharge
            charge={d}
            workspaceId={order.workspaceId}
            held={directMarket}
            missing={missing}
          />
        )}
        {released !== null && released > 0 && (
          <>
            <dt>{t('odReleased')}</dt>
            <dd>{euro(released, locale)}</dd>
          </>
        )}
        {'priceVersion' in d && d.priceVersion !== null && (
          <>
            <dt>{t('fundsPriceVersion')}</dt>
            <dd>{d.priceVersion}</dd>
          </>
        )}
      </dl>
      {testOrder(d) ? (
        <p className="sub">{t('koSimulation')}</p>
      ) : budget || directMarket ? (
        <p className="sub">{t('odBudgetNote')}</p>
      ) : (d.channel === 'market' || d.channel === 'localVolume') && d.payer ? (
        <p className="sub">{t('mlDirectBilling', undefined, d.payer)}</p>
      ) : own ? (
        <p className="sub">{t('koOwnBilling', undefined, 'supplier')}</p>
      ) : null}
    </section>
  )
}

const briefSources = {
  stored: 'audit',
  address: 'abPage',
  document: 'abFile',
  review: 'odReview',
  analysis: 'abPage',
  answer_lab: 'odAnswerLab',
  comparison: 'odContentComparison',
  study: 'odStudyWording',
} as const satisfies Record<Extract<Detail, { channel: 'brief' }>['source'], Label>
function Scope({ detail: d }: { detail: Detail }) {
  const { t, locale } = usePage()
  if (d.channel === 'audit' || d.channel === 'work') return null
  if (d.channel === 'brief')
    return (
      <>
        <dt>{t('odBriefSource')}</dt>
        <dd>{t(briefSources[d.source])}</dd>
      </>
    )
  if (d.channel === 'localVolume')
    return (
      <>
        <dt>{t('odVolumePlace')}</dt>
        <dd>
          <bdi>{d.place}</bdi>
        </dd>
        <dt>{t('odMarket')}</dt>
        <dd>{d.market + ' · ' + d.language}</dd>
        <dt>{t('odRequest')}</dt>
        <dd>{t('koCount', { count: d.requested })}</dd>
        <dt>{t('odDelivered')}</dt>
        <dd>{d.delivered}</dd>
      </>
    )
  if (d.channel === 'visibility')
    return (
      <>
        <dt>{t('visModel')}</dt>
        <dd>
          <bdi>{d.model}</bdi>
        </dd>
      </>
    )
  if (d.channel === 'visibilityRun')
    return (
      <>
        <dt>{t('vsAnswers')}</dt>
        <dd>
          <RunLines lines={d.lines} running={d.finishedAt === null} />
        </dd>
      </>
    )
  if (d.channel === 'market') {
    const { market, language, device, location } = d.market
    return (
      <>
        {d.report && (
          <>
            <dt>{t('odModule')}</dt>
            <dd>{t(reportNames[d.report.type])}</dd>
          </>
        )}
        <dt>{t('odTarget')}</dt>
        <dd>
          <bdi>{d.domain}</bdi>
          {d.refresh && ' · ' + t('mlRefresh')}
        </dd>
        {d.report?.rival && (
          <>
            <dt>{t('mrRival')}</dt>
            <dd>
              <bdi>{d.report.rival}</bdi>
            </dd>
          </>
        )}
        {d.scheduledAt !== undefined && (
          <>
            <dt>{t('odScheduled')}</dt>
            <dd>{displayDate(d.scheduledAt, locale)}</dd>
          </>
        )}
        {d.seriesId && (
          <>
            <dt>{t('odScheduleId')}</dt>
            <dd>
              <code>{d.seriesId}</code>
            </dd>
          </>
        )}
        <dt>{t('odMarket')}</dt>
        <dd>
          {[market, language, t(device === 'mobile' ? 'kwMobile' : 'kwDesktop'), location]
            .filter(Boolean)
            .join(' · ')}
        </dd>
        <dt>{t('odPeriod')}</dt>
        <dd>
          {formatDay(d.from, locale)} – {formatDay(d.to, locale)}
        </dd>
        <dt>{t('odRows')}</dt>
        <dd>{d.rows.toLocaleString(locale)}</dd>
      </>
    )
  }
  return (
    <>
      <dt>{t('odRequest')}</dt>
      <dd>
        {t('koCount', { count: d.requested })}
        {d.depth !== null && ' · ' + t('koDepth', { count: d.depth })}
      </dd>
      <dt>{t('odCached')}</dt>
      <dd>{d.cached}</dd>
      <dt>{t('odDelivered')}</dt>
      <dd>{d.delivered}</dd>
      {d.scheduledAt !== null && (
        <>
          <dt>{t('odScheduled')}</dt>
          <dd>{displayDate(d.scheduledAt, locale)}</dd>
        </>
      )}
      {(d.scheduleId ?? d.campaignId) && (
        <>
          <dt>{t('odScheduleId')}</dt>
          <dd>
            <code>{d.scheduleId ?? d.campaignId}</code>
          </dd>
        </>
      )}
    </>
  )
}

function briefHint(
  d: Extract<SingleOrder['detail'], { channel: 'brief' }>,
  status: SingleOrder['status'],
): Label | null {
  if (d.result === 'model_price' && d.chargedCents === 0) return 'aiModelPrice'
  if (status === 'unresolved') return 'odBriefOpen'
  if (d.result !== 'little') return null
  if (d.source === 'review') return 'odReviewAnswerLittle'
  return d.source === 'comparison' ? 'odComparisonLittle' : 'odBriefLittle'
}

export function orderHint(
  { detail: d, status }: SingleOrder,
  failure: ReturnType<typeof useFailureLabel>,
): Label | null {
  if (d.channel === 'work') return null
  if (d.channel === 'brief') return briefHint(d, status)
  if (d.channel === 'localVolume') return volumeHint(d, status) ?? (d.failure && failure(d.failure))
  if (d.channel === 'visibility') {
    if (d.failure)
      return (
        {
          ...refusalHints,
          unavailable: 'visRunUnavailable',
          invalid: 'visRunInvalid',
          interrupted: 'visRunInterrupted',
          revoked: 'visRunRevoked',
          unresolved: 'visRunUnresolved',
          empty: 'vsGapEmpty',
        } as const
      )[d.failure]
    return status === 'completed' && !d.answerId ? 'visRunRemoved' : null
  }
  if (d.channel === 'visibilityRun') return visibilityRunHint(d.lines, status)
  if (d.channel === 'audit') {
    if (d.cancelRequested && status !== 'cancelled') return 'cancellingAudit'
    if (d.reason === 'access_changed') return 'accessChanged'
    if (d.reason === 'timed_out') return 'timeOut'
    if (d.reason === 'check_failed') return 'failedCheck'
    return d.reason
  }
  if (d.channel === 'market') {
    if (status === 'checking') return 'odChecking'
    if (status === 'unresolved') return 'mlUnresolved'
    if (d.kept) return 'odAnswerKept'
    if (status === 'failed' && /[1-9]/.test(d.actualUsd ?? '')) return 'odChargedWithoutData'
    // The same plain reason the website shows in place of the missing report.
    if (d.failure) return failure(d.failure)
    if (status === 'completed' && !d.documentId) return 'mkUnavailable'
    return null
  }
  if (status === 'partial') return 'koPartialHint'
  if (status === 'unresolved') return 'koFollowUp'
  if (status === 'blocked') return d.failure ? failure(d.failure) : 'koBlockedHint'
  if (d.failure) return failure(d.failure)
  if (status === 'acceptance_unknown' || status === 'waiting') return 'koAwait'
  return status === 'failed' ? 'koFollowUp' : null
}

type Props = { order: SingleOrder; site: WorkspaceOverview; close: () => void; openAudit: () => void }
function KeywordTargets({ order, site }: Pick<Props, 'order' | 'site'>) {
  const { data, t, openSite, generation } = usePage()
  const request = useQuery({
    queryKey: [
      'keyword-receipt',
      data.identity.session,
      generation,
      site.workspaceId,
      order.kind,
      order.operationId,
    ],
    queryFn: ({ signal }) =>
      data.view
        ? api.orders(
            data.identity.session,
            {
              view: data.view,
              workspaceId: site.workspaceId,
              kind: order.kind,
              receipt: order.operationId,
            },
            signal,
          )
        : null,
    gcTime: 0,
    retry: false,
    enabled: !!data.view,
  })
  const detail = request.data?.rows[0]?.detail
  if (request.isLoading) return <Loading label={t('loading')} />
  if (request.isError || !detail || !('targets' in detail) || !detail.targets)
    return <p className="sub">{t('notAvailable')}</p>
  return (
    <section className="stack">
      <strong>{t('keywords')}</strong>
      {detail.targets.map((k) => (
        <Button
          variant="link"
          key={k.id}
          onClick={() =>
            openSite(site, '/keyword', {
              term: k.id,
              origin: order.kind === 'tracking' ? 'tracking' : 'database',
            })
          }
        >
          <bdi>{k.phrase}</bdi> · {k.market} · {k.language} ·{' '}
          {t(k.device === 'mobile' ? 'kwMobile' : 'kwDesktop')}
        </Button>
      ))}
      {detail.targets.length < detail.requested && <p className="sub">{t('odMissing')}</p>}
    </section>
  )
}

function Result({ order, site, openAudit }: Props) {
  const { t, openSite } = usePage()
  const d = order.detail
  if (d.channel === 'audit')
    return (
      <Button icon="next" onClick={openAudit}>
        {t('openRun')}
      </Button>
    )
  if (d.channel === 'visibility' && d.promptId && site.modules?.includes('visibility')) {
    const entry = d.promptId
    return (
      <Button icon="next" onClick={() => openSite(site, '/ki/prompts', { entry })}>
        {t('odPrompt')}
      </Button>
    )
  }
  if (d.channel === 'visibilityRun' && site.modules?.includes('visibility'))
    return (
      <Button icon="next" onClick={() => openSite(site, '/ki/tracking', { ansicht: 'automation' })}>
        {t('vsOpenRuns')}
      </Button>
    )
  if ('targets' in d) return <KeywordTargets order={order} site={site} />
  if (d.channel !== 'market' || !d.documentId) return null
  const links = order.kind === 'marketLinks'
  const { report } = d
  // A module receipt opens its own module. Explain a missing module before any click.
  if (report && !site.modules?.includes(reportOwner(report.type)))
    return <p className="sub">{t('odModuleBlocked')}</p>
  if (!report && !site.modules?.includes(links ? 'backlinks' : 'competition')) return null
  const { market, language, device, location } = d.market
  const now = Date.now()
  const span = reportSpans.find((days) => dashboardStart(now, days) <= Date.parse(d.from))
  if (!span && dashboardStart(now, 480) > Date.parse(d.to))
    return <p className="sub">{t('odOutsideRange')}</p>
  if (report) {
    const place = reportLink(report, d.documentId, d, `${span ?? 480}` as const)
    return (
      <Button icon="next" onClick={() => openSite(site, place.path, place.search)}>
        {t('odOpenModule', { name: t(reportNames[report.type]) })}
      </Button>
    )
  }
  const target = {
    term: d.domain,
    kwMarket: market,
    kwLanguage: language,
    kwDevice: device,
    kwLocation: location ?? undefined,
    zeit: `${span ?? 480}` as const,
  }
  const id = d.documentId
  return (
    <Button
      icon="next"
      onClick={() =>
        links
          ? openSite(site, '/backlinks', { ...target, ansicht: 'links', linkDoc: id })
          : openSite(site, '/domain', { ...target, marketDoc: id })
      }
    >
      {t('mlResult')}
    </Button>
  )
}

// Only where the order names whose account it needs.
function AccountLink({ detail: d }: { detail: Detail }) {
  if ('supplier' in d) return <MarketLink issue={d} />
  if (d.channel === 'localVolume' && d.externalUsd !== null)
    return d.failure === 'balance' ? (
      <SupplierLink supplier="dataforseo" need="credits" />
    ) : (
      d.failure === 'account' && <SupplierLink supplier="dataforseo" need="access" />
    )
  if (d.channel !== 'visibilityRun' || d.payer !== 'operator') return null
  const missing = d.lines.filter((line) => line.missing > 0)
  const reason = (['balance', 'access', 'provider_limit', 'busy'] as const).find((known) =>
    missing.some((line) => line.reason === known),
  )
  const refused = missing.filter((line) => line.reason === reason)
  return <AnswerLink providers={refused.map((line) => line.provider)} reason={reason} />
}

export function OrderDetails(
  props: Omit<Props, 'site'> & { site: WorkspaceOverview | undefined; organization?: string },
) {
  const { order, site, close } = props
  const { t, locale } = usePage()
  const failure = useFailureLabel()
  const [notice, setNotice] = useState<'copied' | 'copyFailed'>()
  if (order.workspaceId !== (site?.workspaceId ?? null)) return null
  const d = order.detail
  const note = orderHint(order, failure)
  const person = order.kind === 'agent' ? (order.detail.subject ?? t('agAgent')) : t('odPerson')
  const copy = () => {
    if (!navigator.clipboard) return setNotice('copyFailed')
    navigator.clipboard.writeText(order.operationId).then(
      () => setNotice('copied'),
      () => setNotice('copyFailed'),
    )
  }
  return (
    <Dialog
      dismissible
      title={[t('odReceipt'), orderTitle(order, t)].join(' · ')}
      close={close}
      closeLabel={t('close')}
    >
      <div className="stack">
        {order.origin === 'schedule' && order.workspaceId && (
          <div>
            <JobScheduleBackrefButton workspaceId={order.workspaceId} jobId={order.operationId} />
          </div>
        )}
        <div>
          <div className="feature-row split">
            <strong>
              <bdi>
                {site?.domain ?? (d.channel === 'work' ? d.subject : null) ?? props.organization}
              </bdi>
            </strong>
            <OrderStatusBadge status={order.status} />
          </div>
          <div className="sub">
            <bdi>{site?.organization ?? props.organization}</bdi> · {t(orderOriginLabel(order.origin))} ·{' '}
            {order.agent ? <bdi>{order.agent.client}</bdi> : person}
          </div>
        </div>
        {note && (
          <div className="linked-pair">
            <p>{t(note, undefined, receiptPayer(d))}</p>
            <AccountLink detail={d} />
          </div>
        )}
        <Charges order={order} />
        <dl className="confirmation">
          <Scope detail={d} />
          <dt>{t('odTriggeredBy')}</dt>
          <dd>
            {order.agent ? (
              <>
                <bdi>{order.agent.client}</bdi> · {order.agent.kind.toUpperCase()}
              </>
            ) : (
              person
            )}
          </dd>
          {order.agent && (
            <>
              <dt>{t('odGrantId')}</dt>
              <dd>
                <code>{order.agent.id}</code>
              </dd>
            </>
          )}
          <dt>{t('odCreated')}</dt>
          <dd>{displayDate(order.createdAt, locale)}</dd>
          {d.channel === 'audit' && d.startedAt !== null && (
            <>
              <dt>{t('started')}</dt>
              <dd>{displayDate(d.startedAt, locale)}</dd>
            </>
          )}
          {'sentAt' in d && d.sentAt !== null && (
            <>
              <dt>{t('odSent')}</dt>
              <dd>{displayDate(d.sentAt, locale)}</dd>
            </>
          )}
          {d.finishedAt !== null && (
            <>
              <dt>{t('odFinished')}</dt>
              <dd>{displayDate(d.finishedAt, locale)}</dd>
              <dt>{t('odDuration')}</dt>
              <dd>{elapsed(order.createdAt, d.finishedAt, locale)}</dd>
            </>
          )}
        </dl>
        {'nextCheckAt' in d && d.nextCheckAt !== null && d.finishedAt === null && (
          <p className="sub">{t('koNext', { date: displayDate(d.nextCheckAt, locale) })}</p>
        )}
        <div className="ko-summary">
          <div className="feature-row split">
            <strong>{t('koOrderId')}</strong>
            <Button icon="copy" variant="link" onClick={copy}>
              {t('odCopy')}
            </Button>
          </div>
          <code>{order.operationId}</code>
          <span role="status">{notice && t(notice)}</span>
        </div>
        {site && <Result {...props} site={site} />}
      </div>
    </Dialog>
  )
}
