import './data-sources.css'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import {
  consentWording,
  ProviderResult,
  ProviderSettings,
  ProviderSettingsInput,
  ProviderTest,
  standardEurPer1000Units,
  type ProviderKind,
  type ProviderSetting,
} from '@crawlfoundry/contracts/provider-settings'
import { Button, Check, Dialog, Field, Select } from '@crawlfoundry/ui'
import { MarketNotice } from './admin-market.tsx'
import { errorLabel, read } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label, Locale, Translate } from './messages.ts'

const providers = hc<ProvidersApi>('/').api.v1.operator.providers
export const providerKinds: ProviderKind[] = [
  'dataforseo',
  'seranking',
  'openai',
  'gemini',
  'anthropic',
  'perplexity',
  'openrouter',
  'autocomplete',
  'crux',
  'bing',
]
export const providerNames = {
  dataforseo: 'prvDataforseo',
  seranking: 'prvSeranking',
  autocomplete: 'prvAutocomplete',
  openai: 'prvOpenai',
  gemini: 'prvGemini',
  anthropic: 'prvAnthropic',
  perplexity: 'prvPerplexity',
  openrouter: 'prvOpenrouter',
  crux: 'prvCrux',
  bing: 'prvBing',
} as const satisfies Record<ProviderKind, Label>
const defaultModels: Record<string, string> = {
  openai: 'gpt-6-luna',
  gemini: 'gemini-2.5-flash-lite',
  anthropic: 'claude-sonnet-5-6',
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
    login: text(kind === 'bing' ? s.clientId : s.login),
    rate:
      kind === 'seranking'
        ? text(s.eurPer1000Units, standardEurPer1000Units)
        : text(s.eurPerUsd, '0.92'),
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
    kind === 'crux'
      ? {}
      : kind === 'bing'
        ? { clientId: d.login.trim() }
        : kind === 'dataforseo'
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
          : kind === 'seranking'
            ? {
                eurPer1000Units: d.rate.trim().replace(',', '.'),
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

export function useProviderSettings(session: string) {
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
export function ProviderSetUp(props: { kind: ProviderKind; close: () => void }) {
  const { t, locale, data } = useSessionPage()
  return <ProviderWindow {...props} t={t} locale={locale} session={data.identity.session} />
}
type Window = { kind: ProviderKind; t: Translate; locale: Locale; close: () => void; at?: 'programs' }
// Also for a page without a dashboard, such as the one that connects a program.
export function ProviderWindow({ session, ...props }: Window & { session: string }) {
  const { kind } = props
  const { settings, headers, stored, reload } = useProviderSettings(session)
  if (
    !settings.data ||
    ((kind === 'dataforseo' || kind === 'seranking') && settings.data.directMarket === false)
  )
    return null
  return (
    <ProviderDialog
      {...props}
      item={settings.data.items.find((item) => item.kind === kind)}
      market={kind === 'dataforseo' ? settings.data.market : undefined}
      programs={allowedPrograms(kind, settings.data)}
      headers={headers}
      stored={stored}
      reload={reload}
    />
  )
}

// Whether connected programs may use this account. Undefined: nobody decides that here. An account
// that is not connected yet starts without it.
const allowedPrograms = (kind: ProviderKind, { programs, secondPrograms }: ProviderSettings) =>
  kind === 'dataforseo'
    ? programs
    : kind === 'seranking' && programs !== undefined
      ? (secondPrograms ?? false)
      : undefined

// Shown beside the account it counts for. The sentence is what the agreement keeps.
function ProgramsBox({
  kind,
  shown,
  first,
  locale,
  allowed,
  change,
}: {
  kind: ProviderKind
  shown: boolean
  // Whoever came for this box starts at it.
  first: boolean
  locale: Locale
  allowed: boolean
  change: (allowed: boolean) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (first) box.current?.querySelector('input')?.focus()
  }, [first])
  if (!shown) return null
  const { allow, confirm } = consentWording(locale, kind === 'seranking' ? kind : undefined)
  return (
    <div ref={box} className="prv-programs">
      <Check label={allow} note={confirm} checked={allowed} change={change} />
    </div>
  )
}

// What a window asks for depends on its provider.
function traits(kind: ProviderKind) {
  // A key and nothing else: no models, prices or limits.
  const free = kind === 'crux' || kind === 'bing'
  const second = kind === 'seranking'
  const secrets: Partial<Record<ProviderKind, Label>> = {
    dataforseo: 'prvPassword',
    autocomplete: 'prvToken',
    bing: 'prvClientSecret',
  }
  return {
    ...{ free, second, secret: secrets[kind] ?? ('prvApiKey' as const) },
    ai: kind !== 'dataforseo' && kind !== 'autocomplete' && !free && !second,
    // Bing has no free test, and saving the second supplier already tests it.
    testable: kind !== 'bing' && !second,
  }
}

// Folded with sensible values, so that connecting only needs the key.
function PriceAndLimits({
  t,
  locale,
  draft,
  edit,
}: Pick<Window, 't' | 'locale'> & { draft: Draft; edit: (change: Partial<Draft>) => void }) {
  const shown = (value: string) => (locale === 'de' ? value.trim().replace('.', ',') : value.trim())
  return (
    <details className="prv-more">
      <summary>
        <span>{t('prvPriceLimit')}</span>
        <span className="sub">
          {t('prvPriceLimitNow', { price: shown(draft.rate), limit: shown(draft.month) })}
        </span>
      </summary>
      <div className="settings-fields">
        <Field
          label={t('prvUnitPrice')}
          type="text"
          autoComplete="off"
          maxLength={12}
          value={shown(draft.rate)}
          change={(rate) => edit({ rate })}
        />
        <Field
          label={t('prvDayLimit')}
          type="text"
          autoComplete="off"
          maxLength={10}
          value={shown(draft.day)}
          change={(day) => edit({ day })}
        />
        <Field
          label={t('prvMonthLimit')}
          type="text"
          autoComplete="off"
          maxLength={10}
          value={shown(draft.month)}
          change={(month) => edit({ month })}
        />
        <p className="hint">{t('prvLimitHint')}</p>
      </div>
    </details>
  )
}

function ProviderDialog({
  kind,
  t,
  locale,
  at,
  item,
  market,
  programs,
  headers: sessionHeaders,
  close,
  stored,
  reload,
}: Window & {
  item: ProviderSetting | undefined
  market: ProviderSettings['market']
  programs: boolean | undefined
  headers: Record<string, string>
  stored: (settings: ProviderSettings) => void
  reload: () => Promise<void>
}) {
  const headers = { ...sessionHeaders, 'X-Crawl-Provider': kind }
  const [draft, setDraft] = useState<Draft>(() => initial(kind, item))
  const [dirty, setDirty] = useState(!item)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [allowed, setAllowed] = useState(programs === true)
  const [feedback, setFeedback] = useState<string>()
  // The answer appears below the buttons, on a long form outside the visible part.
  const outcome = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (feedback) outcome.current?.scrollIntoView({ block: 'nearest' })
  }, [feedback])
  const parsed = payload(kind, item?.version ?? 0, draft)
  const answered = allowed !== (programs === true)
  const changed = dirty || answered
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
  const post = (json: ProviderSettingsInput) =>
    read(providers.$post({ json }, { headers }), ProviderResult)
  const allow = (version: number) =>
    read(
      providers.programs.$post(
        {
          json: {
            ...(second && { supplier: 'seranking' as const }),
            ...{ version, allowed, language: locale, confirmed: true },
          },
        },
        { headers },
      ),
      ProviderResult,
    )
  // Saving this account asks for its state once, which is free. The answer is on the stored entry.
  async function tried(settings: ProviderSettings): Promise<ProviderResult> {
    stored(settings)
    const { version } = settings.items.find((entry) => entry.kind === kind)!
    const checked = await read(
      providers.test.$post({ json: { kind, version } }, { headers }),
      ProviderTest,
    ).catch(() => undefined)
    return { ok: true, settings: checked?.settings ?? settings }
  }
  // A withdrawal goes first and waits for nothing. A consent names the account it is for, so a
  // new or changed one is stored before it.
  async function save(): Promise<ProviderResult> {
    if (answered && !allowed && item) {
      const ended = await allow(item.version)
      if (!ended.ok || !dirty) return ended
      stored(ended.settings)
    }
    if (dirty) {
      if (!parsed.success) return { ok: false, issue: 'invalid' }
      const posted = await post(parsed.data)
      const saved = second && posted.ok ? await tried(posted.settings) : posted
      if (!saved.ok || !allowed || allowedPrograms(kind, saved.settings) !== false) return saved
      stored(saved.settings)
      setDirty(false)
      return allow(saved.settings.items.find((entry) => entry.kind === kind)!.version)
    }
    return allow(item!.version)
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
  const { secret: secretLabel, free, second, ai, testable } = traits(kind)
  const needsSecret = kind !== 'autocomplete' || draft.mode === 'gateway'
  const programsBox = (
    <ProgramsBox
      kind={kind}
      shown={programs !== undefined}
      first={at === 'programs'}
      locale={locale}
      allowed={allowed}
      change={(next) => {
        setAllowed(next)
        setFeedback(undefined)
      }}
    />
  )
  return (
    <Dialog
      title={t(second && !item ? 'prvSerankingNew' : providerNames[kind])}
      closeLabel={t('close')}
      settled={!changed}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (dirty ? parsed.success : answered)
            run(save, ({ items, market: service = 'ready' }) =>
              second && dirty
                ? `prvOutcome_${items.find((entry) => entry.kind === kind)?.testOutcome ?? 'unavailable'}`
                : kind === 'autocomplete'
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
          {free && <p className="hint">{t(kind === 'bing' ? 'prvBingHint' : 'prvCruxHint')}</p>}
          {(kind === 'dataforseo' || kind === 'bing') && (
            <Field
              label={t(kind === 'bing' ? 'prvClientId' : 'prvLogin')}
              type="text"
              name="provider-login"
              autoComplete="off"
              maxLength={320}
              value={draft.login}
              change={(login) => {
                edit({ login })
                // Another account is another contract.
                setAllowed(programs === true && login.trim() === initial(kind, item).login)
              }}
            />
          )}
          {needsSecret && (
            <Field
              label={t(secretLabel)}
              type="password"
              name="provider-secret"
              autoComplete="new-password"
              optional={!!item?.secretSet}
              maxLength={4096}
              {...(item?.secretSet ? { placeholder: t('prvKeepSecret') } : {})}
              value={draft.secret}
              change={(secret) => {
                edit({ secret })
                // A key says nothing about its account, so another one may be another contract.
                if (second && programs) setAllowed(!secret)
              }}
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
          {second && (
            <>
              <PriceAndLimits t={t} locale={locale} draft={draft} edit={edit} />
              {programsBox}
              <p className="hint">{t('prvSerankingHint')}</p>
            </>
          )}
          {kind !== 'autocomplete' && !free && !second && (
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
              {programsBox}
              <p className="hint">{t('prvSelfPaid')}</p>
            </>
          )}
          <div className="actions">
            <Button
              type="submit"
              variant={changed ? 'primary' : 'plain'}
              disabled={dirty ? !parsed.success : !answered}
            >
              {t('save')}
            </Button>
            {testable && (
              <Button icon="check" disabled={busy || !item || dirty} onClick={test}>
                {t('prvTestRun')}
              </Button>
            )}
            {(!second || item) && (
              <Button icon="trash" disabled={busy || !item} onClick={() => setConfirm(true)}>
                {t('prvRemove')}
              </Button>
            )}
          </div>
          {item && testable && <p className="hint">{t('prvTestFree')}</p>}
          <div ref={outcome} className="stack compact">
            <p role="status">{feedback}</p>
            <MarketNotice
              t={t}
              market={market}
              busy={busy}
              refresh={() => {
                reload().catch(() => undefined)
              }}
            />
          </div>
        </fieldset>
      </form>
      <Removal
        t={t}
        open={confirm && !!item}
        busy={busy}
        cancel={() => setConfirm(false)}
        remove={() => {
          setConfirm(false)
          run(
            () =>
              read(
                providers.remove.$post(
                  { json: { kind, version: item!.version, confirmed: true } },
                  { headers },
                ),
                ProviderResult,
              ),
            () => 'prvRemoved',
            close,
          )
        }}
      />
    </Dialog>
  )
}

function Removal({
  t,
  open,
  busy,
  cancel,
  remove,
}: {
  t: Translate
  open: boolean
  busy: boolean
  cancel: () => void
  remove: () => void
}) {
  if (!open) return null
  return (
    <div className="stack">
      <p>{t('prvRemoveConfirm')}</p>
      <div className="actions end">
        <Button disabled={busy} onClick={cancel}>
          {t('cancel')}
        </Button>
        <Button icon="trash" disabled={busy} onClick={remove}>
          {t('prvRemove')}
        </Button>
      </div>
    </div>
  )
}
