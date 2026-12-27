import { useEffect, useState } from 'react'
import type { ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import { PublicLinkId, PublicLinkSecret } from '@crawlfoundry/contracts/shared-reports'
import { Brand, Button, Field, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { translator, type Locale } from './messages.ts'
import { ReportPage } from './shared-reports-document.tsx'
import { openPublicReport } from './shared-reports-api.ts'

// The secret travels only in the fragment. It leaves the address bar before the
// first request, so neither history, logs nor referrers keep it.
const id = location.pathname.slice(3)
const secret = location.hash.slice(1)
if (location.hash) history.replaceState(null, '', location.pathname)

type State =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'password'; retry: boolean; wait?: number }
  | { phase: 'ready'; report: ReportPreview }
  | { phase: 'failed'; wait?: number }

export function PublicReport() {
  const locale: Locale = navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en'
  const t = translator(locale)
  const [state, setState] = useState<State>({ phase: 'loading' })
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const request = (guess?: string) => {
    if (!PublicLinkId.safeParse(id).success || !PublicLinkSecret.safeParse(secret).success) {
      setState({ phase: 'missing' })
      return Promise.resolve()
    }
    return openPublicReport({ id, secret, ...(guess ? { password: guess } : {}) }).then(
      (result) =>
        setState(
          result.state === 'ready'
            ? { phase: 'ready', report: result.report }
            : { phase: 'password', retry: result.retry },
        ),
      (error: unknown) =>
        setState(
          error instanceof RequestError && error.code === 'not_found'
            ? { phase: 'missing' }
            : error instanceof RequestError && error.code === 'rate_limited' && error.retryAfter
              ? guess
                ? { phase: 'password', retry: false, wait: error.retryAfter }
                : { phase: 'failed', wait: error.retryAfter }
              : { phase: 'failed' },
        ),
    )
  }
  const retry = () => {
    if (busy) return
    setBusy(true)
    request(password)
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  // Start once and keep the fragment in memory for retries.
  const [started] = useState(() => request)
  useEffect(() => {
    started().catch(() => undefined)
  }, [started])
  useEffect(() => {
    document.title = (state.phase === 'ready' ? state.report.title + ' · ' : '') + 'Crawl Foundry'
  }, [state])
  if (state.phase === 'ready')
    return (
      <main className="public-report">
        <ReportPage
          title={state.report.title}
          body={state.report}
          domain={state.report.domain}
          locale={locale}
        />
      </main>
    )
  return (
    <div className="entry">
      <Panel>
        <Brand />
        {state.phase === 'loading' && <Loading label={t('loading')} />}
        {state.phase === 'missing' && <Notice title={t('plUnavailable')} tone="amber" />}
        {state.phase === 'failed' && (
          <Notice
            title={t(state.wait ? 'rateLimited' : 'networkError')}
            tone="red"
            description={state.wait && t('fvRetryAfter', { seconds: state.wait })}
            action={
              <Button onClick={retry} disabled={busy}>
                {t('retry')}
              </Button>
            }
          />
        )}
        {state.phase === 'password' && (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              if (busy || !password) return
              retry()
            }}
          >
            <p>{t('plAskPassword')}</p>
            {state.wait && (
              <Notice
                title={t('plTooMany')}
                description={t('fvRetryAfter', { seconds: state.wait })}
                tone="amber"
              />
            )}
            {state.retry && <Notice title={t('plWrongPassword')} tone="red" />}
            <Field
              type="password"
              name="report-password"
              label={t('plPasswordField')}
              value={password}
              change={setPassword}
              autoComplete="current-password"
              maxLength={200}
              disabled={busy}
            />
            <Button type="submit" variant="primary" disabled={busy || !password}>
              {t('plShow')}
            </Button>
          </form>
        )}
      </Panel>
    </div>
  )
}
