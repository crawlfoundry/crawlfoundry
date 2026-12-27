import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ProviderModelList,
  ProviderResult,
  ProviderSetup,
  ProviderTest,
  accountProblem,
  type AiProviderKind,
  type ProviderKind,
  type ProviderSettings,
  type ProviderSetupReason,
} from '@crawlfoundry/contracts/provider-settings'
import type { GuideFact } from '@crawlfoundry/ui'
import { errorLabel, read, RequestError } from './api.ts'
import { useWords } from './context.ts'
import type { GuideAnswer } from './guide-fields.tsx'
import { goTo, onDay, say } from './guide-say.tsx'
import type { Label } from './messages.ts'
import { Refusal } from './payment-board.ts'
import { accessPage, providerLinks, type ProviderPages } from './provider-links.ts'
import { refusedKey } from './provider-problem.ts'
import {
  inputOf,
  issues,
  providersApi,
  storedDraft,
  type GuidedProvider,
  type ProviderDraft,
  type useProviderSettings,
} from './provider-store.ts'

type Store = ReturnType<typeof useProviderSettings>

// What the server says about every step of one provider.
export function useSteps({ headers }: Store, kind: ProviderKind) {
  const queries = useQueryClient()
  const queryKey = ['operator-provider-setup', headers['X-Crawl-Session'], kind]
  const load = () =>
    read(providersApi.setup[':kind'].$get({ param: { kind } }, { headers }), ProviderSetup)
  const query = useQuery({ queryKey, queryFn: load, retry: false, gcTime: 0 })
  return {
    setup: query.data,
    error: query.error,
    reload: () => query.refetch(),
    load,
    put: (next: ProviderSetup) => queries.setQueryData(queryKey, next),
  }
}
export type Steps = ReturnType<typeof useSteps>

const troubles: Record<
  ProviderSetupReason,
  readonly [state: 'bad' | 'late', what: Label, fix: Label, again: 'check' | 'paste']
> = {
  invalid_key: ['bad', 'gdKeyUnknown', 'gdKeyCopyWhole', 'paste'],
  // The key itself is right. It is stored, only nothing can be paid with it yet.
  balance: ['late', 'gvBalance', 'gvBalanceFix', 'check'],
  key_limit: ['late', 'gvKeyLimit', 'gvKeyLimitFix', 'check'],
  blocked: ['bad', 'gvBlocked', 'gvBlockedFix', 'check'],
  unavailable: ['bad', 'gdSilent', 'gdSilentFix', 'check'],
  wrong_organization: ['bad', 'gvManager', 'gvManagerFix', 'paste'],
}
// The same words do not fit every access.
const refusedAccess: Partial<Record<GuidedProvider, readonly [what: Label, fix: Label]>> = {
  dataforseo: ['gvLoginUnknown', 'gvLoginFix'],
  crux: ['gdKeyUnknown', 'gvCruxFix'],
  autocomplete: ['gvGatewayUnknown', 'gvGatewayFix'],
}

// Everything one account of the installation asks for, as far as the server has confirmed it, and
// what changes it.
export function useProviderSetup(
  kind: GuidedProvider,
  store: Store,
  settings: ProviderSettings,
  steps: Steps,
  setup: ProviderSetup,
) {
  const { t, locale } = useWords()
  const headers = { ...store.headers, 'X-Crawl-Provider': kind }
  const itemIn = ({ items }: ProviderSettings) => items.find((entry) => entry.kind === kind)
  const item = itemIn(settings)
  const pages: ProviderPages | null = providerLinks[kind]
  // Suggestions come from Google or from a gateway of one's own.
  const nameIn = (mode: unknown) => pages?.name ?? (mode === 'gateway' ? t('gvGateway') : 'Google')
  const name = nameIn(item?.settings.mode)
  const stepOf = (id: 'account' | 'key' | 'limits' | 'models') =>
    setup.steps.find((step) => step.id === id)
  const page = pages && accessPage(pages)
  const address = (pages && page && pages[page]) ?? ''
  // Where a refused access is settled.
  const settle = pages?.speedApi ?? address

  const trouble = (reason: ProviderSetupReason, who = name): GuideAnswer => {
    const [state, what, fix, again] = troubles[reason]
    const [ownWhat, ownFix] = (reason === 'invalid_key' && refusedAccess[kind]) || [what, fix]
    const slots = { page: goTo((reason === 'balance' && pages?.credits) || settle) }
    return {
      state,
      again,
      reason,
      say: (
        <>
          <strong>{t(ownWhat, { name: who })}</strong> {say(t(ownFix, { name: who }), slots)}
        </>
      ),
    }
  }
  const wrong = (label: Label, at?: string): GuideAnswer => ({
    state: 'bad',
    say: <strong>{t(label, { name })}</strong>,
    again: 'check',
    at,
  })
  const failed = (error: unknown, who = name): GuideAnswer => {
    const reason = refusedKey(error)
    if (reason) return trouble(reason, who)
    const fields = error instanceof RequestError ? error.fields : []
    return wrong(
      fields.some(({ path }) => path === 'settings.models') ? 'gvModelGone' : errorLabel(error),
    )
  }
  // Whether connected programs may use this account. Undefined: nobody decides that here.
  const allowed = allowedPrograms(kind, settings)

  // The new values and the steps they lead to appear together.
  async function take(next: ProviderSettings) {
    const fresh = await steps.load().catch(() => undefined)
    store.stored(next)
    if (fresh) steps.put(fresh)
    const entry = itemIn(next)
    return entry && accountProblem(entry)
  }
  async function answered(result: ProviderResult, good: ReactNode): Promise<GuideAnswer> {
    if (!result.ok) {
      if (result.issue === 'conflict') await store.reload()
      return wrong(issues[result.issue])
    }
    // Another login or key is another contract.
    const lapsed = allowed && !allowedPrograms(kind, result.settings)
    const reason = await take(result.settings)
    return reason ? trouble(reason) : { state: 'ok', say: lapsed ? t('gvFitsLapsed') : good }
  }
  // Stores a change beside everything that stays. A new key is asked at the provider before it
  // takes the place of the old one.
  async function save(change: Partial<ProviderDraft>, secret?: string): Promise<GuideAnswer> {
    const draft = { ...storedDraft(kind, item), ...change }
    const input = inputOf(kind, item?.version ?? 0, draft, secret)
    if (!input.success) {
      const at = input.error.issues[0]?.path.at(-1)
      if (at === 'secret') return { ...wrong('gvIncomplete'), again: 'paste' }
      if (at === 'login') return wrong('gvLoginWrong', 'login')
      return at === 'address' ? wrong('gvAddressWrong', 'address') : wrong('prvInvalid')
    }
    return read(providersApi.$post({ json: input.data }, { headers }), ProviderResult).then(
      (result) =>
        kind === 'autocomplete' && !result.ok && result.issue === 'invalid'
          ? wrong('gvAddressWrong', 'address')
          : answered(result, t('gvFits')),
      (error: unknown) => failed(error, nameIn(draft.mode)),
    )
  }
  async function test(): Promise<GuideAnswer> {
    if (!item) return wrong('prvNotConfigured')
    const json = { kind, version: item.version }
    return read(providersApi.test.$post({ json }, { headers }), ProviderTest).then(
      async (result) => {
        const reason = await take(result.settings)
        return reason ? trouble(reason) : { state: 'ok', say: t('gvFits') }
      },
      (error: unknown) => failed(error),
    )
  }
  // A limit of zero keeps the account and buys nothing.
  async function rest() {
    const change = { ...storedDraft(kind, item), day: '0', month: '0' }
    const input = inputOf(kind, item?.version ?? 0, change)
    if (!input.success) throw new Refusal('prvInvalid')
    const result = await read(providersApi.$post({ json: input.data }, { headers }), ProviderResult)
    if (!result.ok) throw new Refusal(issues[result.issue])
    store.stored(result.settings)
  }
  async function remove() {
    if (!item) return
    const json = { kind, version: item.version, confirmed: true as const }
    const result = await read(providersApi.remove.$post({ json }, { headers }), ProviderResult)
    if (!result.ok) throw new Refusal(issues[result.issue])
    store.stored(result.settings)
  }

  async function allow(next: boolean): Promise<GuideAnswer> {
    if (!item) return wrong('prvNotConfigured')
    const json = {
      ...(kind === 'seranking' && { supplier: kind }),
      ...{ version: item.version, allowed: next, language: locale, confirmed: true as const },
    }
    return read(providersApi.programs.$post({ json }, { headers }), ProviderResult).then(
      (result) => (result.ok ? answered(result, null).then(kept) : answered(result, null)),
      (error: unknown) => failed(error),
    )
  }

  // Asks again on request. The last answer stays until something changes.
  const [proof, setProof] = useState<'busy' | GuideAnswer>()
  function verify() {
    setProof('busy')
    test()
      .then((answer) => setProof(answer.state === 'ok' ? { ...answer, say: t('gdStillFits') } : answer))
      .catch(() => undefined)
  }
  const reason = item ? accountProblem(item) : null
  const checkedAt = item?.testedAt
  const dated = (value: string) =>
    checkedAt ? t('gvChecked', { value, date: onDay(checkedAt, locale) }) : value
  const ends = item?.hint ? t('gdEnds', { hint: item.hint }) : t('prvKeySetNoHint')
  const keyFact: GuideFact = {
    id: 'key',
    label: t(kind === 'dataforseo' ? 'prvKey' : 'payKey'),
    value: dated(kind === 'dataforseo' ? storedDraft(kind, item).login : ends),
    state: reason ? 'late' : 'ok',
  }
  return {
    t,
    locale,
    kind,
    name,
    host: address ? new URL(address).host : '',
    address,
    settings,
    headers,
    item,
    stepOf,
    // Stored and right, even while the account itself still lacks something.
    keyed: stepOf('key')?.state === 'done' || reason === 'balance' || reason === 'key_limit',
    // Paid accounts only answer with a limit above zero.
    on: stepOf('limits')?.state === 'done',
    problem: reason ? trouble(reason) : undefined,
    trouble,
    save,
    test,
    rest,
    remove,
    allowed,
    allow,
    proof,
    verify,
    dated,
    keyFact,
  }
}
export type ProviderAccess = ReturnType<typeof useProviderSetup>

// The answer to a consent says nothing about the account itself.
const kept = (answer: GuideAnswer): GuideAnswer => (answer.reason ? { state: 'ok', say: null } : answer)
// An account that is not connected yet starts without it.
export const allowedPrograms = (
  kind: ProviderKind,
  { programs, secondPrograms }: ProviderSettings,
): boolean | undefined =>
  kind === 'dataforseo'
    ? programs
    : kind === 'seranking' && programs !== undefined
      ? (secondPrograms ?? false)
      : undefined

// The models of one AI provider, always from its own list.
export function useModelList({ kind, headers, item, settings }: ProviderAccess) {
  const cache = useQueryClient()
  const ai = kind as AiProviderKind
  // Perplexity is asked and paid through the account at OpenRouter.
  const router = settings.items.find((entry) => entry.kind === 'openrouter')
  const queryKey = [
    'operator-provider-models',
    ...[headers['X-Crawl-Session'], kind, item?.version ?? 0],
    kind === 'perplexity' && router?.version,
  ]
  const list = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      read(
        providersApi.models.$get({ query: { kind: ai } }, { init: { signal }, headers }),
        ProviderModelList,
      ),
    retry: false,
    // A stored change keeps the rows in place until the new ones are there.
    placeholderData: (before) => before,
  })
  const update = useMutation({
    mutationFn: () =>
      read(providersApi.models.$post({ json: { kind: ai } }, { headers }), ProviderModelList),
    onSuccess: (next) => cache.setQueryData(queryKey, next),
  })
  return { list, update, router }
}
