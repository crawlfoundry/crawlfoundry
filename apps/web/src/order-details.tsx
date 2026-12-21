import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api.ts'
import { Badge, Button, Dialog, Loading } from '@crawlfoundry/ui'
import { dashboardStart, reportSpans } from '@crawlfoundry/contracts/monitoring'
import type { Order, OrderKind, OrderOrigin, OrderStatus } from '@crawlfoundry/contracts/orders'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { displayDate, elapsed, statusTone, usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { channels } from './keyword-orders-history.tsx'
import type { Label, Translate } from './messages.ts'
import { BudgetAmounts, euro, usd } from './order-money.tsx'
import { reportLink, reportNames, reportOwner } from './market-report-data.ts'
import { JobScheduleBackrefButton } from './automation-job-backref.tsx'

const kinds = {
  audit: 'audit',
  metrics: 'odMetrics',
  serp: 'odSerp',
  tracking: 'odTracking',
  domainSnapshot: 'odDomain',
  marketLinks: 'odLinks',
  visibility: 'odQuery',
} as const
const origins = { manual: 'odManual', schedule: 'odSchedule' } as const
const states = { waiting: 'koWaiting', partial: 'koPartial', checking: 'mlChecking' } as const
const tones = { ...statusTone, waiting: 'blue', partial: 'amber', checking: 'blue' } as const
export const orderKindLabel = (kind: OrderKind) => kinds[kind]
// A module order names its exact module instead of the generic purchase kind.
export function orderTitle({ kind, detail }: Order, t: Translate) {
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

type Detail = Order['detail']
const testOrder = (d: Detail) => 'simulated' in d && d.simulated
function billingLabel(d: Detail): Label | null {
  if (d.channel === 'audit' || d.channel === 'visibility') return null
  if (d.channel === 'market') return d.simulated ? null : 'odDirect'
  return channels[d.channel]
}

export function OrderCost({ order }: { order: Order }) {
  const { locale, t } = usePage()
  const d = order.detail
  function amount() {
    if (d.channel === 'selfhost' || (d.channel === 'market' && d.externalUsd != null)) {
      if (d.actualUsd != null) return usd(d.actualUsd, locale)
      if (order.status === 'unresolved' || (d.channel === 'market' && d.finishedAt !== null))
        return t('odNoAmount')
      return d.externalUsd == null ? t('odNoAmount') : '≈ ' + usd(d.externalUsd, locale)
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

function Charges({ order }: { order: Order }) {
  const { t, locale } = usePage()
  const d = order.detail
  const { chargedCents, maximumCents } = d
  if (maximumCents === null) return <p className="sub">{t('odHidden')}</p>
  const released =
    d.channel === 'audit'
      ? d.releasedCents
      : chargedCents !== null && 'simulated' in d && (d.simulated || d.channel === 'cloud')
        ? maximumCents - chargedCents
        : null
  const budget = 'budget' in d ? d.budget : undefined
  const directMarket = d.channel === 'market' && (!!budget || d.externalUsd != null)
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
            <dd>{t(billing)}</dd>
          </>
        )}
        {budget ? (
          <BudgetAmounts budget={budget} missing={missing} />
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
        {own && (
          <>
            {d.externalUsd != null && (
              <>
                <dt>{t('odEstimate')}</dt>
                <dd>{usd(d.externalUsd, locale)}</dd>
              </>
            )}
            <dt>{t('odExternal')}</dt>
            <dd>{d.actualUsd == null ? missing : usd(d.actualUsd, locale)}</dd>
          </>
        )}
        {released !== null && released > 0 && (
          <>
            <dt>{t('odReleased')}</dt>
            <dd>{euro(released, locale)}</dd>
          </>
        )}
        {d.priceVersion !== null && (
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
      ) : d.channel === 'market' ? (
        <p className="sub">{t('mlDirectBilling')}</p>
      ) : own ? (
        <p className="sub">{t('koOwnBilling')}</p>
      ) : null}
    </section>
  )
}

function Scope({ detail: d }: { detail: Detail }) {
  const { t, locale } = usePage()
  if (d.channel === 'audit') return null
  if (d.channel === 'visibility')
    return (
      <>
        <dt>{t('visModel')}</dt>
        <dd>
          <bdi>{d.model}</bdi>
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

function hint({ detail: d, status }: Order): Label | null {
  if (d.channel === 'visibility') {
    if (d.failure)
      return (
        {
          unavailable: 'visRunUnavailable',
          invalid: 'visRunInvalid',
          interrupted: 'visRunInterrupted',
          revoked: 'visRunRevoked',
          unresolved: 'visRunUnresolved',
        } as const
      )[d.failure]
    return status === 'completed' && !d.answerId ? 'visRunRemoved' : null
  }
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
    if (status === 'failed' && /[1-9]/.test(d.actualUsd ?? '')) return 'odChargedWithoutData'
    if (status === 'completed' && !d.documentId) return 'mkUnavailable'
    return null
  }
  if (status === 'partial') return 'koPartialHint'
  if (status === 'blocked') return 'koBlockedHint'
  if (status === 'acceptance_unknown' || status === 'waiting') return 'koAwait'
  return status === 'unresolved' || status === 'failed' ? 'koFollowUp' : null
}

type Props = { order: Order; site: WorkspaceOverview; close: () => void; openAudit: () => void }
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
    const query = reportLink(report, d.documentId, d, `${span ?? 480}` as const)
    return (
      <Button icon="next" onClick={() => openSite(site, '/domain', query)}>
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

export function OrderDetails(props: Props) {
  const { order, site, close } = props
  const { t, locale } = usePage()
  const [notice, setNotice] = useState<'copied' | 'copyFailed'>()
  if (order.workspaceId !== site.workspaceId) return null
  const d = order.detail
  const note = hint(order)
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
        {order.origin === 'schedule' && (
          <div>
            <JobScheduleBackrefButton workspaceId={order.workspaceId} jobId={order.operationId} />
          </div>
        )}
        <div>
          <div className="feature-row split">
            <strong>
              <bdi>{site.domain}</bdi>
            </strong>
            <OrderStatusBadge status={order.status} />
          </div>
          <div className="sub">
            <bdi>{site.organization}</bdi> · {t(orderOriginLabel(order.origin))} ·{' '}
            {order.agent ? <bdi>{order.agent.client}</bdi> : t('odPerson')}
          </div>
        </div>
        {note && <p>{t(note)}</p>}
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
              t('odPerson')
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
        <Result {...props} />
      </div>
    </Dialog>
  )
}
