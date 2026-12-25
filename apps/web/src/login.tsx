import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Setup, type DemoProfile } from '@crawlfoundry/contracts/session'
import { FactorLogin } from '@crawlfoundry/contracts/factor'
import { Badge, Button, Field, Loading, Notice, Select } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import type { Shell } from './context.ts'
import { CodeField, EntryForm, EntryPage, Head, Password, Steps } from './entry.tsx'
import { factorApi } from './factor-api.ts'
import type { Label } from './messages.ts'
import {
  audience,
  ForgotPage,
  isEmail,
  Problem,
  SignupPage,
  Submit,
  type EntryPlace,
  type EntryProps,
} from './signup.tsx'

// Every page without a session: set up, sign in, sign up, forgotten password.
export function Login({
  shell,
  place,
  go,
  success,
}: {
  shell: Shell
  place: EntryPlace
  go: EntryProps['go']
  success: EntryProps['success']
}) {
  const { t } = shell
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    retry: false,
  })
  const [email, setEmail] = useState('')
  const [again, setAgain] = useState(false)
  if (!data)
    return (
      <EntryPage shell={shell} title={t('signIn')}>
        {isLoading ? (
          <Loading label={t('loading')} />
        ) : (
          <Notice
            alert
            title={t('unavailable')}
            action={
              <Button
                disabled={again}
                onClick={() => {
                  setAgain(true)
                  refetch()
                    .catch(() => undefined)
                    .finally(() => setAgain(false))
                }}
              >
                {t('retry')}
              </Button>
            }
          />
        )}
      </EntryPage>
    )
  const props = { shell, capabilities: data, email, setEmail, go, success }
  if (data.demo) return <Demo {...props} />
  if (data.setup) return <SetupPage {...props} refresh={() => refetch()} />
  if (place === '/signup') return <SignupPage {...props} />
  if (place === '/forgot') return <ForgotPage {...props} />
  return <SignIn {...props} />
}

function Demo({ shell, success }: EntryProps) {
  const { t } = shell
  const [profile, setProfile] = useState<DemoProfile>('owner')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const submit = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    api
      .demo(profile)
      .then(() => success())
      .catch((e: unknown) => {
        setError(errorLabel(e))
        setBusy(false)
      })
  }
  return (
    <EntryPage shell={shell} title={t('demo')}>
      <EntryForm submit={submit}>
        <Badge tone="blue" icon="monitor">
          {t('demo')}
        </Badge>
        <Head title={t('heading')}>{t('demoIntro')}</Head>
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
        <Problem t={t} error={error} />
        <Submit busy={busy} ready>
          {t(busy ? 'signingIn' : 'openDemo')}
        </Submit>
      </EntryForm>
    </EntryPage>
  )
}

// The account of the operator. The first website follows inside the app.
function SetupPage({
  shell,
  capabilities,
  email,
  setEmail,
  success,
  refresh,
}: EntryProps & { refresh: () => Promise<unknown> }) {
  const { t } = shell
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const input = Setup.safeParse({ code: code.trim(), email: email.trim(), password })
  const submit = () => {
    if (busy || !input.success) return
    setBusy(true)
    setError(undefined)
    api
      .setup(input.data)
      .then(() => success(true))
      .catch((e: unknown) => {
        setCode('')
        setBusy(false)
        setError(e instanceof RequestError && e.code === 'forbidden' ? 'setupInvalid' : errorLabel(e))
        // Somebody else may have finished the setup meanwhile.
        refresh().catch(() => undefined)
      })
  }
  return (
    <EntryPage shell={shell} title={t('firstOwner')} news={audience(capabilities)}>
      <EntryForm submit={submit} focus>
        <Steps t={t} at={1} of={2} />
        <Head title={t('firstOwner')}>{t('suSetupText')}</Head>
        <Field
          type="password"
          name="setup"
          autoComplete="one-time-code"
          value={code}
          label={t('setupCode')}
          change={setCode}
        />
        <Field
          type="email"
          name="email"
          label={t('email')}
          autoComplete="email"
          value={email}
          change={setEmail}
        />
        <Password t={t} value={password} change={setPassword} fresh />
        <Problem t={t} error={error} />
        <Submit busy={busy} ready={input.success}>
          {t('suNext')}
        </Submit>
      </EntryForm>
    </EntryPage>
  )
}

function SignIn({ shell, capabilities, email, setEmail, go, success }: EntryProps) {
  const { t } = shell
  const [password, setPassword] = useState('')
  const [second, setSecond] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const submit = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    api
      .login(email.trim(), password)
      .then(({ factor }) => {
        if (!factor) return success()
        setSecond(true)
        setBusy(false)
      })
      .catch((e: unknown) => {
        setBusy(false)
        setError(errorLabel(e))
      })
      .finally(() => setPassword(''))
  }
  if (second)
    return (
      <EntryPage shell={shell} title={t('sfTitle')} home={() => setSecond(false)}>
        <SecondStep
          t={t}
          success={success}
          restart={() => {
            setSecond(false)
            setError('sfGone')
          }}
        />
      </EntryPage>
    )
  const open = (capabilities.signup ?? 'closed') !== 'closed'
  return (
    <EntryPage
      shell={shell}
      title={t('signIn')}
      news={audience(capabilities)}
      foot={
        open && (
          <>
            {t('suNewHere')}
            <Button variant="link" onClick={() => go('/signup')}>
              {t(capabilities.signup === 'approval' ? 'suAskTitle' : 'suTitle')}
            </Button>
          </>
        )
      }
    >
      <EntryForm submit={submit}>
        <Head title={t('signIn')} />
        <Field
          type="email"
          name="email"
          label={t('email')}
          autoComplete="email"
          value={email}
          change={setEmail}
        />
        <Password t={t} value={password} change={setPassword}>
          <Button variant="link" onClick={() => go('/forgot')}>
            {t('suForgot')}
          </Button>
        </Password>
        <Problem t={t} error={error} />
        <Submit busy={busy} ready={isEmail(email) && !!password}>
          {t(busy ? 'signingIn' : 'signIn')}
        </Submit>
      </EntryForm>
    </EntryPage>
  )
}

export function SecondStep({
  t,
  success,
  restart,
}: Pick<Shell, 't'> & { success: () => void; restart: () => void }) {
  const [code, setCode] = useState('')
  const [spare, setSpare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Label>()
  const input = FactorLogin.safeParse({ code: code.trim().toLowerCase() })
  const submit = () => {
    if (busy || !input.success) return
    setBusy(true)
    setError(undefined)
    factorApi
      .finish(input.data.code)
      .then(({ result }) => {
        if (result === 'done') return success()
        if (result === 'gone') return restart()
        setCode('')
        setBusy(false)
        setError(result === 'locked' ? 'sfLocked' : 'suCodeWrong')
      })
      .catch((e: unknown) => {
        setBusy(false)
        setError(errorLabel(e))
      })
  }
  return (
    // A new field after the switch starts empty and takes the cursor.
    <EntryForm key={String(spare)} submit={submit} focus>
      <Head title={t('sfTitle')}>{t(spare ? 'sfSpareText' : 'sfText')}</Head>
      {spare ? (
        <Field
          type="text"
          name="code"
          label={t('sfSpare')}
          value={code}
          change={setCode}
          maxLength={20}
          autoComplete="off"
        />
      ) : (
        <CodeField label={t('suCode')} value={code} change={setCode} />
      )}
      <Problem t={t} error={error} />
      <Submit busy={busy} ready={input.success}>
        {t('signIn')}
      </Submit>
      <Button
        variant="link"
        disabled={busy}
        onClick={() => {
          setSpare(!spare)
          setCode('')
          setError(undefined)
        }}
      >
        {t(spare ? 'sfUseApp' : 'sfUseSpare')}
      </Button>
    </EntryForm>
  )
}
