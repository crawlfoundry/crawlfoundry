import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import { SuggestionSetting } from '@crawlfoundry/contracts/provider-settings'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import { Button, Panel, State, Switch } from '@crawlfoundry/ui'
import { Refresh, StateText, Two } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import { errorLabel, read } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import { ProviderSetUp } from './instance-providers.tsx'
import type { Label } from './messages.ts'
import { GuideLink, HelpButton, ServerCommand, type ServerHelp } from './server-command.tsx'
import { renderingView, serviceViews } from './service-state.ts'

const { suggestions } = hc<ProvidersApi>('/').api.v1.operator.providers

function useSuggestions() {
  const { data } = useSessionPage()
  const headers = { 'X-Crawl-Session': data.identity.session }
  const queryKey = ['operator-suggestions', data.identity.session]
  const queries = useQueryClient()
  const setting = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      read(suggestions.$get({}, { init: { signal }, headers }), SuggestionSetting),
    retry: false,
  })
  return {
    setting,
    save: async (enabled: boolean) =>
      queries.setQueryData(
        queryKey,
        await read(suggestions.$post({ json: { enabled } }, { headers }), SuggestionSetting),
      ),
  }
}
function Suggestions({
  suggestions: { setting, save },
}: {
  suggestions: ReturnType<typeof useSuggestions>
}) {
  const { t } = useSessionPage()
  // What is being saved. The switch shows it at once and keeps the focus.
  const [wish, want] = useState<boolean>()
  const [error, fail] = useState<Label>()
  const [choosing, choose] = useState(false)
  const { data, isError } = setting
  const on = wish ?? !!data?.enabled
  async function change() {
    if (wish !== undefined) return
    want(!on)
    fail(undefined)
    try {
      await save(!on)
    } catch (e) {
      fail(errorLabel(e))
    } finally {
      want(undefined)
    }
  }
  const text: Label =
    error ??
    (isError
      ? 'syUnreadText'
      : data?.configured === false
        ? 'sySuggestNone'
        : data?.stopped
          ? 'sySuggestStopped'
          : 'sySuggestText')
  return (
    <li>
      <Two top={t('sySuggest')} sub={<span role={error && 'alert'}>{t(text)}</span>} />
      <span className="ad-end">
        {isError ? (
          <StateText check={{ state: 'adUnread', tone: 'amber' }} />
        ) : data?.configured === false ? (
          <>
            <StateText check={{ state: 'prvOff', tone: 'neutral' }} />
            <Button aria-label={`${t('prvSetUp')}: ${t('sySuggest')}`} onClick={() => choose(true)}>
              {t('prvSetUp')}
            </Button>
          </>
        ) : (
          data && (
            <>
              <span role="status">
                <StateText
                  check={
                    wish !== undefined
                      ? { state: 'ssSaving', tone: 'neutral' }
                      : data.stopped
                        ? { state: 'syDown', tone: 'amber' }
                        : on
                          ? { state: 'syOn', tone: 'teal' }
                          : { state: 'syOff', tone: 'neutral' }
                  }
                />
              </span>
              <Switch
                label={t('sySuggest')}
                on={on}
                change={() => {
                  change().catch(() => undefined)
                }}
              />
            </>
          )
        )}
      </span>
      {choosing && (
        <ProviderSetUp
          kind="autocomplete"
          close={() => {
            choose(false)
            setting.refetch().catch(() => undefined)
          }}
        />
      )}
    </li>
  )
}

export function ServicesPanel({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const [help, open] = useState<ServerHelp>()
  const suggested = useSuggestions()
  const { status } = admin
  const views = status && serviceViews(status)
  const signal = status?.diagnostics?.heartbeatAt
  const rows = views && [
    {
      name: t('syJobs'),
      view: views.jobs,
      hint: signal ? t('sySignal', { at: displayDate(signal, locale) }) : undefined,
    },
    { name: t('syCrawls'), view: views.crawls },
    {
      name: t('syRender'),
      view: renderingView(admin.providers, !!status?.worker),
    },
    { name: t('syPreview'), view: views.preview },
  ]
  return (
    <Panel
      title={t('adServices')}
      tools={<Refresh admin={admin} also={() => suggested.setting.refetch()} />}
    >
      {!rows && <State kind="error" title={t('opUnconfirmed')} description={t('syUnreadText')} />}
      <ul className="ad-rows sy-rows">
        {rows?.map(({ name, view, hint }) => (
          <li key={name}>
            <Two top={name} sub={t(view.text)} />
            <span className="ad-end">
              <span title={hint}>
                <StateText check={view} />
              </span>
              {view.help ? (
                <HelpButton about={name} open={() => open(view.help)} />
              ) : (
                view.state === 'prvOff' && <GuideLink page="preview" />
              )}
            </span>
          </li>
        ))}
        <Suggestions suggestions={suggested} />
      </ul>
      {help && <ServerCommand help={help} close={() => open(undefined)} />}
    </Panel>
  )
}
