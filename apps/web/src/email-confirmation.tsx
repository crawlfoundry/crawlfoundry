import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Brand, Button, Notice, PageHeader, Panel } from '@crawlfoundry/ui'
import { api, errorLabel, RequestError } from './api.ts'
import type { Shell } from './context.ts'
import type { Feed } from './live.ts'
import { EntryLanguage } from './appearance.tsx'
import type { Label } from './messages.ts'

// The mailed link opens this page, with or without a session. Opening it changes
// nothing: mail programs follow links on their own, only the button confirms.
export function EmailConfirmationPage({
  shell,
  token,
  feed,
  session,
}: {
  shell: Shell
  token: string
  feed: Feed
  session: boolean
}) {
  const { t } = shell
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState<string>()
  const [gone, setGone] = useState(!token)
  const [error, setError] = useState<Label>()
  const leave = () => {
    navigate({ to: '/', replace: true })
      .then(() => feed.restart())
      .catch(feed.fail)
  }
  const confirm = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    api
      .confirmEmail(token)
      .then((result) => setEmail(result.email))
      .catch((e: unknown) => {
        if (e instanceof RequestError && e.code === 'not_found') setGone(true)
        else setError(errorLabel(e))
      })
      .finally(() => setBusy(false))
  }
  return (
    <div className="entry">
      <div className="entry-controls">
        <EntryLanguage {...shell} />
      </div>
      <div className="entry-wrap">
        <Brand home={leave} />
        <Panel className="login">
          {email || gone ? (
            <div className="stack">
              <Notice
                alert={!email}
                icon={email ? 'done' : 'error'}
                title={t(email ? 'emDone' : 'rsGone')}
                description={email ? t('emDoneText', { email }) : t('emGoneText')}
              />
              <Button variant="primary" onClick={leave}>
                {t(session ? 'emLeave' : 'rsLeave')}
              </Button>
            </div>
          ) : (
            <div className="stack">
              <PageHeader title={t('emTitle')} />
              <p>{t('emIntro')}</p>
              {error && <Notice alert title={t(error)} />}
              <Button variant="primary" disabled={busy} onClick={confirm}>
                {t('emConfirm')}
              </Button>
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}
