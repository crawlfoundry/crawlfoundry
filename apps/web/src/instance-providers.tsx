import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import {
  ProviderResult,
  ProviderSettings,
  ProviderSettingsInput,
  ProviderTest,
  type ProviderKind,
  type ProviderSetting,
} from '@crawlfoundry/contracts/provider-settings'
import { Button, Check, Dialog, Field, Select } from '@crawlfoundry/ui'
import { MarketNotice } from './admin-market.tsx'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

const providers = hc<ProvidersApi>('/').api.v1.operator.providers
export const providerKinds: ProviderKind[] = [
  'dataforseo',
  'openai',
  'gemini',
  'anthropic',
  'perplexity',
  'openrouter',
  'autocomplete',
]
export const providerNames = {
  dataforseo: 'prvDataforseo',
  autocomplete: 'prvAutocomplete',
  openai: 'prvOpenai',
  gemini: 'prvGemini',
  anthropic: 'prvAnthropic',
  perplexity: 'prvPerplexity',
  openrouter: 'prvOpenrouter',
} as const satisfies Record<ProviderKind, Label>
const defaultModels: Record<string, string> = {
  openai: 'gpt-6-luna',
  gemini: 'gemini-2.5-flash-lite',
  anthropic: 'claude-sonnet-5-5',
  perplexity: 'perplexity/sonar',
  // The fanout standard pair: discovery asks exactly openai/gpt-6-luna and google/gemini-3.8-flash.
  openrouter: 'openai/gpt-6-luna',
}
const issues = {
  conflict: 'prvConflict',
  secret_required: 'prvSecretRequired',
  not_configured: 'prvNotConfigured',
  invalid: 'prvInvalid',
} as const

type Draft = {
  secret: string
  login: string
  rate: string
  keywords: boolean
  domains: boolean
  domainRows: string
  links: boolean
  linkRows: string
  aiSearch: boolean
  day: string
  month: string
  mode: 'direct' | 'gateway'
  address: string
  models: string
}

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)
const cents = (value: string) => {
  const amount = value.trim().replace(',', '.')
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return -1
  const [whole = '0', fraction = ''] = amount.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}
const amount = (value: unknown, fallback: number) =>
  ((typeof value === 'number' ? value : fallback) / 100).toFixed(2)

function initial(kind: ProviderKind, item?: ProviderSetting): Draft {
  const s = item?.settings ?? {}
  const domainRows = typeof s.domainRows === 'number' ? s.domainRows : null
  const linkRows = typeof s.linkRows === 'number' ? s.linkRows : null
  return {
    secret: '',
    login: text(s.login),
    rate: text(s.eurPerUsd, '0.92'),
    keywords: s.keywords !== false,
    domains: domainRows !== null,
    domainRows: String(domainRows ?? 1000),
    links: linkRows !== null,
    linkRows: String(linkRows ?? 100),
    aiSearch: s.aiSearch === true,
    day: amount(s.dailyLimitCents, 500),
    month: amount(s.monthlyLimitCents, kind === 'dataforseo' ? 5000 : 2000),
    mode: s.mode === 'gateway' ? 'gateway' : 'direct',
    address: text(s.address),
    models: Array.isArray(s.models) ? s.models.join(', ') : (defaultModels[kind] ?? ''),
  }
}

function payload(kind: ProviderKind, version: number, d: Draft) {
  const secret = d.secret ? { secret: d.secret } : {}
  const settings =
    kind === 'dataforseo'
      ? {
          login: d.login.trim(),
          eurPerUsd: d.rate.trim().replace(',', '.'),
          keywords: d.keywords,
          domainRows: d.domains ? Number(d.domainRows) : null,
          linkRows: d.links ? Number(d.linkRows) : null,
          aiSearch: d.aiSearch,
          dailyLimitCents: cents(d.day),
          monthlyLimitCents: cents(d.month),
        }
      : kind === 'autocomplete'
        ? d.mode === 'direct'
          ? { mode: 'direct' }
          : { mode: 'gateway', address: d.address.trim() }
        : {
            models: d.models
              .split(',')
              .map((model) => model.trim())
              .filter(Boolean),
            eurPerUsd: d.rate.trim().replace(',', '.'),
            monthlyLimitCents: cents(d.month),
          }
  return ProviderSettingsInput.safeParse({ kind, version, settings, ...secret })
}

export function useProviderSettings() {
  const { data } = useSessionPage()
  const session = data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const queryKey = ['operator-providers', session]
  const queries = useQueryClient()
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(providers.$get({}, { init: { signal }, headers }), ProviderSettings),
    retry: false,
  })
  return {
    settings,
    headers,
    stored: (next: ProviderSettings) => queries.setQueryData(queryKey, next),
    reload: () => settings.refetch().then(() => undefined),
  }
}

// An own account in place of the balance. It counts only once the supplier accepted it.
export async function ownAccount(
  session: string,
  kind: 'dataforseo' | 'openrouter',
  login: string,
  secret: string,
) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Provider': kind }
  const known = await read(providers.$get({}, { headers }), ProviderSettings)
  const item = known.items.find((entry) => entry.kind === kind)
  const draft = initial(kind, item)
  const input = payload(kind, item?.version ?? 0, {
    ...draft,
    login,
    secret,
    ...(!item && { domains: true, links: true }),
  })
  if (!input.success) return false
  const saved = await read(providers.$post({ json: input.data }, { headers }), ProviderResult)
  const version = saved.ok && saved.settings.items.find((entry) => entry.kind === kind)?.version
  if (!version) return false
  const { outcome } = await read(
    providers.test.$post({ json: { kind, version } }, { headers }),
    ProviderTest,
  )
  return outcome === 'ok'
}

// One provider set up in place, such as from a fetch that needs it.
export function ProviderSetUp({ kind, close }: { kind: ProviderKind; close: () => void }) {
  const { settings, headers, stored, reload } = useProviderSettings()
  if (!settings.data || (kind === 'dataforseo' && settings.data.directMarket === false)) return null
  return (
    <ProviderDialog
      kind={kind}
      item={settings.data.items.find((item) => item.kind === kind)}
      market={kind === 'dataforseo' ? settings.data.market : undefined}
      headers={headers}
      close={close}
      stored={stored}
      reload={reload}
    />
  )
}

function ProviderDialog({
  kind,
  item,
  market,
  headers: sessionHeaders,
  close,
  stored,
  reload,
}: {
  kind: ProviderKind
  item: ProviderSetting | undefined
  market: ProviderSettings['market']
  headers: Record<string, string>
  close: () => void
  stored: (settings: ProviderSettings) => void
  reload: () => Promise<void>
}) {
  const { t } = useSessionPage()
  const headers = { ...sessionHeaders, 'X-Crawl-Provider': kind }
  const [draft, setDraft] = useState<Draft>(() => initial(kind, item))
  const [dirty, setDirty] = useState(!item)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  // The answer appears below the buttons, on a long form outside the visible part.
  const outcome = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (feedback) outcome.current?.scrollIntoView({ block: 'nearest' })
  }, [feedback])
  const parsed = payload(kind, item?.version ?? 0, draft)
  const edit = (change: Partial<Draft>) => {
    setDraft({ ...draft, ...change })
    setDirty(true)
    setFeedback(undefined)
  }
  function run(
    request: () => Promise<ProviderResult>,
    done: (settings: ProviderSettings) => Label,
    after?: () => void,
  ) {
    setBusy(true)
    setFeedback(undefined)
    request()
      .then((result) => {
        if (!result.ok) {
          setFeedback(t(issues[result.issue]))
          if (result.issue === 'conflict') reload().catch(() => undefined)
          return
        }
        stored(result.settings)
        setDirty(false)
        setDraft((value) => ({ ...value, secret: '' }))
        setFeedback(t(done(result.settings)))
        after?.()
      })
      .catch((error: unknown) => setFeedback(t(errorLabel(error))))
      .finally(() => setBusy(false))
  }
  function test() {
    if (!item) return
    setBusy(true)
    setFeedback(undefined)
    read(providers.test.$post({ json: { kind, version: item.version } }, { headers }), ProviderTest)
      .then((result) => {
        stored(result.settings)
        setFeedback(t(`prvOutcome_${result.outcome}`))
      })
      .catch((error: unknown) => setFeedback(t(errorLabel(error))))
      .finally(() => setBusy(false))
  }
  const secretLabel =
    kind === 'dataforseo' ? t('prvPassword') : kind === 'autocomplete' ? t('prvToken') : t('prvApiKey')
  const needsSecret = kind !== 'autocomplete' || draft.mode === 'gateway'
  const ai = kind !== 'dataforseo' && kind !== 'autocomplete'
  return (
    <Dialog
      title={t(providerNames[kind])}
      closeLabel={t('close')}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (parsed.success)
            run(
              () => read(providers.$post({ json: parsed.data }, { headers }), ProviderResult),
              ({ market: service = 'ready' }) =>
                kind === 'autocomplete'
                  ? 'prvSavedRestart'
                  : kind === 'dataforseo' && service !== 'ready'
                    ? 'adMarketSaved'
                    : 'prvSaved',
            )
        }}
      >
        <fieldset className="settings-fields" disabled={busy}>
          {kind === 'autocomplete' && (
            <Select
              label={t('prvMode')}
              value={draft.mode}
              options={[
                { value: 'direct', label: t('prvDirect') },
                { value: 'gateway', label: t('prvGateway') },
              ]}
              change={(mode) => edit({ mode })}
            />
          )}
          {kind === 'autocomplete' && draft.mode === 'gateway' && (
            <Field
              label={t('prvAddress')}
              type="text"
              name="provider-address"
              autoComplete="off"
              maxLength={512}
              value={draft.address}
              change={(address) => edit({ address })}
            />
          )}
          {kind === 'dataforseo' && (
            <Field
              label={t('prvLogin')}
              type="text"
              name="provider-login"
              autoComplete="off"
              maxLength={320}
              value={draft.login}
              change={(login) => edit({ login })}
            />
          )}
          {needsSecret && (
            <Field
              label={secretLabel}
              type="password"
              name="provider-secret"
              autoComplete="new-password"
              optional={!!item?.secretSet}
              maxLength={4096}
              {...(item?.secretSet ? { placeholder: t('prvKeepSecret') } : {})}
              value={draft.secret}
              change={(secret) => edit({ secret })}
            />
          )}
          {kind === 'dataforseo' && (
            <fieldset className="stack compact">
              <legend>{t('prvModules')}</legend>
              <Check
                label={t('prvKeywords')}
                checked={draft.keywords}
                change={(keywords) => edit({ keywords })}
              />
              <Check
                label={t('prvDomains')}
                checked={draft.domains}
                change={(domains) => edit({ domains })}
              />
              {draft.domains && (
                <Field
                  label={t('prvRows')}
                  type="text"
                  autoComplete="off"
                  maxLength={4}
                  value={draft.domainRows}
                  change={(value) => edit({ domainRows: value.replace(/\D/g, '') })}
                />
              )}
              <Check label={t('prvLinks')} checked={draft.links} change={(links) => edit({ links })} />
              {draft.links && (
                <Field
                  label={t('prvRows')}
                  type="text"
                  autoComplete="off"
                  maxLength={4}
                  value={draft.linkRows}
                  change={(value) => edit({ linkRows: value.replace(/\D/g, '') })}
                />
              )}
              <Check
                label={t('prvAiSearch')}
                checked={draft.aiSearch}
                change={(aiSearch) => edit({ aiSearch })}
              />
            </fieldset>
          )}
          {ai && (
            <Field
              label={t('prvModels')}
              type="text"
              autoComplete="off"
              maxLength={900}
              value={draft.models}
              change={(models) => edit({ models })}
            />
          )}
          {ai && <p className="hint">{t('prvModelsHint')}</p>}
          {kind !== 'autocomplete' && (
            <>
              <Field
                label={t('prvRate')}
                type="text"
                autoComplete="off"
                maxLength={12}
                value={draft.rate}
                change={(rate) => edit({ rate })}
              />
              <p className="hint">{t('prvRateHint')}</p>
              {kind === 'dataforseo' && (
                <Field
                  label={t('prvDayLimit')}
                  type="text"
                  autoComplete="off"
                  maxLength={10}
                  value={draft.day}
                  change={(day) => edit({ day })}
                />
              )}
              <Field
                label={t('prvMonthLimit')}
                type="text"
                autoComplete="off"
                maxLength={10}
                value={draft.month}
                change={(month) => edit({ month })}
              />
              <p className="hint">{t('prvLimitHint')}</p>
              <p className="hint">{t('prvSelfPaid')}</p>
            </>
          )}
          <div className="actions">
            <Button
              type="submit"
              variant={dirty ? 'primary' : 'plain'}
              disabled={!dirty || !parsed.success}
            >
              {t('save')}
            </Button>
            <Button icon="check" disabled={busy || !item || dirty} onClick={test}>
              {t('prvTestRun')}
            </Button>
            <Button icon="trash" disabled={busy || !item} onClick={() => setConfirm(true)}>
              {t('prvRemove')}
            </Button>
          </div>
          {item && <p className="hint">{t('prvTestFree')}</p>}
          <div ref={outcome} className="stack compact">
            <p role="status">{feedback}</p>
            <MarketNotice
              market={market}
              busy={busy}
              refresh={() => {
                reload().catch(() => undefined)
              }}
            />
          </div>
        </fieldset>
      </form>
      {confirm && item && (
        <div className="stack">
          <p>{t('prvRemoveConfirm')}</p>
          <div className="actions end">
            <Button disabled={busy} onClick={() => setConfirm(false)}>
              {t('cancel')}
            </Button>
            <Button
              icon="trash"
              disabled={busy}
              onClick={() => {
                setConfirm(false)
                run(
                  () =>
                    read(
                      providers.remove.$post(
                        { json: { kind, version: item.version, confirmed: true } },
                        { headers },
                      ),
                      ProviderResult,
                    ),
                  () => 'prvRemoved',
                  close,
                )
              }}
            >
              {t('prvRemove')}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
