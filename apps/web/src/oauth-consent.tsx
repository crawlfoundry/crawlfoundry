import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { approvedFeatures, MeasurementFeature, ReaderLifetime } from '@crawlfoundry/contracts/settings'
import type { OAuthApprovals, OAuthRequestDecision } from '@crawlfoundry/contracts/oauth'
import {
  Badge,
  Brand,
  Button,
  Check,
  PageHeader,
  Loading,
  Notice,
  Panel,
  Select,
} from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import { displayDate, type Shell } from './context.ts'
import { EntryLanguage } from './appearance.tsx'
import type { Feed } from './live.ts'
import type { Label } from './messages.ts'
import { readLegacyHash } from './paths.ts'

// Consume OAuth authorization fragments before router caches or history entries retain them.
let requestToken = ''
let version = 0
const listeners = new Set<() => void>()

// New redirects read /oauth/consent#<request>. Old ones read #/oauth/authorize?request=.
function readRequestFragment() {
  const legacy = readLegacyHash(location.hash)
  const fresh = location.pathname === '/oauth/consent' && location.hash.length > 1 && !legacy
  if (!fresh && legacy?.kind !== 'consent') return
  const value = fresh ? location.hash.slice(1) : legacy?.kind === 'consent' ? legacy.request : ''
  history.replaceState(null, '', '/oauth/consent')
  requestToken = /^[A-Za-z0-9_-]{43}$/.test(value) ? value : ''
  version++
  for (const listener of listeners) listener()
}

readRequestFragment()
window.addEventListener('popstate', readRequestFragment)
window.addEventListener('hashchange', readRequestFragment)

export const oauthConsentLink = {
  read: () => requestToken,
  clear: () => {
    requestToken = ''
  },
  getVersion: () => version,
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

const lifetimes = ['', '30', '90', '365'] as const
type Lifetime = (typeof lifetimes)[number]
const lifetimeLabel = {
  '': 'untilRevoked',
  '30': 'lifetime30',
  '90': 'lifetime90',
  '365': 'lifetime365',
} as const satisfies Record<Lifetime, Label>

const measurementLabel = {
  googleSearch: 'readerSearch',
  monitoring: 'readerTraffic',
  visibility: 'readerVisibility',
  content: 'readerContent',
} as const satisfies Record<MeasurementFeature, Label>

export function OAuthConsentPage({
  shell,
  token,
  feed,
  session,
  generation,
  version: linkVersion,
}: {
  shell: Shell
  token: string
  feed: Feed
  session: string
  generation: number
  version: number
}) {
  const { t, locale } = shell
  const navigate = useNavigate()
  const [organizationId, setOrganizationId] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [lifetime, setLifetime] = useState<Lifetime>('')
  const [market, setMarket] = useState(false)
  const [measurements, setMeasurements] = useState<OAuthApprovals>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()

  const query = useQuery({
    queryKey: ['oauth-consent', generation, linkVersion],
    queryFn: ({ signal }) => api.oauthPreview(session, token, signal),
    enabled: Boolean(token && session),
    gcTime: 0,
    retry: false,
  })

  const preview = query.data
  const organizations = preview?.organizations ?? []
  const selectedOrg =
    organizations.find((org) => org.organizationId === organizationId) ?? organizations[0]
  const sites = selectedOrg?.sites ?? []
  const selectedSite = sites.find((site) => site.workspaceId === workspaceId) ?? sites[0]
  const availableModules = selectedSite
    ? MeasurementFeature.options.filter(
        (feature) =>
          selectedSite.modules.includes(feature) && selectedSite.approvals[feature] !== undefined,
      )
    : []

  const back = () => {
    oauthConsentLink.clear()
    navigate({ to: '/', replace: true }).catch(feed.fail)
  }

  async function decide(decision: 'approve' | 'deny') {
    if (!preview || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const selectedFeatures = approvedFeatures(measurements).filter((feature) =>
        availableModules.includes(feature),
      )
      const payload: OAuthRequestDecision =
        decision === 'deny'
          ? { request: token, decision: 'deny' }
          : (() => {
              if (!selectedOrg || !selectedSite) throw new Error('Missing workspace selection')
              const scopedApprovals: OAuthApprovals = {}
              for (const feature of selectedFeatures) {
                const approval = selectedSite.approvals[feature]
                if (feature === 'visibility' && approval === true) scopedApprovals.visibility = true
                else if (feature === 'content' && approval === true) scopedApprovals.content = true
                else if (feature === 'googleSearch' && typeof approval === 'string')
                  scopedApprovals.googleSearch = approval
                else if (feature === 'monitoring' && typeof approval === 'string')
                  scopedApprovals.monitoring = approval
              }
              return {
                request: token,
                decision: 'approve' as const,
                organizationId: selectedOrg.organizationId,
                workspaceId: selectedSite.workspaceId,
                domain: selectedSite.domain,
                scope: market ? 'audit:read market:read' : 'audit:read',
                ...(selectedFeatures.length > 0 && { measurements: scopedApprovals }),
                ...(lifetime && { lifetimeDays: ReaderLifetime.parse(Number(lifetime)) }),
                confirmed: true as const,
              }
            })()
      const result = await api.oauthDecide(session, payload)
      oauthConsentLink.clear()
      window.location.assign(result.redirectTo)
    } catch (err) {
      setError(
        err instanceof RequestError && (err.code === 'not_found' || err.code === 'detail_expired')
          ? 'oauthInvalidRequest'
          : errorLabel(err),
      )
      setBusy(false)
    }
  }

  const retryable =
    query.error instanceof RequestError && ['network', 'unavailable', 'proxy'].includes(query.error.code)

  return (
    <div className="entry">
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand home={back} />
        <Panel className="login">
          {!token || query.isError ? (
            <Notice
              alert
              title={t(retryable ? 'networkError' : 'oauthInvalidRequest')}
              action={
                retryable && (
                  <Button
                    onClick={() => {
                      query.refetch().catch(feed.fail)
                    }}
                  >
                    {t('retry')}
                  </Button>
                )
              }
            />
          ) : !preview ? (
            <Loading label={t('loading')} />
          ) : (
            <form
              className="settings-fields"
              onSubmit={(event) => {
                event.preventDefault()
                decide('approve').catch(feed.fail)
              }}
            >
              <PageHeader title={t('oauthTitle')} />
              <Badge icon="shield" tone="teal">
                {t('grantScope')}
              </Badge>
              <dl>
                <dt>{t('clientName')}</dt>
                <dd>
                  <bdi>{preview.clientName}</bdi> · OAuth 2.1
                </dd>
                <dt>{t('endpoint')}</dt>
                <dd>
                  <code>{preview.resource}</code>
                </dd>
                <dt>{t('oauthRedirectTo')}</dt>
                <dd>
                  <code>{preview.redirectUri}</code>
                </dd>
                <dt>{t('validUntil')}</dt>
                <dd>{displayDate(preview.expiresAt, locale)}</dd>
              </dl>
              {!selectedOrg || !selectedSite ? (
                <Notice alert title={t('oauthNoSites')} />
              ) : (
                <>
                  <div className="field">
                    <span>{t('organization')}</span>
                    <Select
                      label={t('organization')}
                      value={selectedOrg.organizationId}
                      options={organizations.map((org) => ({
                        value: org.organizationId,
                        label: org.name,
                      }))}
                      change={(nextOrg) => {
                        setOrganizationId(nextOrg)
                        const match = organizations.find((org) => org.organizationId === nextOrg)
                        setWorkspaceId(match?.sites[0]?.workspaceId ?? '')
                        setMeasurements({})
                      }}
                      disabled={busy}
                    />
                  </div>
                  <div className="field">
                    <span>{t('site')}</span>
                    <Select
                      label={t('site')}
                      value={selectedSite.workspaceId}
                      options={sites.map((site) => ({
                        value: site.workspaceId,
                        label: site.displayName ? `${site.displayName} (${site.domain})` : site.domain,
                      }))}
                      change={(nextSite) => {
                        setWorkspaceId(nextSite)
                        setMeasurements({})
                      }}
                      disabled={busy}
                    />
                  </div>
                  <div className="field">
                    <span>{t('keyLifetime')}</span>
                    <Select
                      label={t('keyLifetime')}
                      value={lifetime}
                      options={lifetimes.map((value) => ({ value, label: t(lifetimeLabel[value]) }))}
                      change={setLifetime}
                      disabled={busy}
                    />
                  </div>
                  <Check
                    label={t('readerIncludeMarket')}
                    checked={market}
                    change={setMarket}
                    disabled={busy}
                  />
                  {availableModules.map((feature) => (
                    <Check
                      key={feature}
                      label={t(measurementLabel[feature])}
                      checked={measurements[feature] !== undefined}
                      disabled={busy}
                      change={(enabled) => {
                        if (!enabled) {
                          const next = { ...measurements }
                          delete next[feature]
                          setMeasurements(next)
                          return
                        }
                        const approval = selectedSite.approvals[feature]
                        if (feature === 'visibility' && approval === true)
                          setMeasurements({ ...measurements, visibility: true })
                        else if (feature === 'content' && approval === true)
                          setMeasurements({ ...measurements, content: true })
                        else if (feature === 'googleSearch' && typeof approval === 'string')
                          setMeasurements({ ...measurements, googleSearch: approval })
                        else if (feature === 'monitoring' && typeof approval === 'string')
                          setMeasurements({ ...measurements, monitoring: approval })
                      }}
                    />
                  ))}
                </>
              )}
              {error && <Notice alert title={t(error)} />}
              <div className="actions">
                <Button type="submit" variant="primary" disabled={busy || !selectedOrg || !selectedSite}>
                  {t('oauthApprove')}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    decide('deny').catch(feed.fail)
                  }}
                >
                  {t('oauthDeny')}
                </Button>
              </div>
            </form>
          )}
          <Button variant="link" onClick={back}>
            {t('oauthBack')}
          </Button>
        </Panel>
      </div>
    </div>
  )
}
