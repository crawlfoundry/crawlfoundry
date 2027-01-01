import type { MarketSeries } from '@crawlfoundry/contracts/market-series'
import { Badge, Notice, StepForm } from '@crawlfoundry/ui'
import { Hint, seesRest } from './budget-parts.tsx'
import { usePage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { euro, invoiceOf, Price } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { CampaignMarket, intervals, utc } from './series-cadence.tsx'
import type { Target } from './market-series-data.ts'

export function SeriesTarget({ domain, market }: Target) {
  return (
    <div>
      <strong>
        <bdi>{domain}</bdi>
      </strong>
      <div className="sub">
        Google · <CampaignMarket market={market} />
      </div>
    </div>
  )
}

export function SeriesTerms({ plan, review = false }: { plan: MarketSeries; review?: boolean }) {
  const { t, site, data, locale } = usePage()
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const { maximumRuns, pricing, maximumCents, totalCents, totalExternalUsd } = plan
  return (
    <>
      <div className="feature-row split">
        <strong>
          {t(intervals[plan.cadence])} · {t('rcChecks', { count: maximumRuns })}
        </strong>
        {plan.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      </div>
      <p className="sub">
        {t('dsRowLimit', { rows: plan.rows })} {pricing && t('mlCountryRanks')}
      </p>
      <dl className="confirmation">
        <dt>{t('rcPerRun')}</dt>
        <dd>
          <Price invoice={pricing && invoiceOf(pricing, plan.rows)}>{euro(maximumCents, locale)}</Price>
        </dd>
        <dt>{t('dsBudget')}</dt>
        <dd>
          <strong>
            <Price
              invoice={
                pricing && totalExternalUsd !== null
                  ? { usd: totalExternalUsd, rate: pricing.eurPerUsd }
                  : undefined
              }
            >
              {euro(totalCents, locale)}
            </Price>
          </strong>
        </dd>
        {review && (
          <>
            <dt>{t('mlBalance')}</dt>
            <dd>
              <bdi>{site.organization}</bdi> ·{' '}
              {seesRest(payer) ? euro(plan.availableCents, locale) : <Hint tip={t('buHidden')}>–</Hint>}
            </dd>
          </>
        )}
        {plan.state === 'quoted' && (
          <>
            <dt>{t('koValid')}</dt>
            <dd>{utc(plan.expiresAt, locale)}</dd>
          </>
        )}
      </dl>
      <p className="sub">{t('rcRate', { date: utc(plan.validUntil, locale) })}</p>
    </>
  )
}

export function SeriesDates({ slots }: Pick<MarketSeries, 'slots'>) {
  const { t, locale } = usePage()
  return (
    <section>
      <strong>{t('dsDates')}</strong>
      <ol className="rc-dates">
        {slots.map((at) => (
          <li key={at}>{utc(at, locale)}</li>
        ))}
      </ol>
    </section>
  )
}

export function SeriesReview({
  plan,
  busy,
  confirm,
  back,
}: {
  plan: MarketSeries
  busy: boolean
  confirm: () => void
  back: () => void
}) {
  const { t, locale } = usePage()
  const preview = plan.state === 'quoted'
  const payer = plan.payer ?? (plan.pricing ? 'supplier' : undefined)
  const { expiresAt, maximumCents, availableCents, simulated } = plan
  useDeadlines(preview ? [expiresAt] : plan.slots)
  const next = preview ? plan.firstAt : plan.slots.find((at) => at > Date.now())
  const expired = preview && Date.now() >= expiresAt
  const blocked = expired || !next || (!preview && !plan.canResume) || availableCents < maximumCents
  const accept = simulated
    ? preview
      ? 'rcTest'
      : 'rcResumeConfirm'
    : !preview
      ? 'dsResumeConfirm'
      : plan.replace
        ? 'dsReplaceConfirm'
        : 'rcActivate'
  // Why it cannot start stands beside the price.
  const obstacle = blocked && (
    <OwnLimit
      needed={expired || !next || (!preview && !plan.canResume) ? undefined : maximumCents}
      available={availableCents}
    >
      <Notice
        tone="amber"
        title={t(
          expired
            ? 'koExpired'
            : !next
              ? 'dsComplete'
              : !preview && !plan.canResume
                ? 'rcResumeUnavailable'
                : 'mlOverBudget',
        )}
      />
    </OwnLimit>
  )
  return (
    <StepForm
      close={back}
      leave={t('back')}
      busy={busy}
      steps={[
        {
          id: 'price',
          label: t('evStepPrice'),
          ready: !blocked,
          content: (
            <>
              <SeriesTarget {...plan.selection} />
              {next && (
                <strong>
                  {t(preview ? 'rcFirst' : 'rcNext')} · {utc(next, locale)}
                </strong>
              )}
              {!preview && <p>{t('rcProgress', { sent: plan.admitted, total: plan.maximumRuns })}</p>}
              <SeriesTerms plan={plan} review />
              {obstacle}
            </>
          ),
        },
        {
          id: 'consent',
          label: t('dsStepConsent'),
          content: (
            <>
              {preview && plan.replace && <Notice tone="amber" title={t('dsReplace')} />}
              <strong>
                {t('rcPerRun')} {euro(maximumCents, locale)} · {t('dsBudget')}{' '}
                {euro(plan.totalCents, locale)}
              </strong>
              <SeriesDates slots={plan.slots} />
              <p>{t('dsTerms')}</p>
              <p className="sub">
                {simulated
                  ? t('mlTestBudget', { host: plan.host })
                  : t(plan.pricing ? 'mlUsdBilling' : 'mlDirectBilling', undefined, payer)}
              </p>
              {!simulated && (
                <p>{t(plan.pricing ? 'mlNativeConsent' : 'mlConsent', { host: plan.host }, payer)}</p>
              )}
              {expired && obstacle}
            </>
          ),
        },
      ]}
      finish={{
        label: t(accept),
        price: plan.totalCents,
        icon: 'check',
        ready: !blocked,
        quiet: true,
        run: () => {
          if (preview ? Date.now() < expiresAt : next && next > Date.now()) confirm()
        },
      }}
    />
  )
}
