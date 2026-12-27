import { GooglePicker } from './google-picker.tsx'
import { useState } from 'react'
import {
  Badge,
  Button,
  Field,
  Icon,
  Notice,
  Segments,
  Select,
  StepDialog,
  type SymbolName,
} from '@crawlfoundry/ui'
import { AnalyticsProvider } from '@crawlfoundry/contracts/monitoring'
import {
  Login,
  sameWebsite,
  type Destination,
  type SourceState,
  type SourceFailure,
  type Attach,
} from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import type { Label } from './messages.ts'

import { SourceError, sourceName } from './source-info.tsx'
const details: Record<AnalyticsProvider, [SymbolName, Label]> = {
  tracking: ['activity', 'scTrackingHint'],
  ga4: ['trend', 'scGaHint'],
  matomo: ['chart', 'scMatomoHint'],
  plausible: ['globe', 'scPlausibleHint'],
  cloudflare: ['shield', 'scCfHint'],
  umami: ['monitor', 'scUmamiHint'],
}
type Entries = {
  kind: 'cloud' | 'server'
  address: string
  token: string
  account: string
  username: string
  password: string
}
const blank: Entries = {
  kind: 'cloud',
  address: '',
  token: '',
  account: '',
  username: '',
  password: '',
}
function loginOf(provider: AnalyticsProvider, v: Entries) {
  if (provider === 'umami')
    return {
      provider,
      auth:
        v.kind === 'server'
          ? { kind: v.kind, address: v.address.trim(), username: v.username, password: v.password }
          : { kind: v.kind, token: v.token.trim() },
    }
  return {
    provider,
    token: v.token.trim(),
    ...(v.address.trim() ? { address: v.address.trim() } : {}),
    ...(v.account.trim() ? { account: v.account.trim() } : {}),
  }
}
function ServiceLogin({
  provider,
  values,
  change,
}: {
  provider: AnalyticsProvider
  values: Entries
  change: (next: Partial<Entries>) => void
}) {
  const { t } = usePage()
  const server = provider === 'umami' && values.kind === 'server'
  return (
    <>
      <h3>{sourceName(t, provider)}</h3>
      {provider === 'umami' && (
        <Segments
          value={values.kind}
          change={(kind) => change({ kind })}
          label={t('scConnections')}
          options={[
            { value: 'cloud', label: 'Umami Cloud' },
            { value: 'server', label: t('scInstance') },
          ]}
        />
      )}
      {(server || provider === 'matomo' || provider === 'plausible') && (
        <>
          <Field
            type="text"
            label={t('scAddress')}
            value={values.address}
            change={(address) => change({ address })}
            autoComplete="off"
            maxLength={512}
            optional={provider === 'plausible'}
          />
          <p className="sub">{t('scHosted')}</p>
        </>
      )}
      {server ? (
        <>
          <Field
            type="text"
            label={t('scUser')}
            value={values.username}
            change={(username) => change({ username })}
            autoComplete="off"
          />
          <Field
            type="password"
            label={t('scPass')}
            value={values.password}
            change={(password) => change({ password })}
            maxLength={1024}
            autoComplete="new-password"
          />
        </>
      ) : (
        <Field
          type="password"
          label={t(provider === 'matomo' || provider === 'cloudflare' ? 'scToken' : 'scKey')}
          value={values.token}
          change={(token) => change({ token })}
          maxLength={4096}
          autoComplete="new-password"
        />
      )}
      {provider === 'cloudflare' && (
        <Field
          type="text"
          label={t('scAccount')}
          value={values.account}
          change={(account) => change({ account })}
          optional
        />
      )}
      <p className="sub">{t('scReadOnly')}</p>
    </>
  )
}

export function SourcePicker({
  state,
  close,
  complete,
}: {
  state: SourceState
  close: () => void
  complete: (next: SourceState) => void
}) {
  const { site, t, client } = usePage()
  const [chosen, select] = useState<AnalyticsProvider>(
    () => AnalyticsProvider.options.find((p) => state.providers.includes(p)) ?? 'tracking',
  )
  const [google, sign] = useState(false)
  const [values, write] = useState(blank)
  const [login, authorize] = useState<Login>()
  const [sites, load] = useState<Destination[]>([])
  const [target, aim] = useState('')
  const [issue, fail] = useState<SourceFailure | 'inputs'>()
  // The step whose button failed. The hidden ones stay silent.
  const [asked, ask] = useState<'select' | 'login' | 'sites'>()
  const { pending, run, problem, clear } = useCommand()
  const current = sites.find((s) => s.id === target)
  const matches = (s: Destination) => sameWebsite(s.domain, site.domain)
  function connect(from: 'select' | 'sites', input: Attach['input']) {
    ask(from)
    const request = crypto.randomUUID()
    fail(undefined)
    run(
      () => client.sourceConnect({ request, input }),
      (result) => {
        if (result.ok) complete(result.state)
        else fail(result.issue)
      },
    )
  }
  function check(go: () => void) {
    ask('login')
    const parsed = Login.safeParse(loginOf(chosen, values))
    fail(parsed.success ? undefined : 'inputs')
    if (!parsed.success) return
    const login = parsed.data
    run(
      () => client.sourceSites(login),
      (result) => {
        if (!result.ok) {
          fail(result.issue)
          return
        }
        authorize(login)
        load(result.items)
        aim(result.items.find(matches)?.id ?? result.items[0]?.id ?? '')
        go()
      },
    )
  }
  if (state.feature === 'googleSearch' || state.source?.provider === 'ga4' || google) {
    return (
      <GooglePicker
        provider={state.feature === 'googleSearch' ? 'gsc' : 'ga4'}
        state={state}
        complete={complete}
        close={close}
        {...(google ? { back: () => sign(false) } : {})}
      />
    )
  }
  const problems = (step: typeof asked) =>
    step === asked && (
      <>
        {issue && <SourceError issue={issue} />}
        {problem}
      </>
    )
  const pick = (provider: AnalyticsProvider) => {
    fail(undefined)
    clear()
    select(provider)
    write(blank)
    load([])
  }
  const start = {
    tracking: {
      label: t('scAttach'),
      icon: 'link' as const,
      run: () => connect('select', { provider: 'tracking' }),
    },
    ga4: { run: () => sign(true) },
  }
  return (
    <StepDialog
      title={t('scTitle', { name: site.domain })}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      wide
      steps={[
        {
          id: 'select',
          label: t('scSource'),
          ready: state.providers.includes(chosen),
          ...((chosen === 'tracking' || chosen === 'ga4') && { next: start[chosen] }),
          content: (
            <div className="stack compact source-flow">
              <h3>{t('scChoose')}</h3>
              {state.linkedSite && state.providers.includes('umami') && (
                <Button
                  icon="link"
                  onClick={() => {
                    if (state.linkedSite)
                      connect('select', {
                        login: { provider: 'umami', auth: { kind: 'linked' } },
                        target: state.linkedSite,
                      })
                  }}
                >
                  {t('vsConnect', { domain: site.domain })}
                </Button>
              )}
              <div className="source-grid" role="group" aria-label={t('scChoose')}>
                {AnalyticsProvider.options.map((provider) => {
                  const [icon, hint] = details[provider]
                  const enabled = state.providers.includes(provider)
                  const badge = !enabled
                    ? 'scUnavailable'
                    : provider === 'umami' || provider === 'tracking'
                      ? 'scRecommended'
                      : provider === 'ga4'
                        ? 'scAvailable'
                        : 'scBeta'
                  return (
                    <Button
                      key={provider}
                      variant="row"
                      disabled={!enabled}
                      aria-pressed={provider === chosen}
                      onClick={() => pick(provider)}
                    >
                      <span className="feature-row split">
                        <Icon name={icon} />
                        <Badge
                          tone={
                            badge === 'scRecommended' ? 'teal' : badge === 'scBeta' ? 'amber' : 'neutral'
                          }
                        >
                          {t(badge)}
                        </Badge>
                      </span>
                      <strong>{sourceName(t, provider)}</strong>
                      <span className="sub">{t(hint)}</span>
                    </Button>
                  )
                })}
              </div>
              {problems('select')}
            </div>
          ),
        },
        {
          id: 'login',
          label: t('scLogin'),
          next: { label: t('scCheck'), run: check },
          content: (
            <div className="stack compact source-flow">
              <ServiceLogin
                provider={chosen}
                values={values}
                change={(next) => {
                  fail(undefined)
                  write({ ...values, ...next })
                }}
              />
              {problems('login')}
            </div>
          ),
        },
        {
          id: 'sites',
          label: t('scSite'),
          content: (
            <div className="stack compact source-flow">
              <h3>{sourceName(t, chosen)}</h3>
              {sites.length ? (
                <Select
                  label={t('scSite')}
                  options={sites.map((item) => ({
                    value: item.id,
                    label:
                      item.name +
                      (item.domain &&
                      item.name !== item.domain &&
                      !item.name.startsWith(item.domain + ' · ')
                        ? ' · ' + item.domain
                        : ''),
                  }))}
                  value={target}
                  change={aim}
                />
              ) : (
                <Notice title={t('scNone')} />
              )}
              {current && !matches(current) && (
                <Notice tone="amber" title={t('scMismatch', { domain: site.domain })} />
              )}
              {problems('sites')}
            </div>
          ),
        },
      ]}
      finish={{
        label: t('scConfirm'),
        icon: 'link',
        ready: !!login && !!current && matches(current),
        run: () => {
          if (login) connect('sites', { login, target })
        },
      }}
    />
  )
}
