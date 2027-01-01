import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { pendingView } from './paths.ts'
import { Brand, Button, Field, PageHeader, Loading, Notice, Panel } from '@crawlfoundry/ui'
import type { SignupStarted } from '@crawlfoundry/contracts/signup'
import { api, RequestError } from './api.ts'
import { displayDate, type Shell } from './context.ts'
import { EntryLanguage } from './appearance.tsx'
import type { Feed } from './live.ts'
import { invitationLink } from './invitation-link.ts'
import { directoryApi } from './organization-api.ts'
import { accessText } from './organization-activity.ts'
import { EntryPage, Password } from './entry.tsx'
import { SecondStep } from './login.tsx'
import { CodeStep, entryError, Problem, type EntryError } from './signup.tsx'
import { signupApi } from './signup-api.ts'

export function InvitationPage({
  shell,
  token,
  feed,
  session,
  generation,
  version,
}: {
  shell: Shell
  token: string
  feed: Feed
  session: string | undefined
  generation: number
  version: number
}) {
  const { t, locale } = shell
  const navigate = useNavigate()
  const [name, setName] = useState('')
  // The server never says whether the address has an account. The person knows.
  const [returning, setReturning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<EntryError>()
  const [secret, setSecret] = useState('')
  // A hosted installation asks a new person for a mailed code first.
  const [started, setStarted] = useState<SignupStarted>()
  const [factor, setFactor] = useState(false)
  const capabilities = useQuery({
    queryKey: ['capabilities'],
    queryFn: api.capabilities,
    retry: false,
  })
  const query = useQuery({
    queryKey: ['invite', generation, version],
    queryFn: ({ signal }) => directoryApi.preview(token, signal, session),
    enabled: !!token,
    gcTime: 0,
    retry: false,
  })
  const preview = query.data
  const mode = preview?.mode === 'guest' ? (returning ? 'login' : 'register') : preview?.mode
  const back = () => {
    navigate({ to: '/', replace: true }).catch(feed.fail)
  }
  // The organization address needs the session data, so the view waits in
  // the address module until the next session has loaded (paths.ts).
  async function enter(org?: string) {
    if (
      preview &&
      invitationLink.getVersion() === version &&
      invitationLink.read() === token &&
      location.pathname === '/invite'
    ) {
      const { level, scope } = preview.permission
      const to = level === 'customer' ? '/org/berichte' : scope === 'none' ? '/org/guthaben' : '/org'
      pendingView.set(to, org ? { org } : {})
      await navigate({ to: '/', replace: true })
    }
  }
  async function submit() {
    if (!preview || busy) return
    setBusy(true)
    setError(undefined)
    const password = secret
    try {
      if (mode === 'register' && capabilities.data?.invitation === 'code') {
        setStarted(await signupApi.invited(token, name.trim(), password))
        setBusy(false)
        return
      }
      if (mode !== 'register') setSecret('')
      if (mode === 'switch' && session) await api.logout(session)
      else if (mode === 'login') {
        if ((await api.login(preview.email, password)).factor) {
          setFactor(true)
          setBusy(false)
          return
        }
      } else if (mode === 'register' || (mode === 'accept' && session)) {
        const result =
          mode === 'register'
            ? await directoryApi.register(token, name.trim(), password)
            : await directoryApi.accept(token, session!, invitationLink.receipt())
        await enter(result.organizationId)
      }
      feed.restart()
    } catch (e) {
      setError(
        e instanceof RequestError && e.code === 'not_found'
          ? mode === 'register'
            ? 'orgInviteRefused'
            : 'orgInviteError'
          : entryError(e),
      )
      setBusy(false)
    }
  }
  const failure =
    query.error instanceof RequestError && ['network', 'unavailable', 'proxy'].includes(query.error.code)
  if (started)
    return (
      <EntryPage shell={shell} title={t('suCodeTitle')} home={back}>
        <CodeStep
          shell={shell}
          started={started}
          receipt={invitationLink.receipt()}
          password={secret}
          done={() => {
            enter()
              .then(() => feed.restart())
              .catch(feed.fail)
          }}
          again={() => setStarted(undefined)}
          known={back}
        />
      </EntryPage>
    )
  if (factor)
    return (
      <EntryPage shell={shell} title={t('sfTitle')} home={back}>
        <SecondStep
          t={t}
          success={feed.restart}
          restart={() => {
            setFactor(false)
            setError('sfGone')
          }}
        />
      </EntryPage>
    )
  return (
    <div className="entry entry-page">
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand home={back} />
        <Panel className="login">
          {!token || query.isError ? (
            <Notice
              alert
              title={t(failure ? 'networkError' : 'orgInviteError')}
              action={
                failure && (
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
              className="stack"
              onSubmit={(e) => {
                e.preventDefault()
                submit().catch(feed.fail)
              }}
            >
              <PageHeader title={t('orgInvitationFor', { name: preview.organization })} />
              <p>
                {t('orgInvitationMail', {
                  email: preview.email,
                  expiry: displayDate(preview.expiresAt, locale),
                })}
              </p>
              <p className="sub">
                {accessText(
                  t,
                  preview.permission.role,
                  preview.permission.scope,
                  preview.permission.level,
                  preview.permission.billing,
                )}
              </p>
              {mode === 'switch' && <p>{t('orgInviteSwitch')}</p>}
              {(mode === 'login' || mode === 'register') && (
                <div className="segment invite-choice" role="group" aria-label={t('orgInviteAccount')}>
                  {[false, true].map((known) => (
                    <Button
                      key={String(known)}
                      variant="ghost"
                      active={returning === known}
                      aria-pressed={returning === known}
                      disabled={busy}
                      onClick={() => {
                        setReturning(known)
                        setError(undefined)
                      }}
                    >
                      {t(known ? 'orgInviteKnown' : 'orgInviteNew')}
                    </Button>
                  ))}
                </div>
              )}
              {mode === 'register' && (
                <Field
                  type="text"
                  label={t('orgInviteName')}
                  change={setName}
                  value={name}
                  maxLength={120}
                  autoComplete="name"
                />
              )}
              {(mode === 'login' || mode === 'register') && (
                <Password
                  key={mode}
                  t={t}
                  value={secret}
                  change={setSecret}
                  fresh={mode === 'register'}
                />
              )}
              <Problem t={t} error={error} />
              {mode === 'member' ? (
                <p>{t('orgInviteMember')}</p>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    busy ||
                    (mode === 'login' && !secret) ||
                    (mode === 'register' &&
                      (!name.trim() || secret.length < 12 || capabilities.isPending))
                  }
                >
                  {t(
                    mode === 'register'
                      ? 'orgInviteRegister'
                      : mode === 'login'
                        ? 'orgInviteLogin'
                        : mode === 'switch'
                          ? 'orgInviteSwitchButton'
                          : 'orgInviteAccept',
                  )}
                </Button>
              )}
            </form>
          )}
          <Button variant="link" onClick={back}>
            {t(session ? 'dashboard' : 'orgInviteBack')}
          </Button>
        </Panel>
      </div>
    </div>
  )
}
