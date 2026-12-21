import { useState } from 'react'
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
import { Badge, Button, Check, DataTable, Dialog, Field, Loading, Panel, Select } from '@crawlfoundry/ui'
import { errorLabel, read } from './api.ts'
import { displayDate, useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { euro } from './order-money.tsx'

const providers = hc<ProvidersApi>('/').api.v1.operator.providers
const kinds: ProviderKind[] = [
  'dataforseo',
  'openai',
  'gemini',
  'anthropic',
  'perplexity',
  'openrouter',
  'autocomplete',
]
const names = {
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
  gemini: 'gemini-3.8-flash',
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
type Row = { kind: ProviderKind; item: ProviderSetting | undefined }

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

function useProviderSettings() {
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

// One provider set up in place, such as from a fetch that needs it.
export function ProviderSetUp({ kind, close }: { kind: ProviderKind; close: () => void }) {
  const { settings, headers, stored, reload } = useProviderSettings()
  if (!settings.data || (kind === 'dataforseo' && settings.data.directMarket === false)) return null
  return (
    <ProviderDialog
      kind={kind}
      item={settings.data.items.find((item) => item.kind === kind)}
      headers={headers}
      close={close}
      stored={stored}
      reload={reload}
    />
  )
}

export function InstanceProviders() {
  const { t, locale } = useSessionPage()
  const { settings, headers, stored, reload } = useProviderSettings()
  const [open, setOpen] = useState<ProviderKind>()
  if (settings.isLoading) return <Loading label={t('loading')} />
  if (!settings.data) return null
  const current = settings.data
  const rows: Row[] = kinds
    .filter((kind) => kind !== 'dataforseo' || current.directMarket !== false)
    .map((kind) => ({
      kind,
      item: current.items.find((item) => item.kind === kind),
    }))
  const limitOf = (item: ProviderSetting, key: string) =>
    typeof item.settings[key] === 'number' ? item.settings[key] : 0
  return (
    <Panel title={t('prvTitle')}>
      <p>{t('prvIntro')}</p>
      <DataTable<Row>
        caption={t('prvTitle')}
        rows={rows}
        identify={(row) => row.kind}
        empty={t('prvOff')}
        columns={[
          { id: 'provider', title: t('prvProvider'), display: (row) => t(names[row.kind]) },
          {
            id: 'state',
            title: t('prvState'),
            display: ({ kind, item }) =>
              item ? (
                <Badge tone={item.testOutcome && item.testOutcome !== 'ok' ? 'amber' : 'teal'}>
                  {t('prvOn')}
                </Badge>
              ) : current.fallback.includes(kind) ? (
                <Badge tone="blue">{t('prvFile')}</Badge>
              ) : (
                <Badge>{t('prvOff')}</Badge>
              ),
          },
          {
            id: 'key',
            title: t('prvKey'),
            display: ({ kind, item }) =>
              !item
                ? ''
                : item.secretSet
                  ? item.hint
                    ? t('prvKeySet', { hint: item.hint })
                    : t('prvKeySetNoHint')
                  : kind === 'autocomplete'
                    ? t('prvKeyNone')
                    : t('prvKeyMissing'),
          },
          {
            id: 'usage',
            title: t('prvUsage'),
            display: ({ kind, item }) =>
              !item || kind === 'autocomplete' ? (
                ''
              ) : (
                <span className="stack">
                  {kind === 'dataforseo' && (
                    <span>
                      {t('prvDayOf', {
                        used: euro(item.usage.dayCents, locale),
                        limit: euro(limitOf(item, 'dailyLimitCents'), locale),
                      })}
                    </span>
                  )}
                  <span>
                    {t('prvMonthOf', {
                      used: euro(item.usage.monthCents, locale),
                      limit: euro(limitOf(item, 'monthlyLimitCents'), locale),
                    })}
                  </span>
                </span>
              ),
          },
          {
            id: 'test',
            title: t('prvTest'),
            display: ({ item }) =>
              !item
                ? ''
                : item.testedAt && item.testOutcome
                  ? t(`prvOutcome_${item.testOutcome}`) + ' · ' + displayDate(item.testedAt, locale)
                  : t('prvNever'),
          },
          {
            id: 'action',
            title: '',
            display: ({ kind, item }) => (
              <Button icon={item ? 'settings' : 'plus'} onClick={() => setOpen(kind)}>
                {t(item ? 'prvEdit' : 'prvSetUp')}
              </Button>
            ),
          },
        ]}
      />
      {open && (open !== 'dataforseo' || current.directMarket !== false) && (
        <ProviderDialog
          key={open}
          kind={open}
          item={current.items.find((item) => item.kind === open)}
          headers={headers}
          close={() => setOpen(undefined)}
          stored={stored}
          reload={reload}
        />
      )}
    </Panel>
  )
}

function ProviderDialog({
  kind,
  item,
  headers: sessionHeaders,
  close,
  stored,
  reload,
}: {
  kind: ProviderKind
  item: ProviderSetting | undefined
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
  const parsed = payload(kind, item?.version ?? 0, draft)
  const edit = (change: Partial<Draft>) => {
    setDraft({ ...draft, ...change })
    setDirty(true)
    setFeedback(undefined)
  }
  function run(request: () => Promise<ProviderResult>, done: Label, after?: () => void) {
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
        setFeedback(t(done))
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
      title={t(names[kind])}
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
              kind === 'autocomplete' ? 'prvSavedRestart' : 'prvSaved',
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
            <fieldset>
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
          <p role="status">{feedback}</p>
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
                  'prvRemoved',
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
