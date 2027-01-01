import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { hc } from 'hono/client'
import type { OperatorUserApi } from '@crawlfoundry/server/operator-users'
import { PasswordResetResult } from '@crawlfoundry/contracts/operator-users'
import { Brand, Button, Field, Notice, PageHeader, Panel } from '@crawlfoundry/ui'
import { errorLabel, read, RequestError } from './api.ts'
import type { Shell } from './context.ts'
import type { Feed } from './live.ts'
import { EntryLanguage } from './appearance.tsx'
import type { Label } from './messages.ts'

const endpoint = hc<OperatorUserApi>('/').api.v1['password-reset']

// The mailed link opens this page without a session. It sets the password and
// never signs in by itself.
export function PasswordResetPage({ shell, token, feed }: { shell: Shell; token: string; feed: Feed }) {
  const { t } = shell
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [gone, setGone] = useState(!token)
  const [error, setError] = useState<Label>()
  const leave = () => {
    navigate({ to: '/', replace: true })
      .then(() => feed.restart())
      .catch(feed.fail)
  }
  const submit = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    read(endpoint.$post({ json: { token, password } }), PasswordResetResult)
      .then(() => setDone(true))
      .catch((e: unknown) => {
        if (e instanceof RequestError && e.code === 'not_found') setGone(true)
        else setError(errorLabel(e))
      })
      .finally(() => {
        setPassword('')
        setBusy(false)
      })
  }
  return (
    <div className="entry">
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand home={leave} />
        <Panel className="login">
          {done || gone ? (
            <div className="stack">
              <Notice
                alert={!done}
                icon={done ? 'done' : 'error'}
                title={t(done ? 'rsDone' : 'rsGone')}
                description={t(done ? 'rsDoneText' : 'rsGoneText')}
              />
              <Button variant="primary" onClick={leave}>
                {t('rsLeave')}
              </Button>
            </div>
          ) : (
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault()
                submit()
              }}
            >
              <PageHeader title={t('rsTitle')} />
              <p>{t('rsIntro')}</p>
              <Field
                type="password"
                label={t('orgInvitePassword')}
                autoComplete="new-password"
                minLength={12}
                value={password}
                change={setPassword}
              />
              {error && <Notice alert title={t(error)} />}
              <Button type="submit" variant="primary" disabled={busy || password.length < 12}>
                {t('rsSave')}
              </Button>
            </form>
          )}
        </Panel>
      </div>
    </div>
  )
}
