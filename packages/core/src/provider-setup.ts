import {
  AiProviderKind,
  AiSettings,
  GithubSetup,
  GithubHookSetting,
  ProviderSetup,
  ProviderKind,
  SignInPreview,
  SignInProvider,
  accountProblem,
  type ProviderSetupReason,
} from '@crawlfoundry/contracts/provider-settings'
import type { SetupStep } from '@crawlfoundry/contracts/setup'
import { Fault } from './fault.ts'
import { sealHook } from './github-hook.ts'
import type { ProviderHub } from './provider-settings.ts'
import { signInRequest, signInSetups } from './sign-in.ts'
import { providerSettings as store, type Principal, type Database } from '@crawlfoundry/database'
import { storedModelList } from './providers/provider-model-lists.ts'

type Data = Awaited<ReturnType<typeof store.setupData>>
type Kind = Exclude<ProviderKind, 'google' | 'bing'>
const keys: Record<Kind, string | null> = {
  dataforseo: 'https://app.dataforseo.com/api-access',
  seranking: 'https://online.seranking.com/admin.api.dashboard.html',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  anthropic: 'https://platform.claude.com/settings/keys',
  perplexity: 'https://console.perplexity.ai',
  openrouter: 'https://openrouter.ai/settings/keys',
  crux: 'https://console.cloud.google.com/apis/library/chromeuxreport.googleapis.com',
  autocomplete: null,
}
function step(
  id: string,
  done: boolean,
  checkedAt: number | null,
  reason: ProviderSetupReason | null,
  url?: string | null,
): SetupStep {
  return {
    id,
    state: reason ? 'failed' : done ? 'done' : 'open',
    checkedAt,
    reason,
    copy: url ? [{ id: 'url', value: url }] : [],
  }
}
function models(kind: AiProviderKind, { items, checks }: Data) {
  const current = items.find((item) => item.kind === kind)
  const routed = kind === 'perplexity' ? items.find((item) => item.kind === 'openrouter') : undefined
  const url = kind === 'openrouter' ? 'https://openrouter.ai/models' : null
  const settings = AiSettings.safeParse(current?.settings)
  if (!settings.success) return step('models', false, null, null, url)
  const list = storedModelList(kind, {
    current,
    list: checks[kind]?.list ?? null,
    routed,
    routes: routed ? (checks.openrouter?.list ?? null) : undefined,
  })
  const chosen = settings.data.models
  const usable = list.models.some(
    (m) => chosen.includes(m.model) && m.state !== 'gone' && m.maximumEur !== null,
  )
  return step('models', usable, list.fetchedAt, null, url)
}
function providerSetup(kind: Kind, data: Data): ProviderSetup {
  const item = data.items.find((row) => row.kind === kind)
  const checkedAt = item?.testedAt ?? null
  const result = data.checks[kind]?.result
  const outcome = item?.testOutcome
  const reason = item ? accountProblem(item) : null
  const account = reason === 'balance' || reason === 'blocked' || reason === 'wrong_organization'
  const direct = kind === 'autocomplete' && item?.settings.mode === 'direct'
  const paid = kind !== 'crux' && kind !== 'autocomplete'
  const supplier = kind === 'dataforseo' || kind === 'seranking'
  const steps: SetupStep[] = []
  if (paid) {
    const balance = step(
      'account',
      result === 'funded',
      checkedAt,
      account ? reason : null,
      kind === 'openrouter' ? 'https://openrouter.ai/settings/credits' : null,
    )
    // Only the suppliers of SEO data tell the balance for free. Elsewhere nothing is left to do.
    if (!supplier && outcome === 'ok') balance.state = 'skipped'
    steps.push(balance)
  }
  steps.push(
    step(
      'key',
      Boolean(item?.secretSet || direct) && (outcome === 'ok' || reason === 'balance'),
      checkedAt,
      paid && account ? null : reason,
      keys[kind],
    ),
  )
  if (paid) {
    const limits =
      Number(item?.settings.monthlyLimitCents) > 0 &&
      (!supplier || Number(item?.settings.dailyLimitCents) > 0)
    steps.push(step('limits', limits, null, null))
  }
  const ai = AiProviderKind.safeParse(kind)
  if (ai.success) steps.push(models(ai.data, data))
  return ProviderSetup.parse({ provider: kind, steps })
}

function githubSetup(
  state: 'ready' | 'off' | 'setup' | 'file',
  { installed, version }: Awaited<ReturnType<typeof store.githubInstallation>>,
) {
  const ready = state === 'ready' || state === 'file'
  const app = step('app', ready, null, state === 'off' ? 'unavailable' : null)
  app.copy.push({ id: 'source', value: ready ? (state === 'file' ? 'file' : 'stored') : 'none' })
  return GithubSetup.parse({
    provider: 'github',
    hookVersion: version,
    steps: [
      app,
      step('key', ready, null, null),
      step(
        'installation',
        // The file names the installation of every project.
        ready && (state === 'file' || installed !== null),
        ready ? (installed?.at ?? null) : null,
        null,
        'https://github.com/settings/installations',
      ),
      version
        ? step('webhook', true, null, null)
        : { ...step('webhook', false, null, null), state: 'skipped' },
    ],
  })
}

function summary({ provider, steps }: ProviderSetup) {
  const open = steps.filter((s) => s.state === 'open' || s.state === 'failed')
  return {
    provider,
    done: steps.filter((s) => s.state === 'done').length,
    open: open.length,
    next: open[0]?.id ?? null,
    checkedAt: Math.max(...steps.map((s) => s.checkedAt ?? 0)) || null,
    reason: open.find((s) => s.reason)?.reason ?? null,
  }
}

export function operator(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}

export function setupService(
  db: Database,
  connectionKey: Buffer,
  hub: ProviderHub,
  direct: boolean,
  permit: (raw: unknown) => void,
) {
  async function inspect(actor: Principal, kind: SignInProvider, clientId?: string | null) {
    const who = operator(actor)
    const { items } = await store.settings(db, who)
    await hub.refresh()
    const request = signInRequest(
      connectionKey,
      hub,
      kind,
      items.find((i) => i.kind === kind),
      clientId,
    )
    const [result] = await signInSetups(db, who, connectionKey, hub, [request])
    if (!result) throw new Error('Missing sign-in setup')
    return result
  }
  async function setup(actor: Principal, raw: unknown) {
    const kind = ProviderKind.parse(raw)
    if (kind === 'google' || kind === 'bing') return (await inspect(actor, kind)).setup
    permit({ kind })
    return providerSetup(kind, await store.setupData(db, operator(actor)))
  }
  async function setups(actor: Principal) {
    const who = operator(actor)
    const data = await store.setupData(db, who)
    await hub.refresh()
    const requests = SignInProvider.options.map((kind) =>
      signInRequest(
        connectionKey,
        hub,
        kind,
        data.items.find((i) => i.kind === kind),
      ),
    )
    const logins = await signInSetups(db, who, connectionKey, hub, requests)
    const rows = logins.map(({ setup }) => summary(setup))
    for (const kind of ProviderKind.options) {
      if (kind === 'google' || kind === 'bing') continue
      if (!direct && (kind === 'dataforseo' || kind === 'seranking')) continue
      rows.push(summary(providerSetup(kind, data)))
    }
    return rows
  }
  async function github(actor: Principal, service?: () => Promise<'ready' | 'off' | 'setup' | 'file'>) {
    const installed = await store.githubInstallation(db, operator(actor))
    return githubSetup((await service?.()) ?? 'off', installed)
  }
  async function preview(actor: Principal, raw: unknown) {
    const { kind, clientId } = SignInPreview.parse(raw)
    return inspect(actor, kind, clientId)
  }
  async function githubHook(actor: Principal, raw: unknown) {
    const { version, secret } = GithubHookSetting.parse(raw)
    const sealed = secret === null ? null : sealHook(connectionKey, secret)
    if (!(await store.setGithubHook(db, operator(actor), version, sealed))) throw new Fault('conflict')
  }
  return { setup, setups, github, githubHook, preview }
}
