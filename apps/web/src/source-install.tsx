import { VisitorCheck } from './visitor-check.tsx'
import { previousAccount as earlierConnection } from './source-measurement.ts'
import { useEffect, useState, useRef } from 'react'
import { Badge, Button, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { SourceError, sourceName } from './source-info.tsx'
import { DailySchedule } from './source-daily.tsx'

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
// Keeps the open report current while its tab is visible and offers one manual refresh.
export function useSourceRefresh(state: SourceState | undefined, source: Connection | null | undefined) {
  const { client } = usePage()
  const { run, pending, problem } = useCommand()
  const attempted = useRef(0)
  const [now, tick] = useState(() => Date.now())
  const allowed =
    !!state &&
    !!source &&
    state.canManage &&
    state.canRefresh === true &&
    !source.restored &&
    state.providers.includes(source.provider)
  const latest = source?.attemptedAt ?? 0
  const seconds = Math.max(0, Math.ceil((latest + (source?.loading ? 90000 : 30000) - now) / 1000))
  const google = state?.feature === 'googleSearch'
  const feature = state?.feature
  const id = source?.id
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
      !feature ||
      !id ||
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
      run(() => client.sourceRefresh({ feature, id, automatic: true }))
    }, 100)
    return () => window.clearTimeout(controller)
  }, [now, allowed, google, id, latest, pending, client, feature])
  return {
    allowed,
    seconds,
    pending,
    problem,
    refresh: () => {
      if (feature && id) run(() => client.sourceRefresh({ feature, id, automatic: false }))
    },
  }
}
export type SourceRefresh = ReturnType<typeof useSourceRefresh>

// Only what needs attention: a failed, restored or waiting connection.
export function sourceNeedsAttention(state: SourceState, source: Connection) {
  const google = state.feature === 'googleSearch'
  return (
    source.restored ||
    earlierConnection(source) ||
    (!!source.failure && !(google && source.failure === 'empty' && !source.snapshot)) ||
    (state.canManage &&
      state.canRefresh === false &&
      (source.provider === 'gsc' || source.provider === 'ga4')) ||
    (source.provider === 'tracking' && !source.receivedAt && !source.failure)
  )
}
export function SourceStatus({
  state,
  source,
  install,
}: {
  state: SourceState
  source: Connection
  // Opens the snippet, for those who may install it.
  install?: (() => void) | undefined
}) {
  const { t } = usePage()
  const google = state.feature === 'googleSearch'
  const previousAccount = earlierConnection(source)
  return (
    <>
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
        // Setup still open: a card of its own with the next step, not a line above the page.
        <Panel className="source-setup">
          <Notice
            icon="clock"
            title={t('scPending')}
            description={t('scPendingHint', { domain: source.label })}
            action={
              install && (
                <Button icon="copy" onClick={install}>
                  {t('scSnippet')}
                </Button>
              )
            }
          />
        </Panel>
      )}
    </>
  )
}

// "Google Search Console · Datenstand 17.12.2026, 22:51" for the head icon.
export function sourceSummary(t: ReturnType<typeof usePage>['t'], locale: string, source: Connection) {
  return (
    sourceName(t, source.provider) +
    (source.fetchedAt ? ' · ' + t('scLast', { time: at(source.fetchedAt, locale) }) : '')
  )
}

// The one place for a connection: its state, the daily fetch and every action.
export function SourceConnection({
  state,
  source,
  sync,
  show,
  renew,
  remove,
  close,
}: {
  state: SourceState
  source: Connection
  sync: SourceRefresh
  show: () => void
  renew: () => void
  remove: () => void
  close: () => void
}) {
  const { t, locale, site } = usePage()
  const { allowed, seconds, pending, refresh, problem } = sync
  const previousAccount = earlierConnection(source)
  const google = state.feature === 'googleSearch'
  const healthy = !source.failure && !source.restored && !previousAccount
  return (
    <Dialog title={t('drConnection')} close={close} closeLabel={t('close')}>
      <div className="stack source-connection">
        <div className="feature-row split">
          <strong className="url-path">{site.domain}</strong>
          <Badge tone={healthy ? 'teal' : 'amber'} icon="link">
            {sourceName(t, source.provider)}
          </Badge>
        </div>
        <dl className="confirmation">
          {source.fetchedAt && (
            <>
              <dt>{t('scData')}</dt>
              <dd>
                {at(source.fetchedAt, locale)}
                {allowed ? ' · ' + t(google ? 'scGscEvery' : 'scEvery') : ''}
              </dd>
            </>
          )}
          {source.failure && source.attemptedAt && (
            <>
              <dt>{t('scTried')}</dt>
              <dd>{at(source.attemptedAt, locale)}</dd>
            </>
          )}
        </dl>
        {problem}
        {state.canManage && (
          <div className="feature-row source-actions">
            {allowed && (
              <Button
                disabled={!!seconds || pending}
                icon={pending ? 'loading' : 'refresh'}
                onClick={refresh}
              >
                {seconds ? t('scRefreshWait', { seconds }) : t('scRefresh')}
              </Button>
            )}
            {(source.provider === 'gsc' || source.provider === 'ga4') &&
              state.providers.includes(source.provider) && (
                <Button icon="switch" disabled={pending} onClick={renew}>
                  {t('gcRenew')}
                </Button>
              )}
            {state.install && (
              <Button icon="copy" disabled={pending} onClick={show}>
                {t('scShow')}
              </Button>
            )}
            <VisitorCheck state={state} />
          </div>
        )}
        {!source.restored && source.fetchedAt && !previousAccount && (
          <DailySchedule key={source.id} source={source} feature={state.feature} allowed={allowed} />
        )}
        <div className="feature-row split">
          {state.canManage ? (
            <Button variant="ghost" icon="offline" disabled={pending} onClick={remove}>
              {t('scDrop')}
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>
    </Dialog>
  )
}
