import type { MarketSeries } from '@crawlfoundry/contracts/market-series'
import { Badge, Button, Notice } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { BudgetAmounts, euro, usd } from './order-money.tsx'
import { CampaignMarket, intervals, utc } from './rank-campaign-form.tsx'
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
  const { t, site, locale } = usePage()
  const { maximumRuns, pricing, maximumCents, totalCents, totalExternalUsd, slots } = plan
  return (
    <>
      <div className="feature-row split">
        <strong>
          {t(intervals[plan.cadence])} · {t('rcChecks', { count: maximumRuns })}
        </strong>
        {plan.simulated && <Badge tone="amber">{t('koSimulated')}</Badge>}
      </div>
      <p className="sub">
        {t('dsRowLimit', { rows: plan.rows })} {pricing && t('mlCountryRanks')}
      </p>
      <dl className="confirmation">
        {pricing && totalExternalUsd !== null ? (
          <>
            <dt>{t('mlBase')}</dt>
            <dd>{usd(pricing.baseUsd, locale)}</dd>
            <dt>{t('mlPerRow')}</dt>
            <dd>
              {plan.rows.toLocaleString(locale)} × {usd(pricing.rowUsd, locale)}
            </dd>
            <dt>{t('rcEstimate')}</dt>
            <dd>{usd(pricing.externalUsd, locale)}</dd>
            <dt>{t('rcEstimateTotal')}</dt>
            <dd>
              <strong>{usd(totalExternalUsd, locale)}</strong>
            </dd>
            <BudgetAmounts budget={{ maximumCents, eurPerUsd: pricing.eurPerUsd }} />
          </>
        ) : (
          <>
            <dt>{t('rcPerRun')}</dt>
            <dd>{euro(maximumCents, locale)}</dd>
          </>
        )}
        <dt>{t('dsBudget')}</dt>
        <dd>
          <strong>{euro(totalCents, locale)}</strong>
        </dd>
        {review && (
          <>
            <dt>{t('mlBalance')}</dt>
            <dd>
              <bdi>{site.organization}</bdi> · {euro(plan.availableCents, locale)}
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
      <details>
        <summary>{t('dsDates')}</summary>
        <ol>
          {slots.map((at) => (
            <li key={at}>{utc(at, locale)}</li>
          ))}
        </ol>
      </details>
    </>
  )
}

export function SeriesReview({
  plan,
  busy,
  confirm,
}: {
  plan: MarketSeries
  busy: boolean
  confirm: () => void
}) {
  const { t, locale } = usePage()
  const preview = plan.state === 'quoted'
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
  return (
    <>
      <SeriesTarget {...plan.selection} />
      {next && (
        <strong>
          {t(preview ? 'rcFirst' : 'rcNext')} · {utc(next, locale)}
        </strong>
      )}
      {!preview && <p>{t('rcProgress', { sent: plan.admitted, total: plan.maximumRuns })}</p>}
      <SeriesTerms plan={plan} review />
      {preview && plan.replace && <Notice tone="amber" title={t('dsReplace')} />}
      <p>{t('dsTerms')}</p>
      <p className="sub">
        {simulated
          ? t('mlTestBudget', { host: plan.host })
          : t(plan.pricing ? 'mlUsdBilling' : 'mlDirectBilling')}
      </p>
      {!simulated && <p>{plan.pricing ? t('mlNativeConsent') : t('mlConsent', { host: plan.host })}</p>}
      {blocked ? (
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
      ) : (
        <div className="actions end">
          {/* The page keeps its single primary action. Consent stays an explicit second step. */}
          <Button
            icon="check"
            disabled={busy}
            onClick={() => {
              if (preview ? Date.now() < expiresAt : next && next > Date.now()) confirm()
            }}
          >
            {t(accept)}
          </Button>
        </div>
      )}
    </>
  )
}
