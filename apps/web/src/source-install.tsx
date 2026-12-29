import { VisitorCheck } from './visitor-check.tsx'
import {
  canRefreshSource,
  connectInactive,
  restoredCounter,
  refreshDue,
  previousAccount as earlierConnection,
} from './source-measurement.ts'
import { useEffect, useState, useRef } from 'react'
import { Badge, Button, Dialog, Notice, Panel } from '@crawlfoundry/ui'
import type { SourceState, Connection } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { CopyButton } from './program-copy.tsx'
import { SourceError, sourceName } from './source-info.tsx'
import { DailySchedule } from './source-daily.tsx'

function at(ms: number, locale: string) {
  return new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
}
// The banner can resolve consent before the deferred script starts listening.
const consent = (allowed: boolean) =>
  'window.crawlFoundryConsent = ' +
  String(allowed) +
  "\nwindow.dispatchEvent(new CustomEvent('crawl-foundry-consent', { detail: " +
  String(allowed) +
  ' }))'

function Snippet({
  text,
  label,
}: {
  text: string
  label: 'scCopy' | 'gsCopyConsent' | 'gsCopyWithdrawal'
}) {
  const { t } = usePage()
  return (
    <>
      <pre className="source-code">
        <code>{text}</code>
      </pre>
      <div className="feature-row">
        <CopyButton t={t} text={text} label={label} />
      </div>
    </>
  )
}

export function InstallScript({
  initial,
  close,
  updated,
}: {
  initial: SourceState
  close: () => void
  updated?: (state: SourceState) => void
}) {
  const { client, site, t, locale } = usePage()
  const [state, set] = useState(initial)
  const [checked, check] = useState(false)
  const { run, pending, problem } = useCommand()
  const { source, install } = state
  const { seconds } = useSourceClock(source, !!state.connect)
  if (!source || source.provider !== 'tracking') return null
  if (!install)
    return (
      <Dialog title={t('scSnippet')} close={close} closeLabel={t('close')}>
        <div className="stack">
          {connectInactive(state, source) ? (
            <Notice
              tone="amber"
              icon="offline"
              title={t('gsConnectInactive')}
              description={t('gsConnectInactiveWhy')}
            />
          ) : (
            <SourceError issue={source.failure ?? 'setup'} />
          )}
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </Dialog>
    )
  const snippet = [
    '<script defer',
    '  src="' + install.url + '"',
    '  data-website-id="' + (install.websiteId ?? source.id) + '"',
    '  data-cf-host="' + site.domain + '"',
    '  data-crawl-foundry-verification="' + install.proof + '"',
    '  referrerpolicy="no-referrer"></script>',
  ].join('\n')
  return (
    <Dialog
      title={t('scSnippet') + ' · ' + site.domain}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="source-flow stack">
        {state.connect && (
          <Notice
            tone="blue"
            icon="link"
            title={t('gsConnectTracking')}
            description={t('gsConnectStore', state.connect)}
          />
        )}
        {install.local && (
          <Notice tone="blue" icon="monitor" title={t('scLocal')} description={t('scLocalDesc')} />
        )}
        <div className="stack compact">
          <strong>{t('scInsert')}</strong>
          <p className="sub">{t('gsTrackerContact')}</p>
          <Snippet text={snippet} label="scCopy" />
        </div>
        <div className="stack compact">
          <h3>{t('scConsent')}</h3>
          <p className="sub">{t('gsTrackerScope')}</p>
          <p>{t('gsConnectConsent')}</p>
          <Snippet text={consent(true)} label="gsCopyConsent" />
          <p>{t('gsConnectWithdraw')}</p>
          <Snippet text={consent(false)} label="gsCopyWithdrawal" />
          <p className="sub">{t('gsTrackerRecheck')}</p>
        </div>
        <VisitorCheck state={state} />
        {source.receivedAt && !source.failure && !pending && !problem ? (
          <Notice
            tone="teal"
            icon="done"
            title={t('scMeasured')}
            description={t('scSignal', { time: at(source.receivedAt, locale) })}
          />
        ) : source.receivedAt ? (
          <p className="sub">{t('scSignal', { time: at(source.receivedAt, locale) })}</p>
        ) : checked && !source.failure && !pending && !problem ? (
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
            disabled={pending || !!seconds}
            onClick={() => {
              run(
                () => client.sourceRefresh({ feature: 'monitoring', id: source.id, automatic: false }),
                (next) => {
                  set(next)
                  updated?.(next)
                  check(true)
                },
              )
            }}
          >
            {seconds ? t('gsConnectVerifyWait', { seconds }) : t('scVerify')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
// A Connect visit is not visible locally until a read has actually run.
export function useSourceClock(source: Connection | null | undefined, allowed: boolean) {
  const [now, tick] = useState(() => Date.now())
  const latest = source?.attemptedAt ?? 0
  const seconds = allowed
    ? Math.max(0, Math.ceil((latest + (source?.loading ? 90000 : 30000) - now) / 1000))
    : 0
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
  return { now, seconds }
}

// Keeps the open report current while its tab is visible and offers one manual refresh.
export function useSourceRefresh(state: SourceState | undefined, source: Connection | null | undefined) {
  const { client } = usePage()
  const { run, pending, problem } = useCommand()
  const attempted = useRef(0)
  const allowed = !!state && !!source && canRefreshSource(state, source)
  const { now, seconds } = useSourceClock(source, allowed)
  const due = refreshDue(source, now)
  const feature = state?.feature
  const id = source?.id
  useEffect(() => {
    if (
      !allowed ||
      !feature ||
      !id ||
      !due ||
      pending ||
      now - attempted.current < 30000 ||
      document.hidden
    )
      return
    const controller = window.setTimeout(() => {
      if (document.hidden) return
      attempted.current = Date.now()
      run(() => client.sourceRefresh({ feature, id, automatic: true }))
    }, 100)
    return () => window.clearTimeout(controller)
  }, [now, allowed, due, id, pending, client, feature])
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
    connectInactive(state, source) ||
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
  fix,
}: {
  state: SourceState
  source: Connection
  // Opens the snippet, for those who may install it.
  install?: (() => void) | undefined
  // Opens the window that brings the connection back.
  fix?: (() => void) | undefined
}) {
  const { t } = usePage()
  const mend = fix && <Button onClick={fix}>{t('vbFix')}</Button>
  const google = state.feature === 'googleSearch'
  const previousAccount = earlierConnection(source)
  if (!source.restored && connectInactive(state, source))
    return (
      <Notice
        tone="amber"
        icon="offline"
        title={t('gsConnectInactive')}
        description={t('gsConnectInactiveWhy')}
        action={mend}
      />
    )
  return (
    <>
      {state.canManage &&
        !source.restored &&
        state.canRefresh === false &&
        (source.provider === 'gsc' || source.provider === 'ga4') && (
          <Notice icon="shield" title={t('gcAsk')} />
        )}
      {source.restored ? (
        <Notice
          icon="offline"
          tone="amber"
          title={t(restoredCounter(source) ? 'scRestoredCounter' : 'scRestored')}
          action={mend}
        />
      ) : source.failure && !(google && source.failure === 'empty' && !source.snapshot) ? (
        <SourceError issue={source.failure} stale={!!source.fetchedAt} action={mend} />
      ) : null}
      {!source.restored && previousAccount ? (
        <Notice icon="clock" tone="blue" title={t('gcAwaitingReport')} />
      ) : null}
      {!source.restored && source.provider === 'tracking' && !source.receivedAt && !source.failure && (
        // Setup still open: a card of its own with the next step, not a line above the page.
        <Panel className="source-setup">
          <Notice
            icon="clock"
            title={t('scPending')}
            description={t('scPendingHint', { domain: source.label })}
            action={
              install && state.install ? (
                <Button icon="copy" onClick={install}>
                  {t('scSnippet')}
                </Button>
              ) : (
                mend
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
  manage,
  close,
}: {
  state: SourceState
  source: Connection
  sync: SourceRefresh
  show: () => void
  // Opens the window of the connection: another access, switching off and everything else.
  manage: () => void
  close: () => void
}) {
  const { t, locale, site } = usePage()
  const { allowed, seconds, pending, refresh, problem } = sync
  const previousAccount = earlierConnection(source)
  const google = state.feature === 'googleSearch'
  const healthy =
    !source.failure && !source.restored && !previousAccount && !connectInactive(state, source)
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
          {source.provider === 'tracking' && state.connect && (
            <>
              <dt>Connect</dt>
              <dd>{t('gsConnectStore', state.connect)}</dd>
            </>
          )}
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
        {source.provider === 'tracking' && state.connect && <p className="sub">{t('gsConnectLimit')}</p>}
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
            <Button icon="settings" disabled={pending} onClick={manage}>
              {t('vbManage')}
            </Button>
            {state.install && (
              <Button icon="copy" disabled={pending} onClick={show}>
                {t('scShow')}
              </Button>
            )}
            {(source.provider !== 'tracking' || state.install) && <VisitorCheck state={state} />}
          </div>
        )}
        {!source.restored && source.fetchedAt && !previousAccount && (
          <DailySchedule key={source.id} source={source} feature={state.feature} allowed={allowed} />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </div>
    </Dialog>
  )
}
