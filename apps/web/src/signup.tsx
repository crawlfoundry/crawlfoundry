import { useEffect, useState, type ReactNode } from 'react'
import { cleanResetCode, groupResetCode, ResetCode as ValidReset } from '@crawlfoundry/contracts/mail'
import { SignupInput, type SignupStarted } from '@crawlfoundry/contracts/signup'
import { Setup, type Capabilities } from '@crawlfoundry/contracts/session'
import { Button, Field, Loading, Notice, type SymbolName } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import type { Shell } from './context.ts'
import { CodeField, EntryForm, EntryPage, Head, Password, Steps } from './entry.tsx'
import { human } from './human.ts'
import type { Label } from './messages.ts'
import { signupApi } from './signup-api.ts'

export type EntryPlace = (typeof entryPlaces)[number]
// The addresses of visitors. Without one of them the sign-in stands over the wanted page.
export const entryPlaces = ['/', '/signup', '/forgot', '/setup', '/setup/account'] as const
export type EntryProps = {
  shell: Shell
  capabilities: Capabilities
  // The address moves from the sign-in to the next page.
  email: string
  setEmail: (email: string) => void
  go: (place: EntryPlace, replace?: boolean) => void
  // What comes next for a new account: its first website, or the setup for the operator.
  success: (next?: '/start' | '/setup') => void
}
export const audience = (capabilities: Capabilities) => (capabilities.hosted ? 'cloud' : 'selfhost')
export const isEmail = (email: string) => Setup.shape.email.safeParse(email.trim()).success

export type EntryError = Label | { retryAt: number }

export function entryError(error: unknown): EntryError {
  return error instanceof RequestError && error.code === 'rate_limited' && error.retryAfter
    ? { retryAt: Date.now() + error.retryAfter * 1000 }
    : errorLabel(error)
}

export function Problem({
  t,
  error,
  reset,
}: Pick<Shell, 't'> & { error: EntryError | undefined; reset?: boolean }) {
  if (!error) return null
  const title =
    typeof error === 'string'
      ? t(error)
      : t(reset ? 'suResetRetry' : 'suRetry', { time: new Date(error.retryAt).toLocaleString() })
  return <Notice alert tone="red" title={title} />
}
export function Submit({
  busy,
  ready,
  icon,
  children,
}: {
  busy: boolean
  ready: boolean
  icon?: SymbolName
  children: ReactNode
}) {
  return (
    <Button type="submit" variant="primary" disabled={busy || !ready} icon={busy ? 'loading' : icon}>
      {children}
    </Button>
  )
}

// Only the ticket survives a reload. The password never leaves the page.
const kept = {
  key: 'cf.signup',
  read: () => sessionStorage.getItem(kept.key) ?? '',
  write: (ticket: string) => sessionStorage.setItem(kept.key, ticket),
  clear: () => sessionStorage.removeItem(kept.key),
}

const legal = { imprint: 'fsImprint', privacy: 'fsPrivacy', terms: 'fsTerms' } as const
// The legal pages of the operator, below the sign-in. Nothing without a link.
export function legalLinks(t: Shell['t'], links: Partial<NonNullable<Capabilities['links']>> = {}) {
  const shown = (['imprint', 'privacy', 'terms'] as const).flatMap((page) => {
    const href = links[page]
    return href ? [{ page, href }] : []
  })
  return shown.length ? (
    <span className="entry-legal">
      {shown.map(({ page, href }) => (
        <a key={page} href={href} target="_blank" rel="noopener noreferrer">
          {t(legal[page])}
        </a>
      ))}
    </span>
  ) : null
}
function Terms({ t, links }: Pick<Shell, 't'> & Pick<Capabilities, 'links'>) {
  if (!links?.terms && !links?.privacy) return null
  const link = (href: string | null, label: Label) =>
    href && (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {t(label)}
      </a>
    )
  return (
    <p className="entry-note">
      {links.terms && (
        <>
          {t('suTermsBefore')} {link(links.terms, 'suTerms')}
          {t('suTermsAfter')}{' '}
        </>
      )}
      {links.privacy && (
        <>
          {t('suPrivacyBefore')} {link(links.privacy, 'suPrivacy')}.
        </>
      )}
    </p>
  )
}

export function SignupPage(props: EntryProps) {
  const { shell, capabilities, email, setEmail, go, success } = props
  const { t } = shell
  const way = capabilities.signup ?? 'closed'
  const [started, setStarted] = useState<SignupStarted>()
  const [restoring, setRestoring] = useState(() => !!kept.read())
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<EntryError>()
  // A person who reloads while waiting for the mail stays at the code.
  useEffect(() => {
    const ticket = kept.read()
    if (!ticket) return
    let current = true
    signupApi
      .state(ticket)
      .then((state) => {
        if (!current) return
        setEmail(state.email)
        setStarted({ ...state, ticket })
      })
      .catch((e: unknown) => {
        if (e instanceof RequestError && e.code === 'not_found') kept.clear()
      })
      .finally(() => {
        if (current) setRestoring(false)
      })
    return () => {
      current = false
    }
  }, [setEmail])
  const restart = () => {
    kept.clear()
    setStarted(undefined)
    setPassword('')
    setError(undefined)
  }
  const leave = () => {
    kept.clear()
    go('/')
  }
  const news = audience(capabilities)
  const signIn = (
    <>
      {t('suHaveAccount')}
      <Button variant="link" onClick={leave}>
        {t('signIn')}
      </Button>
    </>
  )
  if (restoring)
    return (
      <EntryPage shell={shell} title={t('suTitle')} news={news}>
        <Loading label={t('loading')} />
      </EntryPage>
    )
  if (started?.step === 'code')
    return (
      <EntryPage shell={shell} title={t('suCodeTitle')} news={news} home={leave} foot={signIn}>
        <CodeStep
          shell={shell}
          started={started}
          password={password}
          steps
          done={() => {
            kept.clear()
            success('/start')
          }}
          again={restart}
          known={leave}
        />
      </EntryPage>
    )
  if (started)
    return (
      <EntryPage shell={shell} title={t('suAskedTitle')} home={leave}>
        <div className="stack">
          <Head title={t(started.step === 'approved' ? 'suApprovedTitle' : 'suAskedTitle')}>
            {t(started.step === 'approved' ? 'suApprovedText' : 'suAskedText')}
          </Head>
          <Button variant="primary" onClick={leave}>
            {t('rsLeave')}
          </Button>
        </div>
      </EntryPage>
    )
  if (way === 'closed')
    return (
      <EntryPage
        shell={shell}
        title={t('suClosedTitle')}
        home={leave}
        foot={legalLinks(t, capabilities.links)}
      >
        <div className="stack">
          <Head title={t('suClosedTitle')}>{t('suClosedText')}</Head>
          <Button variant="primary" onClick={leave}>
            {t('rsLeave')}
          </Button>
        </div>
      </EntryPage>
    )
  const input = SignupInput.omit({ proof: true }).safeParse({ email: email.trim(), password })
  const submit = () => {
    if (busy || !input.success) return
    setBusy(true)
    setError(undefined)
    human
      .take()
      .then((proof) => signupApi.start(input.data.email, password, proof))
      .then((next) => {
        kept.write(next.ticket)
        setStarted(next)
      })
      .catch((e: unknown) => setError(entryError(e)))
      .finally(() => setBusy(false))
  }
  const title = t(way === 'approval' ? 'suAskTitle' : 'suTitle')
  const promise =
    capabilities.welcome === 'gift' ? 'suGift' : capabilities.welcome === 'audit' ? 'suAudit' : 'suFree'
  return (
    <EntryPage
      shell={shell}
      title={title}
      news={news}
      home={leave}
      foot={
        <>
          {signIn}
          {legalLinks(t, { imprint: capabilities.links?.imprint })}
        </>
      }
    >
      <EntryForm submit={submit} focus>
        <Steps t={t} at={1} of={3} />
        <Head title={title}>
          {t(way === 'approval' ? 'suAskText' : capabilities.hosted ? promise : 'suOwnText')}
        </Head>
        <Field
          type="email"
          name="email"
          label={t('email')}
          autoComplete="email"
          value={email}
          change={(next) => {
            human.prepare()
            setEmail(next)
          }}
        />
        <Password t={t} value={password} change={setPassword} fresh />
        <Problem t={t} error={error} />
        <Submit busy={busy} ready={input.success}>
          {title}
        </Submit>
        <Terms t={t} links={capabilities.links} />
      </EntryForm>
    </EntryPage>
  )
}

function useDelivery(ticket: string, reset: boolean, until?: number | null) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const stop = Math.min(until ?? Infinity, Date.now() + 900000)
    const check = async () => {
      const read = reset ? signupApi.resetState : signupApi.state
      const result = await read(ticket).catch(() => null)
      if (!current) return
      if (result?.reason === 'code_undelivered') setFailed(true)
      else if (Date.now() < stop) timer = setTimeout(later, 10000)
    }
    function later() {
      check().catch(() => undefined)
    }
    setFailed(false)
    if (ticket) timer = setTimeout(later, 3000)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [ticket, reset, until])
  return failed
}

// The mailed code, for a new account and for a new person with an invitation.
export function CodeStep({
  shell,
  started,
  receipt,
  password,
  steps = false,
  done,
  again,
  known,
}: {
  shell: Shell
  started: SignupStarted
  receipt?: string | undefined
  password: string
  steps?: boolean
  done: () => void
  again: () => void
  // The account exists, but this password does not open it.
  known: () => void
}) {
  const { t } = shell
  const [code, setCode] = useState('')
  // Asked once more only after a reload.
  const [ask] = useState(!password)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [state, setState] = useState<'open' | 'spent' | 'gone' | 'known'>('open')
  const [error, setError] = useState<EntryError>()
  const [delivery, setDelivery] = useState(started)
  const failedDelivery = useDelivery(started.ticket, false, delivery.codeUntil)
  const secret = ask ? typed : password
  const failed = (e: unknown) => {
    setCode('')
    if (e instanceof RequestError && e.code === 'not_found') setState('gone')
    else setError(entryError(e))
  }
  const submit = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    signupApi
      .confirm(started.ticket, code, secret, receipt)
      .then(({ result }) => {
        if (result === 'done') return done()
        setCode('')
        if (result === 'wrong') setError('suCodeWrong')
        else setState(result)
      })
      .catch((e: unknown) => {
        // The code was right and the account stands, only the password differs.
        if (e instanceof RequestError && e.code === 'unauthorized') setState('known')
        else failed(e)
      })
      .finally(() => setBusy(false))
  }
  const renew = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    signupApi
      .renew(started.ticket)
      .then((next) => {
        setDelivery({ ...next, ticket: started.ticket })
        setCode('')
        setSent(true)
        setState('open')
      })
      .catch(failed)
      .finally(() => setBusy(false))
  }
  if (state === 'gone' || state === 'known')
    return (
      <div className="stack">
        <Head title={t(state === 'gone' ? 'suGoneTitle' : 'suReadyTitle')}>
          {t(state === 'gone' ? 'suGoneText' : 'suReadyText')}
        </Head>
        <Button variant="primary" onClick={state === 'gone' ? again : known}>
          {t(state === 'gone' ? 'suAgain' : 'rsLeave')}
        </Button>
      </div>
    )
  return (
    <EntryForm submit={submit} focus>
      {steps && <Steps t={t} at={2} of={3} />}
      <Head title={t('suCodeTitle')}>{t('suCodeText', { email: started.email })}</Head>
      {(failedDelivery || delivery.reason) && <Problem t={t} error="suUndelivered" />}
      {state === 'spent' ? (
        <>
          <Notice alert tone="amber" title={t('suSpentTitle')} description={t('suSpentText')} />
          <Problem t={t} error={error} />
          <Button variant="primary" disabled={busy} onClick={renew}>
            {t('suCodeNew')}
          </Button>
        </>
      ) : (
        <>
          <CodeField label={t('suCode')} value={code} change={setCode} />
          {ask && <Password t={t} value={typed} change={setTyped} />}
          <Problem t={t} error={error} />
          <Submit busy={busy} ready={code.length === 6 && secret.length >= 12}>
            {t('suNext')}
          </Submit>
        </>
      )}
      <p className="entry-note">
        <span role="status">{t(sent ? 'suSent' : 'suNoMail')}</span>{' '}
        {state === 'open' && (!sent || failedDelivery) && (
          <Button variant="link" disabled={busy} onClick={renew}>
            {t('suCodeNew')}
          </Button>
        )}{' '}
        <Button variant="link" disabled={busy} onClick={again}>
          {t(steps ? 'suOtherAddress' : 'suBack')}
        </Button>
      </p>
    </EntryForm>
  )
}

function ResetCode({
  shell: { t },
  ticket,
  email,
  setEmail,
  again,
  leave,
}: Pick<EntryProps, 'shell' | 'email' | 'setEmail'> & {
  ticket: string
  again: () => void
  leave: () => void
}) {
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<EntryError>()
  const failed = useDelivery(ticket, true)
  const ready =
    isEmail(email) &&
    ValidReset.safeParse(code).success &&
    Setup.shape.password.safeParse(password).success
  const submit = () => {
    if (!ready || busy) return
    setBusy(true)
    setError(undefined)
    signupApi
      .reset(email.trim(), code, password)
      .then(({ result }) => {
        if (result === 'done') {
          setPassword('')
          setDone(true)
        } else setError('suResetWrong')
        setCode('')
      })
      .catch((e: unknown) => setError(entryError(e)))
      .finally(() => setBusy(false))
  }
  if (done)
    return (
      <div className="stack">
        <Head title={t('rsDone')}>{t('rsDoneText')}</Head>
        <Button variant="primary" onClick={leave}>
          {t('signIn')}
        </Button>
      </div>
    )
  return (
    <EntryForm submit={submit} focus>
      <Head title={t('suForgotSent')}>
        {ticket ? t('suForgotSentText', { email }) : t('suResetHint')}
      </Head>
      <Field
        type="email"
        name="email"
        label={t('email')}
        autoComplete="email"
        value={email}
        change={setEmail}
      />
      <Field
        type="text"
        maxLength={128}
        name="code"
        label={t('suResetCode')}
        autoComplete="one-time-code"
        value={groupResetCode(code)}
        change={(value) => setCode(cleanResetCode(value))}
      />
      <Password t={t} value={password} change={setPassword} fresh />
      <p className="entry-note">{t('rsIntro')}</p>
      <Problem t={t} reset error={error ?? (failed ? 'suResetDelivery' : undefined)} />
      <Submit busy={busy} ready={ready}>
        {t('rsSave')}
      </Submit>
      {ticket && typeof error !== 'object' && <p className="entry-note">{t('suForgotWait')}</p>}
      <Button variant="link" disabled={busy} onClick={again}>
        {t('suCodeNew')}
      </Button>
    </EntryForm>
  )
}

export function ForgotPage({ shell, capabilities, email, setEmail, go }: EntryProps) {
  const { t } = shell
  const [busy, setBusy] = useState(false)
  const [ticket, setTicket] = useState<string>()
  const [error, setError] = useState<EntryError>()
  const back = (
    <Button variant="link" onClick={() => go('/')}>
      {t('orgInviteBack')}
    </Button>
  )
  const submit = () => {
    if (busy || !isEmail(email)) return
    setBusy(true)
    setError(undefined)
    human
      .take()
      .then((proof) => signupApi.forgot(email.trim(), proof))
      .then((result) => setTicket(result.ticket))
      .catch((e: unknown) => setError(entryError(e)))
      .finally(() => setBusy(false))
  }
  const page = (children: ReactNode) => (
    <EntryPage
      shell={shell}
      title={t('suForgotTitle')}
      news={audience(capabilities)}
      home={() => go('/')}
      foot={
        <>
          {back}
          {legalLinks(t, capabilities.links)}
        </>
      }
    >
      {children}
    </EntryPage>
  )
  if (ticket !== undefined)
    return page(
      <ResetCode
        shell={shell}
        ticket={ticket}
        email={email}
        setEmail={setEmail}
        again={() => setTicket(undefined)}
        leave={() => go('/')}
      />,
    )
  const existing = (
    <Button variant="link" disabled={busy} onClick={() => setTicket('')}>
      {t('suHasCode')}
    </Button>
  )
  if (!capabilities.mail)
    return page(
      <div className="stack">
        <Head title={t('suForgotTitle')}>{t('suForgotNoMail')}</Head>
        {existing}
        <details className="entry-note">
          <summary>{t('suForgotOwn')}</summary>
          <p>{t('suForgotCommand')}</p>
          <code>node dist/cf.mjs reset</code>
        </details>
      </div>,
    )
  return page(
    <EntryForm submit={submit} focus>
      <Head title={t('suForgotTitle')}>{t('suForgotText')}</Head>
      <Field
        type="email"
        name="email"
        label={t('email')}
        autoComplete="email"
        value={email}
        change={(next) => {
          human.prepare()
          setEmail(next)
        }}
      />
      <Problem t={t} error={error} reset />
      {existing}
      <Submit busy={busy} ready={isEmail(email)}>
        {t('acEmailSend')}
      </Submit>
    </EntryForm>,
  )
}
