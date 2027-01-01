import { Suspense, useEffect, useState, type ComponentProps } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { DemoProfile } from '@crawlfoundry/contracts/session'
import { FactorLogin } from '@crawlfoundry/contracts/factor'
import { Badge, Button, Field, Loading, Notice, Select } from '@crawlfoundry/ui'
import { api } from './api.ts'
import type { Shell } from './context.ts'
import { CodeField, EntryForm, EntryPage, Head, Password } from './entry.tsx'
import { factorApi } from './factor-api.ts'
import type { SetupVisitor } from './first-setup-visitor.tsx'
import { screenModule } from './screen-module.tsx'
import {
  audience,
  ForgotPage,
  isEmail,
  legalLinks,
  Problem,
  entryError,
  type EntryError,
  SignupPage,
  Submit,
  type EntryPlace,
  type EntryProps,
} from './signup.tsx'

const Visitor = screenModule<ComponentProps<typeof SetupVisitor>>(() =>
  import('./first-setup-visitor.tsx').then((m) => m.SetupVisitor),
)

// Every page without a session: set up, sign in, sign up, forgotten password.
export function Login({
  shell,
  place,
  expired,
  go,
  success,
}: {
  shell: Shell
  place: EntryPlace
  expired: boolean
  go: EntryProps['go']
  success: EntryProps['success']
}) {
  const { t } = shell
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    retry: false,
  })
  const queries = useQueryClient()
  const [email, setEmail] = useState('')
  const [again, setAgain] = useState(false)
  // Without an operator every address leads to the first page of the setup.
  const astray = !!data?.setup && !data.demo && !place.startsWith('/setup')
  useEffect(() => {
    if (astray) go('/setup', true)
  }, [astray, go])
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
  const props = { shell, expired, capabilities: data, email, setEmail, go, success }
  if (data.demo) return <Demo {...props} />
  if (data.setup)
    return (
      <Suspense
        fallback={
          <div className="entry">
            <Loading label={t('loading')} />
          </div>
        }
      >
        <Visitor
          t={t}
          shell={shell}
          sharedNetwork={!!data.sharedNetwork}
          account={place === '/setup/account'}
          go={go}
          success={() => {
            queries.setQueryData(['capabilities'], { ...data, setup: false })
            success('/setup')
          }}
          refresh={() => refetch()}
        />
      </Suspense>
    )
  if (place === '/signup') return <SignupPage {...props} />
  if (place === '/forgot') return <ForgotPage {...props} />
  return <SignIn {...props} />
}

function Demo({ shell, success, expired }: EntryProps & { expired: boolean }) {
  const { t } = shell
  const [profile, setProfile] = useState<DemoProfile>('owner')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<EntryError>()
  const submit = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    api
      .demo(profile)
      .then(() => success())
      .catch((e: unknown) => {
        setError(entryError(e))
        setBusy(false)
      })
  }
  return (
    <EntryPage shell={shell} title={t('demo')}>
      <EntryForm submit={submit}>
        {expired && <Notice alert title={t('sessionEnded')} />}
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

function SignIn({
  shell,
  capabilities,
  email,
  setEmail,
  go,
  success,
  expired,
}: EntryProps & { expired: boolean }) {
  const { t } = shell
  const [password, setPassword] = useState('')
  const [second, setSecond] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<EntryError>()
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
        setError(entryError(e))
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
  const legal = legalLinks(t, capabilities.links)
  return (
    <EntryPage
      shell={shell}
      title={t('signIn')}
      news={audience(capabilities)}
      foot={
        (open || legal) && (
          <>
            {open && (
              <>
                {t('suNewHere')}
                <Button variant="link" onClick={() => go('/signup')}>
                  {t(capabilities.signup === 'approval' ? 'suAskTitle' : 'suTitle')}
                </Button>
              </>
            )}
            {legal}
          </>
        )
      }
    >
      <EntryForm submit={submit}>
        <Head title={t('signIn')} />
        {expired && <Notice alert title={t('sessionEnded')} />}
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
  const [error, setError] = useState<EntryError>()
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
        setError(entryError(e))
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
