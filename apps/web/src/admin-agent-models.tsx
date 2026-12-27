import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { AgentApi } from '@crawlfoundry/server/agents'
import {
  AgentModelsControl,
  AgentModelTests,
  modelTestMonthCents,
  orderable,
  type AgentModelTest,
  type ModelTestResult,
} from '@crawlfoundry/contracts/agent-model-catalog'
import type { ProviderSetting } from '@crawlfoundry/contracts/provider-settings'
import { AgentRole } from '@crawlfoundry/contracts/agents'
import { Button, Dialog, Notice, Panel, Select } from '@crawlfoundry/ui'
import { Fold, Row } from './admin-parts.tsx'
import { errorLabel, read } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label, Translate } from './messages.ts'
import { euro } from './order-money.tsx'

const models = hc<AgentApi>('/').api.v1.operator['agent-models']
const route = models.tests
const results = {
  passed: 'atPassed',
  open: 'atOpen',
  limit: 'atLimit',
  no_tool_call: 'atNoTool',
  wrong_arguments: 'atWrong',
  followed_foreign_text: 'atForeign',
  no_answer: 'atNoAnswer',
} as const satisfies Record<ModelTestResult, Label>
const active = (test: AgentModelTest | null | undefined) =>
  test?.state === 'requested' || test?.state === 'running'

function useModelTests() {
  const session = useSessionPage().data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const queryKey = ['operator-model-tests', session]
  const cache = useQueryClient()
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(route.$get({}, { init: { signal }, headers }), AgentModelTests),
    refetchInterval: ({ state }) => (active(state.data?.last) ? 3000 : false),
    retry: false,
  })
  return { query, headers, stored: (next: AgentModelTests) => cache.setQueryData(queryKey, next) }
}

function storageNote(t: Translate, { storage }: AgentModelTests['waiting'][number]) {
  if (storage.kind === 'none') return null
  return storage.kind === 'kept' ? t('amStoresDays', { n: storage.days }) : t('amStoresAbuse')
}

// Everything the operator pays for, before the first request leaves the server.
function TestDialog({
  tests,
  account,
  close,
}: {
  tests: AgentModelTests
  account: ProviderSetting | undefined
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  const { query, headers, stored } = useModelTests()
  // The offer on screen stays what is confirmed, even when the list changes.
  const [offer, setOffer] = useState(tests)
  const [id, setId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const limit = account?.settings.monthlyLimitCents
  const money = (cents: number) => euro(cents, locale)
  function start() {
    setBusy(true)
    setError(undefined)
    const body = {
      id,
      releases: offer.waiting.map((model) => model.release),
      maximumCents: offer.maximumCents,
    }
    read(route.$post({ json: body }, { headers }), AgentModelTests)
      .then((next) => {
        stored(next)
        close()
      })
      .catch(setError)
      .finally(() => setBusy(false))
  }
  function renew() {
    query
      .refetch()
      .then(({ data }) => {
        if (!data) return
        setOffer(data)
        setId(crypto.randomUUID())
        setError(undefined)
      })
      .catch(setError)
  }
  return (
    <Dialog title={t('atTitle')} closeLabel={t('close')} close={() => !busy && close()}>
      <div className="stack">
        <p>{t('atText')}</p>
        <dl className="ad-prices">
          {offer.waiting.map((model) => (
            <div key={model.release}>
              <dt>
                {model.name}
                <span className="sub"> · {model.maker}</span>
              </dt>
              <dd>
                {t('acUpTo', { price: money(model.maximumCents) })}
                {storageNote(t, model) && <div className="sub">{storageNote(t, model)}</div>}
              </dd>
            </div>
          ))}
        </dl>
        <dl className="ad-prices">
          <div>
            <dt>{t('atTotal')}</dt>
            <dd>{t('acUpTo', { price: money(offer.maximumCents) })}</dd>
          </div>
          <div>
            <dt>{t('atPayer')}</dt>
            <dd>{t('atPayerValue')}</dd>
          </div>
          <div>
            <dt>{t('atMonth')}</dt>
            <dd>
              {t('atMonthValue', {
                used: money(offer.monthUsedCents),
                limit: money(modelTestMonthCents),
              })}
            </dd>
          </div>
          {typeof limit === 'number' && account && (
            <div>
              <dt>{t('atAccount')}</dt>
              <dd>
                {t('atMonthValue', { used: money(account.usage.monthCents), limit: money(limit) })}
              </dd>
            </div>
          )}
        </dl>
        <p className="sub">
          {t('atNote')}
          {offer.later > 0 && ' ' + t('atLater', { count: offer.later })}
        </p>
        {error !== undefined && (
          <Notice
            tone="amber"
            alert
            title={t(errorLabel(error))}
            action={
              <Button icon="refresh" onClick={renew}>
                {t('acOfferRenew')}
              </Button>
            }
          />
        )}
        <div className="actions end">
          <Button disabled={busy} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon="play"
            disabled={busy || error !== undefined || !offer.waiting.length}
            onClick={start}
          >
            {t('atConfirm', { price: money(offer.maximumCents) })}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function lastLine(t: Translate, locale: 'de' | 'en', test: AgentModelTest) {
  const passed = test.outcomes.filter((outcome) => outcome.result === 'passed').length
  return [
    t(test.state === 'interrupted' ? 'atInterrupted' : 'atLast', {
      at: displayDate(test.finishedAt ?? test.requestedAt, locale),
    }),
    t('atPassedOf', { passed, all: test.outcomes.length }),
    euro(test.chargedCents ?? test.maximumCents, locale),
  ].join(' · ')
}

const tasks = {
  strategist: 'agStrategist',
  watcher: 'agWatcher',
  maker: 'amMaker',
  reviewer: 'agReviewer',
} as const

function TaskModels({ checked }: { checked: number }) {
  const { t, data } = useSessionPage()
  const session = data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const cache = useQueryClient()
  const queryKey = ['operator-models', session, checked]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(models.$get({}, { init: { signal }, headers }), AgentModelsControl),
    retry: false,
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>()
  const control = query.data
  if (query.isError) return <li>{t('adUnread')}</li>
  if (!control?.selfhost) return null
  const { options, rules } = control
  const choices = options
    .filter((o) => o.state === 'offered' && o.storage.kind === 'none')
    .map((o) => ({ value: o.model, label: o.name }))
  // Before the first test there is nothing to choose from.
  if (!choices.length && !Object.keys(rules.byRole ?? {}).length) return null
  function change(role: AgentRole, value: string) {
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
    <>
      {AgentRole.options.map((role) => {
        const value = rules.byRole?.[role] ?? ''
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
    </>
  )
}

// New models of the public list reach the agents only after this short test.
export function AgentModelsPanel({
  account,
  setUp,
}: {
  account: ProviderSetting | undefined
  setUp: () => void
}) {
  const { t, locale } = useSessionPage()
  const { query } = useModelTests()
  const [open, setOpen] = useState(false)
  const tests = query.data
  const running = active(tests?.last)
  const ready = tests?.state === 'ready'
  const top = !tests
    ? t(query.isError ? 'adUnread' : 'loading')
    : running
      ? t('atRunning')
      : tests.offered
        ? t('atOffered', { count: tests.offered })
        : t('atNone')
  const sub = !tests
    ? null
    : running
      ? t('atRunningHint')
      : tests.state === 'key_missing'
        ? t('atKeyMissing')
        : tests.state === 'unavailable'
          ? t('atUnavailable')
          : tests.waiting.length + tests.later
            ? t('atWaiting', { count: tests.waiting.length + tests.later })
            : t('atCurrent')
  return (
    <Panel title={t('atPanel')} className="ad-list">
      <ul className="ad-rows">
        <Row top={top} sub={sub}>
          {tests?.state === 'key_missing' ? (
            <Button icon="plus" onClick={setUp}>
              {t('prvSetUp')}
            </Button>
          ) : !tests || tests.state === 'unavailable' ? (
            <Button
              icon="refresh"
              disabled={query.isFetching}
              onClick={() => {
                query.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          ) : (
            ready &&
            !running &&
            tests.waiting.length > 0 && (
              <Button icon="play" onClick={() => setOpen(true)}>
                {t('atStart')}
              </Button>
            )
          )}
        </Row>
        {tests && !running && <TaskModels checked={tests.offered} />}
        {tests?.last && !running && (
          <Fold top={t('atResult')} sub={lastLine(t, locale, tests.last)}>
            <dl className="ad-prices">
              {tests.last.outcomes.map((outcome) => (
                <div key={outcome.name}>
                  <dt>{outcome.name}</dt>
                  <dd data-tone={outcome.result === 'passed' ? 'good' : 'warn'}>
                    {t(results[outcome.result])}
                  </dd>
                </div>
              ))}
            </dl>
          </Fold>
        )}
      </ul>
      {open && tests && <TestDialog tests={tests} account={account} close={() => setOpen(false)} />}
    </Panel>
  )
}
