import { useState } from 'react'
import { ChoiceRows, GuideQuiet, GuideResult } from '@crawlfoundry/ui'
import { AnalyticsProvider } from '@crawlfoundry/contracts/monitoring'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { errorLabel } from './api.ts'
import { useChoose } from './connect-visit.ts'
import { RemovalDialog } from './removal-dialog.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { GoogleGuide, Taken } from './google-guide.tsx'
import type { Label } from './messages.ts'
import { SiteNotice, SiteWait, useLinkedSource, type SiteWindow } from './site-parts.tsx'
import { SourceGuide } from './source-guide.tsx'
import { sourceIssue, sourceName } from './source-info.tsx'
import { InstallScript, useSourceClock } from './source-install.tsx'
import { connectInactive, restoredCounter } from './source-measurement.ts'
import { isSourceKind, sourceNames } from './source-link.ts'

const hints = {
  tracking: 'gsOwnHint',
  ga4: 'gsGoogleHint',
  matomo: 'gsMatomoHint',
  plausible: 'gsPlausibleHint',
  cloudflare: 'gsCloudflareHint',
  umami: 'gsUmamiHint',
} as const satisfies Record<AnalyticsProvider, Label>

// Who counts the visitors of a website. What already does opens its own window, otherwise
// somebody chooses first. The address may name a service at once.
export function VisitorsGuide({ visit, close }: SiteWindow) {
  const { t } = usePage()
  const { query, put } = useLinkedSource('monitoring')
  // The live update may show the saved source before the command answers.
  // Only open the script for the source this window actually created.
  const [begun, begin] = useState<string>()
  const { service } = visit
  const wanted = isSourceKind(service) ? service : undefined
  const name = wanted ? sourceNames[wanted] : t('gsVisitorsName')
  const leave = () => close(false)
  const state = query.data
  if (!state) return <SiteWait name={name} icon="chart" query={query} close={leave} />
  const counts = state.source?.provider
  if (wanted) {
    if (counts && counts !== wanted) return <Taken name={name} by={counts} close={leave} />
    if (!state.source && !state.providers.includes(wanted))
      return (
        <SiteNotice
          name={name}
          icon="chart"
          state="late"
          title={t('gsLocked', { name })}
          why={t('gsServicesOff')}
          close={leave}
        />
      )
    return <SourceGuide kind={wanted} state={state} put={put} close={close} />
  }
  if (counts === 'ga4')
    return <GoogleGuide visit={{ ...visit, service: 'google', provider: 'ga4' }} close={close} />
  if (counts && isSourceKind(counts))
    return <SourceGuide kind={counts} state={state} put={put} close={close} />
  if (state.source)
    return (
      <Own
        key={state.source.id}
        state={state}
        begun={begun === state.source.id}
        put={put}
        close={close}
      />
    )
  return (
    <Choice
      state={state}
      put={(next) => {
        begin(next.source?.id)
        put(next)
      }}
      close={leave}
    />
  )
}

function Choice({
  state,
  put,
  close,
}: {
  state: SourceState
  put: (next: SourceState) => void
  close: () => void
}) {
  const { t, site, client } = usePage()
  const choose = useChoose()
  const offered = AnalyticsProvider.options.filter((provider) => state.providers.includes(provider))
  const [other, showOther] = useState(false)
  const connect = other ? undefined : state.connect
  const [picked, pick] = useState<AnalyticsProvider | undefined>(offered[0])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<Label>()
  // Retrying the same choice keeps its request, even after looking at other options.
  const [requests] = useState(() => ({ local: crypto.randomUUID(), connect: crypto.randomUUID() }))
  const mismatch = !!connect && connect.domain !== site.domain
  const switchOptions = () => {
    showOther(!other)
    setFailed(undefined)
  }
  const next = () => {
    if (busy || !state.canManage || mismatch) return
    if (!connect) {
      if (picked === 'ga4') return choose({ service: 'google', provider: 'ga4' })
      if (picked !== 'tracking') return picked && choose({ service: picked })
    }
    setBusy(true)
    setFailed(undefined)
    client
      .sourceConnect({
        request: connect ? requests.connect : requests.local,
        input: { provider: 'tracking', ...(connect && { connect }) },
      })
      .then((result) => {
        if (result.ok) put(result.state)
        else setFailed(sourceIssue[result.issue])
      })
      .catch((error: unknown) => setFailed(errorLabel(error)))
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  const options = connect
    ? [{ value: 'connect', title: t('gsConnectTracking'), note: t('gsConnectStore', connect) }]
    : offered.map((provider) => ({
        value: provider,
        title: sourceName(t, provider),
        note: t(hints[provider]),
      }))
  return (
    <SiteNotice
      name={t('gsVisitorsName')}
      icon="chart"
      title={t('gsWhoCounts')}
      why={t(connect ? 'gsConnectWhy' : 'gsWhoCountsWhy', { domain: site.domain })}
      list={
        <ChoiceRows
          legend={t('gsWhoCounts')}
          options={options}
          value={connect ? 'connect' : (picked ?? '')}
          change={(value) => {
            if (!connect) pick(AnalyticsProvider.parse(value))
          }}
          disabled={busy}
        />
      }
      left={
        state.connect && offered.length ? (
          <GuideQuiet label={t(other ? 'back' : 'gsOtherOptions')} run={switchOptions} disabled={busy} />
        ) : (
          <GuideQuiet label={t('gdLater')} run={close} />
        )
      }
      main={{
        label: t(connect ? 'cnConfirm' : 'next'),
        primary: true,
        run: next,
        busy,
        disabled: !state.canManage || mismatch || (!connect && !picked),
      }}
      close={close}
    >
      {mismatch && <GuideResult state="bad">{t('scWrong')}</GuideResult>}
      {failed && <GuideResult state="bad">{t(failed)}</GuideResult>}
    </SiteNotice>
  )
}

// The same guide serves both the local collector and a paired Connect collector.
function Own({
  state,
  begun,
  put,
  close,
}: {
  state: SourceState
  begun: boolean
  put: (next: SourceState) => void
  close: (done: boolean) => void
}) {
  const { t, site, client } = usePage()
  const { source } = state
  const [code, show] = useState(false)
  const [removing, remove] = useState(false)
  const [failed, fail] = useState(false)
  const [request] = useState(() => crypto.randomUUID())
  const { run, pending, problem } = useCommand(source?.id)
  const retry = !!state.connect && state.canRefresh === true && !state.install
  const { seconds } = useSourceClock(source, retry)
  if (!source) return null
  const remote = source.target === 'connect'
  if ((begun || code) && state.install)
    return (
      <InstallScript
        key={state.install.proof}
        initial={state}
        updated={put}
        close={() => (begun ? close(true) : show(false))}
      />
    )
  if (removing)
    return (
      <RemovalDialog
        title={t('scDrop')}
        label={sourceName(t, source.provider)}
        text={t(remote ? 'gsConnectDrop' : 'scDropHint', { domain: site.domain })}
        hint={t(remote ? 'gsConnectRemoveTag' : 'scRemoveTag')}
        send={async () => {
          if (remote) put(await client.sourceDisconnect({ feature: 'monitoring', id: source.id }))
          else await client.removeConnection({ kind: 'website', feature: 'monitoring', id: source.id })
          close(true)
        }}
        close={() => remove(false)}
      />
    )
  const drop = state.canManage && (
    <GuideQuiet label={t('gsDrop')} run={() => remove(true)} disabled={pending} />
  )
  if (restoredCounter(source) && state.canManage) {
    const available = state.providers.includes('tracking')
    const restore = () => {
      fail(false)
      run(
        () => client.sourceConnect({ request, input: { provider: 'tracking', restore: source.id } }),
        (result) => {
          if (!result.ok) return fail(true)
          put(result.state)
          show(!!result.state.install)
        },
      )
    }
    return (
      <SiteNotice
        name={t('scTracking')}
        icon="activity"
        state="late"
        title={t('scResumeCounter')}
        why={available ? t('scResumeWhy', { domain: site.domain }) : t('scResumeOff')}
        left={drop}
        {...(available && {
          main: { label: t('scResumeAction'), run: restore, busy: pending, primary: true },
        })}
        close={() => close(false)}
      >
        {failed && <GuideResult state="bad">{t('scResumeFailed')}</GuideResult>}
        {problem}
      </SiteNotice>
    )
  }
  if (!state.install) {
    const inactive = connectInactive(state, source)
    const refresh = () =>
      run(
        () => client.sourceRefresh({ feature: 'monitoring', id: source.id, automatic: false }),
        (next) => {
          put(next)
          show(!!next.install)
        },
      )
    return (
      <SiteNotice
        name={t(remote ? 'gsConnectTracking' : 'scTracking')}
        icon="activity"
        state="late"
        title={t(inactive ? 'gsConnectInactive' : retry ? 'gsConnectStartFailed' : 'scFailed')}
        why={t(
          source.restored
            ? restoredCounter(source)
              ? 'scRestoredCounter'
              : 'scRestored'
            : inactive
              ? 'gsConnectInactiveWhy'
              : sourceIssue[source.failure ?? 'setup'],
        )}
        left={drop}
        {...(retry && {
          main: {
            label: seconds ? t('scRefreshWait', { seconds }) : t('retry'),
            run: refresh,
            disabled: !!seconds,
            busy: pending,
            primary: true,
          },
        })}
        close={() => close(begun)}
      >
        {problem}
      </SiteNotice>
    )
  }
  const counts = !!source.receivedAt && !source.failure
  const look = { label: t('gsShowCode'), run: () => show(true) }
  return (
    <SiteNotice
      name={sourceName(t, source.provider)}
      icon="activity"
      state={counts ? 'ok' : 'late'}
      title={t(source.failure ? 'scStale' : counts ? 'gsOwnCounts' : 'gsOwnWaits')}
      why={
        source.failure
          ? t(sourceIssue[source.failure])
          : t(counts ? 'gsOwnCountsWhy' : 'gsOwnWaitsWhy', { domain: site.domain })
      }
      left={drop}
      {...(counts
        ? { back: look, main: { label: t('close'), primary: true, run: () => close(false) } }
        : { main: { ...look, primary: true } })}
      close={() => close(false)}
    />
  )
}
