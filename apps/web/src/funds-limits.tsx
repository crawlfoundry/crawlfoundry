import { useState } from 'react'
import type { Funds } from '@crawlfoundry/contracts/funds'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Field, Notice, Panel, Share } from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import { dailyLimit, hundredths } from './billing-report-data.ts'
import { Paged } from './paged.tsx'
import { limits, type Limit } from './spending-limits.ts'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { euro } from './order-money.tsx'

type Props = OrganizationPage & { funds: Funds }

export function LimitWarning({ funds, t, locale }: Props) {
  const current = dailyLimit(funds)
  if (!current?.warn) return null
  if (current.maximum === 0)
    return <Notice tone="amber" title={t('brZeroTitle')} description={t('brZeroNote')} />
  return current.remaining === 0 ? (
    <Notice tone="red" title={t('brBlocked')} description={t('brNext')} />
  ) : (
    <Notice
      tone="amber"
      title={t('brRemaining', { amount: euro(current.remaining, locale) })}
      description={t('brNear')}
    />
  )
}

const periods = {
  daily: 'fundsDaily',
  monthly: 'fundsMonthly',
  lifetime: 'fundsLifetime',
  parallel: 'fundsParallel',
} as const
const units = { jobs: 'jobs', pages: 'fundsUnitPages', cents: 'fundsUnitMoney' } as const

// `bar`: the chart above does not show the course of the month against its limit.
export function Limits(props: Props & { bar: boolean }) {
  const { funds, bar, t, locale, view } = props
  const { organization: o } = view
  const [more, setMore] = useState(false)
  const { monthly, daily, parallel, others } = limits(funds)
  const changeMonth = canAdminister(o)
  const changeDay = o.role === 'owner'
  if (!funds.limits.length && !funds.customerLimits?.length && !changeMonth) return null
  const money = (cents: number) => euro(cents, locale)
  const taken = (limit: Limit) => limit.consumed + limit.reserved
  const left = (limit: Limit) => {
    const ratio = taken(limit) / Math.max(1, limit.maximum)
    return (
      <div className="fd-right">
        <strong data-full={ratio >= 1 ? 'full' : ratio >= 0.8 ? 'near' : undefined}>
          {money(Math.max(0, limit.maximum - taken(limit)))}
        </strong>
        <span className="sub">{t('fundsFree')}</span>
      </div>
    )
  }
  const busy = parallel.filter((limit) => limit.reserved > 0 && limit.domain)
  return (
    <Panel
      title={t('fundsLimits')}
      className="fd-limits"
      tools={
        others.length > 0 && (
          <Button aria-haspopup="dialog" onClick={() => setMore(true)}>
            {t('fundsMoreLimits')}
          </Button>
        )
      }
    >
      <div className="fd-rows">
        <div className="fd-row">
          <div>
            <strong>
              {monthly ? t('fundsMonthLimit', { amount: money(monthly.maximum) }) : t('fundsMonthNone')}
            </strong>
            <span className="sub">
              {monthly
                ? t('fundsMonthUse', { used: money(monthly.consumed), held: money(monthly.reserved) })
                : t('fundsUnlimited')}
            </span>
          </div>
          {monthly && left(monthly)}
          {changeMonth && <ChangeLimit {...props} period="monthly" limit={monthly} />}
          {monthly && bar && (
            <div
              className="fd-meter"
              role="img"
              aria-label={t('fundsTakenOf', {
                amount: money(taken(monthly)),
                maximum: money(monthly.maximum),
              })}
            >
              <Share value={(100 * monthly.consumed) / Math.max(1, monthly.maximum)} />
              <Share value={(100 * monthly.reserved) / Math.max(1, monthly.maximum)} />
            </div>
          )}
        </div>
        <div className="fd-row">
          <div>
            <strong>
              {daily ? t('fundsDayLimit', { amount: money(daily.maximum) }) : t('fundsDayNone')}
            </strong>
            <span className="sub">
              {daily
                ? t('fundsDayUse', { amount: money(taken(daily)) })
                : t(monthly ? 'fundsOnlyMonth' : 'fundsUnlimited')}
            </span>
          </div>
          {daily && left(daily)}
          {changeDay && <ChangeLimit {...props} period="daily" limit={daily} />}
        </div>
        {parallel.length > 0 && (
          <div className="fd-row">
            <div>
              <strong>{t('fundsParallelJobs')}</strong>
              <span className="sub">
                {busy.length
                  ? t('fundsBusy', { sites: busy.map((limit) => limit.domain).join(', ') })
                  : t('fundsIdle')}
              </span>
            </div>
            <div className="fd-right">
              <strong>
                {Math.max(...parallel.map((limit) => limit.maximum)).toLocaleString(locale)}
              </strong>
              <span className="sub">{t('fundsPerSite')}</span>
            </div>
          </div>
        )}
      </div>
      {more && (
        <Dialog
          title={t('fundsMoreLimits')}
          close={() => setMore(false)}
          closeLabel={t('close')}
          dismissible
        >
          <Paged items={others} most={8}>
            {(shown) => (
              <dl className="fd-facts">
                {shown.map((limit) => {
                  const { domain, unit, period, maximum } = limit
                  const format = (n: number) => (unit === 'cents' ? money(n) : n.toLocaleString(locale))
                  return (
                    <div key={['customer' in limit ? limit.customer : domain, unit, period].join('/')}>
                      <dt>
                        {'name' in limit ? limit.name : (domain ?? t('organization'))}
                        <span className="sub">
                          {t(units[unit])}, {t(periods[period])}
                        </span>
                      </dt>
                      <dd>
                        {t('fundsTakenOf', { amount: format(taken(limit)), maximum: format(maximum) })}
                      </dd>
                    </div>
                  )
                })}
              </dl>
            )}
          </Paged>
        </Dialog>
      )}
    </Panel>
  )
}

const forms = {
  daily: {
    edit: 'brLimitEdit',
    create: 'brLimitCreate',
    info: 'brLimitInfo',
    field: 'brLimitAmount',
  },
  monthly: {
    edit: 'brMonthEdit',
    create: 'brMonthCreate',
    info: 'brMonthInfo',
    field: 'brMonthAmount',
  },
} as const

// Owners and admins change the monthly limit, only owners the daily one. The server
// checks both again.
function ChangeLimit({
  period,
  limit,
  change,
  t,
  locale,
  feed,
}: Props & { period: 'daily' | 'monthly'; limit: Limit | undefined }) {
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Label>()
  const form = forms[period]
  const title = t(limit ? form.edit : form.create)
  const amount = hundredths(draft ?? '')
  const below = period === 'daily' && limit ? limit.reserved + limit.consumed : 0
  const error =
    amount === null ? (draft ? 'brInvalid' : undefined) : amount < below ? 'brBelow' : problem
  function edit(value: string) {
    setDraft(value)
    setProblem(undefined)
  }
  async function save() {
    if (busy || amount === null || amount === limit?.maximum || error) return
    setBusy(true)
    try {
      await change(
        period === 'daily'
          ? { action: 'dailyLimit', maximumCents: amount }
          : { action: 'monthlyLimit', maximumCents: amount },
      )
      setDraft(undefined)
    } catch (e) {
      setProblem(e instanceof RequestError && e.code === 'limit_reached' ? 'brBelow' : errorLabel(e))
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    if (!busy) setDraft(undefined)
  }
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-label={title}
        onClick={() =>
          edit(
            limit
              ? (limit.maximum / 100).toLocaleString(locale, {
                  useGrouping: false,
                  minimumFractionDigits: 2,
                })
              : '',
          )
        }
      >
        {t(limit ? 'fundsChange' : 'fundsSet')}
      </Button>
      {draft !== undefined && (
        <Dialog title={title} close={close} closeLabel={t('close')}>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              save().catch(feed.fail)
            }}
          >
            <p className="sub">{t(form.info)}</p>
            <Field
              type="text"
              label={t(form.field)}
              value={draft}
              change={edit}
              maxLength={11}
              disabled={busy}
            />
            <p className="sub">{t('brLimitZero')}</p>
            {error && <Notice alert title={t(error)} />}
            <div className="actions end">
              <Button disabled={busy} onClick={close}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                type="submit"
                disabled={busy || amount === null || amount === limit?.maximum || !!error}
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
