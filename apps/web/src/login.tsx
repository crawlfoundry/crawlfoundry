import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Setup, type DemoProfile } from '@crawlfoundry/contracts/session'
import { Badge, Brand, Button, Field, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import type { Shell } from './context.ts'

export function Appearance({ t, dark, toggleLocale, toggleTheme, locale }: Shell) {
  return (
    <>
      <Button
        className="lang"
        variant="ghost"
        aria-label={t('language') + ' · ' + (locale === 'de' ? 'EN' : 'DE')}
        title={t('language')}
        onClick={toggleLocale}
      >
        {locale === 'de' ? 'EN' : 'DE'}
      </Button>
      <Button
        variant="ghost"
        icon={dark ? 'sun' : 'moon'}
        aria-label={t(dark ? 'light' : 'dark')}
        onClick={toggleTheme}
      />
    </>
  )
}
export function Login({ shell, success }: { shell: Shell; success: () => void }) {
  const { t } = shell
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    retry: false,
  })
  const [email, setEmail] = useState(''),
    [password, setPassword] = useState('')
  const [organization, setOrganization] = useState('')
  const [domain, setDomain] = useState('')
  const [source, setSource] = useState<'sample' | 'export'>('sample')
  const [code, setCode] = useState('')
  const [profile, setProfile] = useState<DemoProfile>('owner')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const submit = () => {
    if (!data || busy) return
    setBusy(true)
    setError(undefined)
    const setup = Setup.safeParse({
      code: code.trim(),
      email: email.trim(),
      password,
      organization,
      ...(source === 'export' ? { domain } : {}),
    })
    if (data.setup && !setup.success) {
      setError(new RequestError('invalid_request'))
      setBusy(false)
      return
    }
    const request =
      data.setup && setup.success
        ? api.setup(setup.data)
        : data.sample
          ? api.demo(profile)
          : api.login(email, password)
    request.then(success).catch((e: unknown) => {
      setPassword('')
      if (data.setup) {
        setCode('')
        refetch().catch(setError)
      }
      setBusy(false)
      setError(e)
    })
  }
  return (
    <div className="entry">
      <div className="entry-controls">
        <Appearance {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand />
        <Panel className="login">
          {isLoading ? (
            <Loading label={t('loading')} />
          ) : isError || !data ? (
            <Notice
              title={t('unavailable')}
              action={
                <Button
                  onClick={() => {
                    refetch().catch(setError)
                  }}
                >
                  {t('retry')}
                </Button>
              }
            />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
            >
              {data.sample && (
                <Badge tone="teal" icon="monitor">
                  {t('demo')}
                </Badge>
              )}
              <h1>{t(data.setup ? 'firstOwner' : 'heading')}</h1>
              {data.setup && (
                <>
                  <p>{t('setupIntro')}</p>
                  <Field
                    type="password"
                    autoComplete="one-time-code"
                    value={code}
                    label={t('setupCode')}
                    change={setCode}
                  />
                  <Field
                    type="text"
                    name="organization"
                    autoComplete="organization"
                    value={organization}
                    label={t('organization')}
                    change={setOrganization}
                  />
                </>
              )}
              {data.sample ? (
                <>
                  <p>{t('demoIntro')}</p>
                  <div className="stack compact">
                    <strong>{t('chooseRole')}</strong>
                    <Select
                      label={t('chooseRole')}
                      value={profile}
                      change={setProfile}
                      options={(['owner', 'editor', 'reader'] as const).map((value) => ({
                        value,
                        label: t(value),
                      }))}
                    />
                  </div>
                </>
              ) : (
                <>
                  <Field
                    type="email"
                    name="email"
                    label={t('email')}
                    autoComplete="email"
                    value={email}
                    change={setEmail}
                  />
                  <Field
                    type="password"
                    name="password"
                    label={t(data.setup ? 'newPassword' : 'password')}
                    autoComplete={data.setup ? 'new-password' : 'current-password'}
                    value={password}
                    change={setPassword}
                  />
                </>
              )}
              {data.setup && (
                <>
                  <div className="field">
                    {t('firstSite')}
                    <Select
                      label={t('firstSite')}
                      value={source}
                      change={setSource}
                      options={[
                        { value: 'export', label: t('ownSite') },
                        { value: 'sample', label: t('useSample') },
                      ]}
                    />
                  </div>
                  {source === 'export' ? (
                    <>
                      <Field
                        label={t('siteDomain')}
                        type="text"
                        autoComplete="off"
                        value={domain}
                        change={setDomain}
                      />
                      <p>
                        {t('domainHint')} {t('addInfo')}
                      </p>
                    </>
                  ) : (
                    <p>{t('setupExample')}</p>
                  )}
                </>
              )}
              {error !== undefined && (
                <Notice
                  title={t(
                    data.setup && error instanceof RequestError && error.code === 'forbidden'
                      ? 'setupInvalid'
                      : errorLabel(error),
                  )}
                  alert
                  tone="red"
                />
              )}
              <Button
                type="submit"
                disabled={busy}
                icon={busy ? 'loading' : undefined}
                variant="primary"
              >
                {t(
                  busy ? 'signingIn' : data.setup ? 'createOwner' : data.sample ? 'openDemo' : 'signIn',
                )}
              </Button>
            </form>
          )}
        </Panel>
      </div>
    </div>
  )
}
