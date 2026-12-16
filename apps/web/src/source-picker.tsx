import { GooglePicker } from './google-picker.tsx'
import { useState } from 'react'
import {
  Badge,
  Button,
  Dialog,
  Field,
  Icon,
  Notice,
  Segments,
  Select,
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
function ServiceLogin({
  provider,
  pending,
  submit,
}: {
  provider: AnalyticsProvider
  pending: boolean
  submit: (v: unknown) => void
}) {
  const { t } = usePage()
  const [kind, choose] = useState<'cloud' | 'server'>('cloud')
  const [address, setAddress] = useState(''),
    [token, setToken] = useState(''),
    [account, setAccount] = useState('')
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState('')
  const server = provider === 'umami' && kind === 'server'
  function values() {
    if (provider === 'umami')
      return {
        provider,
        auth: server
          ? { kind, address: address.trim(), username, password }
          : { kind, token: token.trim() },
      }
    return {
      provider,
      token: token.trim(),
      ...(address.trim() ? { address: address.trim() } : {}),
      ...(account.trim() ? { account: account.trim() } : {}),
    }
  }
  return (
    <form
      className="stack compact"
      onSubmit={(e) => {
        e.preventDefault()
        submit(values())
      }}
    >
      <h3>{sourceName(t, provider)}</h3>
      {provider === 'umami' && (
        <Segments
          value={kind}
          change={(v) => {
            if (!pending) choose(v)
          }}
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
            value={address}
            change={setAddress}
            disabled={pending}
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
            value={username}
            change={setUsername}
            disabled={pending}
            autoComplete="off"
          />
          <Field
            type="password"
            label={t('scPass')}
            value={password}
            change={setPassword}
            disabled={pending}
            maxLength={1024}
            autoComplete="new-password"
          />
        </>
      ) : (
        <Field
          type="password"
          label={t(provider === 'matomo' || provider === 'cloudflare' ? 'scToken' : 'scKey')}
          value={token}
          change={setToken}
          disabled={pending}
          maxLength={4096}
          autoComplete="new-password"
        />
      )}
      {provider === 'cloudflare' && (
        <Field
          type="text"
          label={t('scAccount')}
          value={account}
          change={setAccount}
          disabled={pending}
          optional
        />
      )}
      <p className="sub">{t('scReadOnly')}</p>
      <div className="feature-row">
        <Button variant="primary" icon={pending ? 'loading' : 'right'} type="submit" disabled={pending}>
          {t('scCheck')}
        </Button>
      </div>
    </form>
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
  const [step, advance] = useState<'select' | 'login' | 'sites'>('select')
  const [login, authorize] = useState<Login>()
  const [sites, load] = useState<Destination[]>([])
  const [target, pick] = useState('')
  const [issue, fail] = useState<SourceFailure | 'inputs'>()
  const { pending, run, problem, clear } = useCommand()
  const current = sites.find((s) => s.id === target)
  const matches = (s: Destination) => sameWebsite(s.domain, site.domain)
  function connect(input: Attach['input']) {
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
  function submit(value: unknown) {
    const parsed = Login.safeParse(value)
    if (!parsed.success) {
      fail('inputs')
      return
    }
    const login = parsed.data
    fail(undefined)
    run(
      () => client.sourceSites(login),
      (result) => {
        if (!result.ok) {
          fail(result.issue)
          return
        }
        authorize(login)
        load(result.items)
        pick(result.items.find(matches)?.id ?? result.items[0]?.id ?? '')
        advance('sites')
      },
    )
  }
  if (
    state.feature === 'googleSearch' ||
    state.source?.provider === 'ga4' ||
    (step === 'login' && chosen === 'ga4')
  ) {
    return (
      <GooglePicker
        provider={state.feature === 'googleSearch' ? 'gsc' : 'ga4'}
        state={state}
        complete={complete}
        close={close}
        {...(step === 'login' ? { back: () => advance('select') } : {})}
      />
    )
  }
  const title = t('scTitle', { name: site.domain })
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className={'stack source-flow ' + (step === 'select' ? 'source-choose' : '')}>
        <ol className="source-steps">
          {(['select', 'login', 'sites'] as const).map((value, index) => (
            <li key={value} aria-current={step === value ? 'step' : undefined}>
              <span>{index + 1}</span>
              {t(value === 'select' ? 'scSource' : value === 'login' ? 'scLogin' : 'scSite')}
            </li>
          ))}
        </ol>
        {step === 'select' && (
          <>
            <h3>{t('scChoose')}</h3>
            {state.linkedSite && state.providers.includes('umami') && (
              <Button
                icon="link"
                variant="primary"
                disabled={pending}
                onClick={() => {
                  if (state.linkedSite)
                    connect({
                      login: { provider: 'umami', auth: { kind: 'linked' } },
                      target: state.linkedSite,
                    })
                }}
              >
                {t('vsConnect', { domain: site.domain })}
              </Button>
            )}
            <div className="source-grid" role="group" aria-label={t('scChoose')}>
              {AnalyticsProvider.options.map((p) => {
                const [icon, hint] = details[p],
                  enabled = state.providers.includes(p)
                const badge = !enabled
                  ? 'scUnavailable'
                  : p === 'umami' || p === 'tracking'
                    ? 'scRecommended'
                    : p === 'ga4'
                      ? 'scAvailable'
                      : 'scBeta'
                return (
                  <Button
                    key={p}
                    variant="row"
                    disabled={!enabled || pending}
                    aria-pressed={p === chosen}
                    onClick={() => {
                      fail(undefined)
                      clear()
                      select(p)
                    }}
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
                    <strong>{sourceName(t, p)}</strong>
                    <span className="sub">{t(hint)}</span>
                  </Button>
                )
              })}
            </div>
          </>
        )}
        {step === 'login' && <ServiceLogin provider={chosen} pending={pending} submit={submit} />}
        {step === 'sites' && (
          <>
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
                change={pick}
                disabled={pending}
              />
            ) : (
              <Notice title={t('scNone')} />
            )}
            {current && !matches(current) && (
              <Notice tone="amber" title={t('scMismatch', { domain: site.domain })} />
            )}
          </>
        )}
        {issue && <SourceError issue={issue} />}
        {problem}
        <div className="feature-row split">
          <Button
            disabled={pending}
            onClick={() => {
              if (step === 'select') close()
              else {
                clear()
                fail(undefined)
                authorize(undefined)
                load([])
                advance(step === 'login' ? 'select' : 'login')
              }
            }}
          >
            {t(step === 'select' ? 'cancel' : 'scBack')}
          </Button>
          {step === 'select' && (
            <Button
              variant="primary"
              icon={pending ? 'loading' : 'right'}
              disabled={pending || !state.providers.includes(chosen)}
              onClick={() =>
                chosen === 'tracking' ? connect({ provider: 'tracking' }) : advance('login')
              }
            >
              {t(chosen === 'tracking' ? 'scAttach' : 'scContinue')}
            </Button>
          )}
          {step === 'sites' && login && current && (
            <Button
              variant="primary"
              icon={pending ? 'loading' : 'link'}
              disabled={pending || !matches(current)}
              onClick={() => connect({ login, target })}
            >
              {t('scConfirm')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
