import { Notice } from '@crawlfoundry/ui'
import type { SourceFailure, Provider } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import type { Translate } from './messages.ts'
export const sourceName = (t: Translate, provider: Provider) =>
  ({
    tracking: t('scTracking'),
    umami: t('scOwn'),
    matomo: 'Matomo',
    ga4: 'Google Analytics 4',
    plausible: 'Plausible',
    cloudflare: 'Cloudflare Web Analytics',
    gsc: 'Google Search Console',
  })[provider]
export function SourceError({
  issue,
  stale = false,
}: {
  issue: SourceFailure | 'inputs'
  stale?: boolean
}) {
  const { t } = usePage()
  return (
    <Notice
      tone="amber"
      icon="warning"
      alert
      title={t(stale ? 'scStale' : 'scFailed')}
      description={t(sourceIssue[issue])}
    />
  )
}
export const sourceIssue = {
  empty: 'scNoSearchData',
  access: 'scAccess',
  quota: 'scQuota',
  mismatch: 'scWrong',
  unavailable: 'scDown',
  invalid: 'scBad',
  setup: 'scSetup',
  inputs: 'scInputs',
} as const
