import { VisitorCheck } from './visitor-check.tsx'
import { previousAccount as earlierConnection } from './source-measurement.ts'
import { useEffect, useState, useRef } from 'react'
import { Badge, Button, Dialog, Notice } from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { SourceError, sourceName } from './source-info.tsx'
import { DailyPlan } from './source-daily.tsx'

function at(ms: number, locale: string) {
  return new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
}
export function InstallScript({ initial, close }: { initial: SourceState; close: () => void }) {
  const { client, site, t, locale } = usePage()
  const [state, set] = useState(initial)
  const [copy, status] = useState<'scCopy' | 'scCopied' | 'scManualCopy'>('scCopy')
  const [checked, check] = useState(false)
  const { run, pending, problem } = useCommand()
  const { source, install } = state
  if (!install || !source || source.provider !== 'tracking') return null
  const snippet = [
    '<script defer',
    '  src="' + install.url + '"',
    '  data-website-id="' + source.id + '"',
    '  data-cf-host="' + site.domain + '"',
    '  data-crawl-foundry-verification="' + install.proof + '"',
    '  referrerpolicy="no-referrer"></script>',
  ].join('\n')
  function copyScript() {
    if (!navigator.clipboard) {
      status('scManualCopy')
      return
    }
    navigator.clipboard
      .writeText(snippet)
      .then(() => status('scCopied'))
      .catch(() => status('scManualCopy'))
  }
  return (
    <Dialog
      title={t('scSnippet') + ' · ' + site.domain}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="source-flow stack">
        {install.local && (
          <Notice tone="amber" icon="monitor" title={t('scLocal')} description={t('scLocalDesc')} />
        )}
        <div className="stack compact">
          <strong>{t('scInsert')}</strong>
          <pre className="source-code">
            <code>{snippet}</code>
          </pre>
          <div className="feature-row">
            <Button icon={copy === 'scCopied' ? 'done' : 'copy'} onClick={copyScript}>
              {t(copy)}
            </Button>
          </div>
        </div>
        <div className="stack compact">
          <h3>{t('scConsent')}</h3>
          <p className="sub">{t('scConsentHint')}</p>
          <pre className="source-code">
            <code>
              {[true, false]
                .map(
                  (flag) =>
                    "window.dispatchEvent(new CustomEvent('crawl-foundry-consent', { detail: " +
                    String(flag) +
                    ' }))',
                )
                .join('\n')}
            </code>
          </pre>
        </div>
        <VisitorCheck state={state} />
        {source.receivedAt ? (
          <Notice
            tone="teal"
            icon="done"
            title={t('scMeasured')}
            description={t('scSignal', { time: at(source.receivedAt, locale) })}
          />
        ) : checked ? (
          <Notice
            icon="clock"
            title={t('scPending')}
            description={t('scPendingHint', { domain: site.domain })}
          />
        ) : null}
        {source.failure && <SourceError issue={source.failure} />}
        {problem}
        <div className="feature-row split">
          <Button onClick={close} disabled={pending}>
            {t(source.receivedAt ? 'scView' : 'scDone')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'checked'}
            disabled={pending}
            onClick={() => {
              run(
                () => client.sourceRefresh({ feature: 'monitoring', id: source.id, automatic: false }),
                (next) => {
                  set(next)
                  check(true)
                },
              )
            }}
          >
            {t('scVerify')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
export function RemoveSource({
  state,
  source,
  close,
}: {
  state: SourceState
  source: Connection
  close: () => void
}) {
  const { t, site, client } = usePage()
  const { run, pending, problem } = useCommand()
  return (
    <Dialog
      title={t('scDrop')}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="stack">
        <strong>
          {sourceName(t, source.provider)} · {source.label}
        </strong>
        <p>{t('scDropHint', { domain: site.domain })}</p>
        {source.provider === 'tracking' && <p className="sub">{t('scRemoveTag')}</p>}
        {problem}
        <div className="feature-row split">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            disabled={pending}
            variant="primary"
            icon={pending ? 'loading' : 'offline'}
            onClick={() =>
              run(() => client.sourceDisconnect({ feature: state.feature, id: source.id }), close)
            }
          >
            {t('scDrop')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
export function SourceTools({
  state,
  source,
  show,
  renew,
  remove,
}: {
  state: SourceState
  source: Connection
  show: () => void
  renew: () => void
  remove: () => void
}) {
  const { t, locale, client } = usePage()
  const { run, pending, problem } = useCommand()
  const attempted = useRef(0)
  const [now, tick] = useState(() => Date.now())
  const allowed =
    state.canManage &&
    state.canRefresh === true &&
    !source.restored &&
    state.providers.includes(source.provider)
  const previousAccount = earlierConnection(source)
  const latest = source.attemptedAt ?? 0
  const seconds = Math.max(0, Math.ceil((latest + (source.loading ? 90000 : 30000) - now) / 1000))
  const google = state.feature === 'googleSearch'
  useEffect(() => {
    if (!allowed) return
    const resume = () => {
      if (!document.hidden) tick(Date.now())
    }
    document.addEventListener('visibilitychange', resume)
    const timer = window.setInterval(resume, seconds ? 1000 : 5000)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      clearInterval(timer)
    }
  }, [allowed, seconds > 0])
  useEffect(() => {
    if (
      !allowed ||
      !latest ||
      pending ||
      now - attempted.current < 30000 ||
      document.hidden ||
      now - latest < (google ? 3600000 : 300000)
    )
      return
    const controller = window.setTimeout(() => {
      if (document.hidden) return
      attempted.current = Date.now()
      run(() => client.sourceRefresh({ feature: state.feature, id: source.id, automatic: true }))
    }, 100)
    return () => window.clearTimeout(controller)
  }, [now, allowed, google, source.id, latest, pending, client, state.feature])
  return (
    <>
      <div className="feature-row split">
        <div className="feature-row">
          <Badge
            tone={source.failure || source.restored || previousAccount ? 'amber' : 'teal'}
            icon="link"
          >
            {sourceName(t, source.provider)}
          </Badge>
          {source.fetchedAt && (
            <span className="sub">
              {t('scLast', { time: at(source.fetchedAt, locale) })}
              {allowed ? ' · ' + t(google ? 'scGscEvery' : 'scEvery') : ''}
            </span>
          )}
          {source.failure && source.attemptedAt && (
            <span className="sub">{t('scAttempt', { time: at(source.attemptedAt, locale) })}</span>
          )}
        </div>
        {state.canManage && (
          <div className="feature-row">
            {allowed && (
              <Button
                disabled={!!seconds || pending}
                icon={pending ? 'loading' : 'refresh'}
                onClick={() =>
                  run(() =>
                    client.sourceRefresh({ feature: state.feature, id: source.id, automatic: false }),
                  )
                }
              >
                {seconds ? t('scRefreshWait', { seconds }) : t('scRefresh')}
              </Button>
            )}
            {!source.restored && source.fetchedAt && !previousAccount && (
              <DailyPlan key={source.id} source={source} feature={state.feature} allowed={allowed} />
            )}
            {(source.provider === 'gsc' || source.provider === 'ga4') &&
              state.providers.includes(source.provider) && (
                <Button icon="switch" disabled={pending} onClick={renew}>
                  {t('gcRenew')}
                </Button>
              )}
            <VisitorCheck state={state} />
            {state.install && (
              <Button icon="copy" disabled={pending} onClick={show}>
                {t('scShow')}
              </Button>
            )}
            <Button variant="ghost" icon="offline" disabled={pending} onClick={remove}>
              {t('scDrop')}
            </Button>
          </div>
        )}
      </div>
      {problem}
      {state.canManage &&
        !source.restored &&
        state.canRefresh === false &&
        (source.provider === 'gsc' || source.provider === 'ga4') && (
          <Notice icon="shield" title={t('gcAsk')} />
        )}
      {source.restored ? (
        <Notice icon="offline" tone="amber" title={t('scRestored')} />
      ) : source.failure && !(google && source.failure === 'empty' && !source.snapshot) ? (
        <SourceError issue={source.failure} stale={!!source.fetchedAt} />
      ) : null}
      {!source.restored && previousAccount ? (
        <Notice icon="clock" tone="amber" title={t('gcAwaitingReport')} />
      ) : null}
      {!source.restored && source.provider === 'tracking' && !source.receivedAt && !source.failure && (
        <Notice
          icon="clock"
          title={t('scPending')}
          description={t('scPendingHint', { domain: source.label })}
        />
      )}
    </>
  )
}
