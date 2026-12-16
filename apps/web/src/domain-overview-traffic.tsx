import { Button } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { DomainProfile } from './domain-overview-data.ts'

type Traffic = Pick<DomainProfile, 'traffic' | 'trafficCount' | 'trafficGroups' | 'hits'>

export function KeywordTraffic({
  profile,
  inspect,
}: {
  profile: Traffic
  inspect: (filter: string) => void
}) {
  const { t, locale } = usePage()
  const {
    traffic,
    trafficCount,
    hits,
    trafficGroups: { paired, up, down, missing, change },
  } = profile
  if (traffic === null) return null
  return (
    <div className="feature-row do-history-groups">
      <Button variant="link" onClick={() => inspect('traffic')}>
        {t('doKeywordTraffic')} · {traffic.toLocaleString(locale)}
      </Button>
      <span className="sub">{t('doMatches', { n: trafficCount, total: hits })}</span>
      {missing.length > 0 && (
        <Button variant="ghost" onClick={() => inspect('traffic-missing')}>
          {t('doTrafficMissing')} · {missing.length.toLocaleString(locale)}
        </Button>
      )}
      {change !== null && (
        <>
          <Button variant="link" onClick={() => inspect('traffic-paired')}>
            {t('doTrafficDelta', { n: paired.length })} ·{' '}
            {change.toLocaleString(locale, { signDisplay: 'exceptZero' })}
          </Button>
          {up.length > 0 && (
            <Button variant="ghost" onClick={() => inspect('traffic-up')}>
              {t('doTrafficUp')} · {up.length.toLocaleString(locale)}
            </Button>
          )}
          {down.length > 0 && (
            <Button variant="ghost" onClick={() => inspect('traffic-down')}>
              {t('doTrafficDown')} · {down.length.toLocaleString(locale)}
            </Button>
          )}
        </>
      )}
    </div>
  )
}
