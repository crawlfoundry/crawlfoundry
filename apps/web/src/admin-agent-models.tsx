import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { AgentApi } from '@crawlfoundry/server/agents'
import { AgentModelsControl, orderable } from '@crawlfoundry/contracts/agent-model-catalog'
import type { ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { AgentRole } from '@crawlfoundry/contracts/agents'
import { Button, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Row } from './admin-parts.tsx'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'

const models = hc<AgentApi>('/').api.v1.operator['agent-models']
const tasks = {
  strategist: 'agStrategist',
  watcher: 'agWatcher',
  maker: 'amMaker',
  reviewer: 'agReviewer',
} as const

export function AgentModelsPanel({
  account,
  setUp,
}: {
  account: ProviderSetting | undefined
  setUp: () => void
}) {
  const { t, data } = useSessionPage()
  const session = data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const cache = useQueryClient()
  const queryKey = ['operator-models', session, account?.version]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(models.$get({}, { init: { signal }, headers }), AgentModelsControl),
    enabled: !!account?.secretSet,
    retry: false,
    refetchInterval: (state) => (state.state.data?.checkedAt ? false : 15_000),
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>()
  const control = query.data
  const count = control?.options.filter((o) => o.state === 'offered').length ?? 0
  const ready = !!account?.secretSet
  const loaded = ready && !!control?.checkedAt
  const top = !ready ? t('atKeyMissing') : loaded ? t('atOffered', { count }) : t('amLoading')
  const sub = !ready ? null : loaded ? t('atCurrent') : t(query.isError ? 'adUnread' : 'amLoadingHint')
  const options = control?.options ?? []
  const choices = options
    .filter((o) => o.state === 'offered' && o.storage.kind === 'none')
    .map((o) => ({ value: o.model, label: o.name }))
  function change(role: AgentRole, value: string) {
    if (!control) return
    const { rules } = control
    const byRole = { ...rules.byRole }
    if (value) byRole[role] = value
    else delete byRole[role]
    setSaving(true)
    setError(undefined)
    read(models.$put({ json: { ...rules, byRole } }, { headers }), AgentModelsControl)
      .then((next) => cache.setQueryData(queryKey, next))
      .catch((cause: unknown) => {
        setError(cause)
        return query.refetch().catch(setError)
      })
      .finally(() => setSaving(false))
  }
  return (
    <Panel title={t('atPanel')} className="ad-list">
      <ul className="ad-rows">
        <Row top={top} sub={sub}>
          {!ready ? (
            <Button icon="plus" onClick={setUp}>
              {t('prvSetUp')}
            </Button>
          ) : (
            !loaded && (
              <Button
                icon="refresh"
                disabled={query.isFetching}
                onClick={() => {
                  query.refetch().catch(() => undefined)
                }}
              >
                {t('retry')}
              </Button>
            )
          )}
        </Row>
        {loaded &&
          control?.selfhost &&
          AgentRole.options.map((role) => {
            const value = control.rules.byRole?.[role] ?? ''
            const kept = value && !choices.some((o) => o.value === value)
            const saved = options.find((o) => o.model === value)
            const model = saved?.name ?? value
            const state = saved?.state ?? 'withdrawn'
            // The agents of this task wait until somebody chooses again.
            const stopped =
              kept && !orderable(state) && t(state === 'withdrawn' ? 'amMissing' : 'amPaused', { model })
            return (
              <Row key={role} top={t(tasks[role])} sub={stopped || null}>
                <Select
                  label={t(tasks[role])}
                  disabled={saving || query.isFetching}
                  value={value}
                  options={[
                    { value: '', label: t('amLatest') },
                    ...(kept ? [{ value, label: model }] : []),
                    ...choices,
                  ]}
                  change={(next) => change(role, next)}
                />
              </Row>
            )
          })}
        {error !== undefined && (
          <li>
            <Notice tone="amber" alert title={t(errorLabel(error))} />
          </li>
        )}
      </ul>
    </Panel>
  )
}
