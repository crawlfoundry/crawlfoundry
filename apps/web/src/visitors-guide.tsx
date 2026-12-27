import { useRef, useState } from 'react'
import { ChoiceRows, GuideQuiet, GuideResult } from '@crawlfoundry/ui'
import { AnalyticsProvider } from '@crawlfoundry/contracts/monitoring'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import { errorLabel } from './api.ts'
import { useChoose } from './connect-visit.ts'
import { RemovalDialog } from './removal-dialog.tsx'
import { usePage } from './context.ts'
import { GoogleGuide, Taken } from './google-guide.tsx'
import type { Label } from './messages.ts'
import { SiteNotice, SiteWait, useLinkedSource, type SiteWindow } from './site-parts.tsx'
import { SourceGuide } from './source-guide.tsx'
import { sourceName } from './source-info.tsx'
import { InstallScript } from './source-install.tsx'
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
  // Counting begins right here, so its code comes next.
  const [begun, begin] = useState(false)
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
  if (counts) return <Own state={state} begun={begun} close={close} />
  return (
    <Choice
      state={state}
      put={(next) => {
        begin(true)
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
  const [picked, pick] = useState<AnalyticsProvider | undefined>(offered[0])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<unknown>()
  // The same click keeps its request, so repeating a lost answer connects nothing twice.
  const request = useRef(crypto.randomUUID())
  const next = () => {
    if (picked === 'ga4') return choose({ service: 'google', provider: 'ga4' })
    if (picked !== 'tracking') return picked && choose({ service: picked })
    setBusy(true)
    setFailed(undefined)
    client
      .sourceConnect({ request: request.current, input: { provider: 'tracking' } })
      .then((result) => {
        if (result.ok) put(result.state)
      })
      .catch(setFailed)
      .finally(() => setBusy(false))
      .catch(() => undefined)
  }
  return (
    <SiteNotice
      name={t('gsVisitorsName')}
      icon="chart"
      title={t('gsWhoCounts')}
      why={t('gsWhoCountsWhy', { domain: site.domain })}
      list={
        <ChoiceRows
          legend={t('gsWhoCounts')}
          options={offered.map((provider) => ({
            value: provider,
            title: sourceName(t, provider),
            note: t(hints[provider]),
          }))}
          value={picked ?? ''}
          change={(value) => pick(AnalyticsProvider.parse(value))}
          disabled={busy}
        />
      }
      left={<GuideQuiet label={t('gdLater')} run={close} />}
      main={{ label: t('next'), primary: true, run: next, busy, disabled: !picked }}
      close={close}
    >
      {failed !== undefined && <GuideResult state="bad">{t(errorLabel(failed))}</GuideResult>}
    </SiteNotice>
  )
}

// The own counting of this installation. It needs nothing but its line in the website.
function Own({
  state,
  begun,
  close,
}: {
  state: SourceState
  begun: boolean
  close: (done: boolean) => void
}) {
  const { t, site, client } = usePage()
  const { source } = state
  const [code, show] = useState(begun)
  const [removing, remove] = useState(false)
  if (!source) return null
  if (code) return <InstallScript initial={state} close={() => (begun ? close(true) : show(false))} />
  if (removing)
    return (
      <RemovalDialog
        title={t('scDrop')}
        label={sourceName(t, source.provider)}
        text={t('scDropHint', { domain: site.domain })}
        hint={t('scRemoveTag')}
        send={async () => {
          await client.removeConnection({ kind: 'website', feature: 'monitoring', id: source.id })
          close(true)
        }}
        close={() => remove(false)}
      />
    )
  const counts = !!source.receivedAt
  const look = { label: t('gsShowCode'), run: () => show(true) }
  return (
    <SiteNotice
      name={sourceName(t, source.provider)}
      icon="activity"
      state={counts ? 'ok' : 'late'}
      title={t(counts ? 'gsOwnCounts' : 'gsOwnWaits')}
      why={t(counts ? 'gsOwnCountsWhy' : 'gsOwnWaitsWhy', { domain: site.domain })}
      left={<GuideQuiet label={t('gsDrop')} run={() => remove(true)} />}
      {...(counts
        ? { back: look, main: { label: t('close'), primary: true, run: () => close(false) } }
        : { main: { ...look, primary: true } })}
      close={() => close(false)}
    />
  )
}
